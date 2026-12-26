/**
 * Runs OpenChat outside Cloudflare. OpenChat's own Worker is imported untouched; this file hands it an `env` whose
 * AI, VECTORIZE and EMAIL bindings are answered by the Node host (server/server.mjs) through the HOST binding.
 */
import worker from '../src/index';
export { AuthGuard, ConversationRoom, SiteVisitors, WorkspaceHub } from '../src/index';

interface HostEnv { HOST: Fetcher; PUBLIC_URL: string; [key: string]: unknown }

async function host(env: HostEnv, path: string, body: unknown): Promise<any> {
  const res = await env.HOST.fetch(`http://host${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`host ${path} answered ${res.status}`);
  return res.json();
}

const base64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** A queue whose jobs are on disk before they are sent. */
type Envelope = { diskId: string; body: unknown };
const QUEUES = ['NOTIFICATIONS_QUEUE', 'EMAIL_QUEUE', 'JOBS_QUEUE', 'ASSISTANT_QUEUE'];
type SendOptions = { delaySeconds?: number };
function durable(raw: HostEnv, name: string) {
  const queue = raw[name] as Queue;
  const sendBatch = async (messages: Iterable<{ body: unknown; delaySeconds?: number }>, options?: SendOptions) => {
    const list = [...messages].map((m) => ({ id: crypto.randomUUID(), queue: name, body: m.body, delaySeconds: m.delaySeconds ?? options?.delaySeconds }));
    if (list.length === 0) return;
    await host(raw, '/jobs/add', { jobs: list });
    await queue.sendBatch(list.map((j) => ({ body: { diskId: j.id, body: j.body } satisfies Envelope, ...(j.delaySeconds ? { delaySeconds: j.delaySeconds } : {}) })));
  };
  return { send: (body: unknown, options?: SendOptions) => sendBatch([{ body, ...options }]), sendBatch };
}

async function replay(raw: HostEnv) {
  const { jobs } = await host(raw, '/jobs/pending', {});
  for (const j of jobs) await (raw[j.queue] as Queue).send({ diskId: j.id, body: j.body } satisfies Envelope, j.delaySeconds ? { delaySeconds: j.delaySeconds } : undefined);
  if (jobs.length) console.log(JSON.stringify({ level: 'info', event: 'jobs_replayed', count: jobs.length }));
}

/** Hands OpenChat the plain jobs, and forgets on disk each one it did not ask to retry. */
async function consume(batch: MessageBatch, raw: HostEnv) {
  const retried = new Set<string>();
  const messages = batch.messages.map((m) => {
    const { diskId, body } = m.body as Envelope;
    return { id: m.id, timestamp: m.timestamp, attempts: m.attempts, body, ack: () => m.ack(), retry: (o?: QueueRetryOptions) => { retried.add(diskId); m.retry(o); } };
  });
  await worker.queue({ queue: batch.queue, messages, ackAll: () => batch.ackAll(), retryAll: (o?: QueueRetryOptions) => { for (const m of batch.messages) retried.add((m.body as Envelope).diskId); batch.retryAll(o); } } as unknown as MessageBatch, wrap(raw));
  const ids = batch.messages.map((m) => (m.body as Envelope).diskId).filter((id) => !retried.has(id));
  if (ids.length) await host(raw, '/jobs/done', { ids });
}

const wrapped = new WeakMap<object, any>();
function wrap(raw: HostEnv): any {
  const known = wrapped.get(raw);
  if (known) return known;
  const env = {
    ...raw,
    AI: {
      run(model: string, input: Record<string, unknown>) {
        if (model.includes('bge-m3')) return host(raw, '/embed', input);
        if (model.includes('m2m100')) return host(raw, '/translate', input);
        return host(raw, '/generate', input);
      },
      async toMarkdown({ name, blob }: { name: string; blob: Blob }) {
        return host(raw, '/markdown', { name, type: blob.type, data: base64(await blob.arrayBuffer()) });
      },
    },
    VECTORIZE: {
      upsert: (vectors: unknown[]) => host(raw, '/vectors/upsert', { vectors }),
      query: (vector: ArrayLike<number>, options: Record<string, unknown>) => host(raw, '/vectors/query', { vector: Array.from(vector), ...options }),
      deleteByIds: (ids: string[]) => host(raw, '/vectors/delete', { ids }),
    },
    ...Object.fromEntries(QUEUES.map((name) => [name, durable(raw, name)])),
    EMAIL: { send: (message: unknown) => host(raw, '/email', message) },
  };
  wrapped.set(raw, env);
  return env;
}

/** The proxy ends TLS and is the only thing that can reach us, so its X-Real-IP is the visitor and the origin is PUBLIC_URL. */
function publicRequest(request: Request, env: HostEnv): Request {
  const url = new URL(request.url);
  const out = new Request(env.PUBLIC_URL + url.pathname + url.search, request);
  const ip = request.headers.get('x-real-ip');
  out.headers.delete('cf-connecting-ip');
  if (ip) out.headers.set('cf-connecting-ip', ip);
  return out;
}

/**
 * A visitor who types one email address in the chat gets it saved as theirs, through the call OpenChat's own form makes.
 * It only needs the address to email them a reply they have not seen, so the form itself is off.
 */
async function saveTypedEmail(request: Request, body: string, response: Response, env: HostEnv, ctx: ExecutionContext) {
  try {
    if (response.status !== 201) return;
    const content = String((JSON.parse(body) as { content?: unknown }).content ?? '');
    const found = [...new Set((content.match(/[^\s@<>()",;:]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? []).map((a) => a.toLowerCase()))].filter((a) => a !== env.EMAIL_REPLY_TO);
    if (found.length !== 1) return;
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    headers.set('content-type', 'application/json');
    const saved = await worker.fetch(new Request(`${env.PUBLIC_URL}/api/v1/widget/me`, { method: 'PATCH', headers, body: JSON.stringify({ email: found[0] }) }), wrap(env), ctx);
    console.log(JSON.stringify({ level: saved.ok ? 'info' : 'warn', event: 'typed_email', status: saved.status }));
  } catch (error) {
    console.log(JSON.stringify({ level: 'warn', event: 'typed_email_failed', error: String(error).slice(0, 200) }));
  }
}

async function serve(raw: Request, env: HostEnv, ctx: ExecutionContext): Promise<Response> {
  const request = publicRequest(raw, env);
  if (request.method !== 'POST' || !/^\/api\/v1\/widget\/conversations(\/[^/]+\/messages)?$/.test(new URL(request.url).pathname)) return worker.fetch(request, wrap(env), ctx);
  const copy = request.clone();
  const response = await worker.fetch(request, wrap(env), ctx);
  ctx.waitUntil(copy.text().then((body) => saveTypedEmail(copy, body, response, env, ctx)));
  return response;
}

export default {
  fetch: serve,
  queue: (batch: MessageBatch, env: HostEnv) => consume(batch, env),
  scheduled: (controller: ScheduledController, env: HostEnv) => controller.cron === 'replay' ? replay(env) : worker.scheduled(controller, wrap(env)),
};
