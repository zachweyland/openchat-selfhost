/** Every request the Worker makes leaves through here. Public addresses only, checked on the address actually dialled. */
import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(net, bits, 'ipv4');
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const badV6 = new BlockList();
badV6.addSubnet('2002::', 16, 'ipv6');
badV6.addSubnet('2001::', 32, 'ipv6');

export function isPublic(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return publicV6.check(address, 'ipv6') && !badV6.check(address, 'ipv6');
  return false;
}

const agent = new Agent({
  connect: {
    timeout: 10_000,
    lookup(host, options, done) {
      dnsLookup(host, { ...options, all: true }, (error, list) => {
        if (error) return done(error);
        if (list.length === 0 || list.some((entry) => !isPublic(entry.address))) return done(new Error('Not a public address'));
        return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
      });
    },
  },
});

export const createOutbound = (Response) => async (request) => {
  const url = new URL(request.url);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublic(host)) return new Response('Not a public address', { status: 403 });
  const headers = new Headers(request.headers);
  for (const name of ['host', 'connection', 'content-length', 'transfer-encoding']) headers.delete(name);
  for (const name of [...headers.keys()]) if (name.startsWith('cf-') || name.startsWith('mf-')) headers.delete(name);
  try {
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const res = await undiciFetch(url, { method: request.method, headers, redirect: 'manual', dispatcher: agent, ...(hasBody ? { body: Buffer.from(await request.arrayBuffer()) } : {}), signal: AbortSignal.timeout(60_000) });
    const out = new Headers(res.headers);
    // fetch has already unpacked the body.
    for (const name of ['content-encoding', 'content-length', 'transfer-encoding']) out.delete(name);
    return new Response([101, 204, 205, 304].includes(res.status) ? null : res.body, { status: res.status, headers: out });
  } catch (error) {
    console.error(JSON.stringify({ level: 'warn', event: 'outbound_failed', host, error: String(error?.cause?.message ?? error?.message).slice(0, 200) }));
    return new Response('Could not be reached', { status: 502 });
  }
};
