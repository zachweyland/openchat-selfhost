/** Hosts the bundled OpenChat Worker with workerd, and answers what Cloudflare would have. */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import nodemailer from 'nodemailer';
import { createAi } from './ai.mjs';
import { createJobs } from './jobs.mjs';
import { createOutbound } from './outbound.mjs';
import { createVectors } from './vectors.mjs';

const api = '/app/services/api';
const require = createRequire(`${api}/package.json`);
const wrangler = require('wrangler');
const { Miniflare, convertV4MiniflareOptions, Response, Log, LogLevel } = createRequire(require.resolve('wrangler'))('miniflare');

const DATA = process.env.DATA_DIR || '/data';
mkdirSync(`${DATA}/state`, { recursive: true });
const db = new DatabaseSync(`${DATA}/host.sqlite`);
db.exec('PRAGMA journal_mode = WAL');
const ai = createAi(db);
const vectors = createVectors(db);
const jobs = createJobs(db);

const mailer = process.env.SMTP_HOST ? nodemailer.createTransport({
  host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), requireTLS: true, name: process.env.SMTP_EHLO || undefined,
  ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } } : {}),
}) : null;
async function email(m) {
  if (!mailer) throw new Error('SMTP_HOST is not set');
  const info = await mailer.sendMail({
    from: { name: m.from.name, address: m.from.email }, to: m.to, subject: m.subject, html: m.html, text: m.text, replyTo: m.replyTo || process.env.EMAIL_REPLY_TO || undefined, headers: m.headers,
    attachments: m.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content, 'base64'), contentType: a.type })),
  });
  return { messageId: info.messageId };
}

const routes = {
  '/generate': ai.generate, '/translate': ai.translate, '/markdown': ai.markdown, '/embed': ai.embed,
  '/vectors/upsert': vectors.upsert, '/vectors/query': vectors.query, '/vectors/delete': vectors.remove, '/email': email,
  '/jobs/add': jobs.add, '/jobs/done': jobs.done, '/jobs/pending': jobs.pending,
};
async function host(request) {
  const path = new URL(request.url).pathname;
  try {
    return Response.json(await routes[path](await request.json()));
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', event: 'host_failed', path, error: String(error?.message ?? error).slice(0, 300) }));
    return new Response(null, { status: 502 });
  }
}

const passed = ['AUTH_SIGNING_KEY', 'DATA_ENCRYPTION_KEY', 'OPERATOR_TOKEN', 'SETUP_CODE', 'SYSTEM_EMAIL_FROM', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'RELAY_URL', 'RELAY_ID', 'RELAY_BUNDLE_IDS', 'RELAY_SIGNING_KEY', 'SOURCE_URL', 'SECURITY_CONTACT', 'EMAIL_REPLY_TO'];
const vars = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v && (passed.includes(k) || k.startsWith('LIMIT_'))));

const { workerOptions, externalWorkers } = wrangler.unstable_getMiniflareWorkerOptions(`${api}/selfhost/wrangler.jsonc`);
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '0.0.0.0', port: 8787, cf: false, log: new Log(LogLevel.WARN), telemetry: { enabled: false },
  resourcePersistencePath: `${DATA}/state`,
  workers: [{
    ...workerOptions,
    name: 'openchat',
    rootPath: `${api}/dist`,
    modules: [{ type: 'ESModule', path: `${api}/dist/entry.js` }],
    bindings: { ...workerOptions.bindings, ...vars, PUBLIC_URL: process.env.PUBLIC_URL, OPENCHAT_VERSION: process.env.OPENCHAT_VERSION, ...(mailer ? { EMAIL_PROVIDER: 'cloudflare' } : {}) },
    serviceBindings: { ...workerOptions.serviceBindings, HOST: host },
    // The site reader fetches addresses people type in: public internet only, never this machine or its networks.
    outboundService: createOutbound(Response),
  }, ...externalWorkers],
}));
await mf.ready;

const d1 = await mf.getD1Database('DB', 'openchat');
await d1.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
const done = new Set((await d1.prepare('SELECT name FROM d1_migrations').all()).results.map((r) => r.name));
const folder = '/app/packages/database/migrations';
for (const name of readdirSync(folder).filter((f) => f.endsWith('.sql')).sort()) {
  if (done.has(name)) continue;
  const statements = readFileSync(`${folder}/${name}`, 'utf8').split('--> statement-breakpoint').flatMap((s) => s.trim() ? [s.trim()] : []);
  await d1.batch([...statements.map((s) => d1.prepare(s)), d1.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name)]);
  console.log(JSON.stringify({ level: 'info', event: 'migrated', name }));
}

const worker = await mf.getWorker('openchat');
// What was queued when the last run ended, sent again. OpenChat's jobs are safe to repeat, as Cloudflare's queues need.
await worker.scheduled({ cron: 'replay', scheduledTime: new Date() });
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try { await worker.scheduled({ cron: '* * * * *', scheduledTime: new Date() }); } catch (error) { console.error(JSON.stringify({ level: 'error', event: 'cron_failed', error: String(error).slice(0, 300) })); } finally { ticking = false; }
}
setInterval(tick, 60_000);
tick();
console.log(JSON.stringify({ level: 'info', event: 'ready', url: process.env.PUBLIC_URL, claude: Boolean(process.env.ANTHROPIC_API_KEY), email: Boolean(mailer) }));

for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => { await mf.dispose(); db.close(); process.exit(0); });
