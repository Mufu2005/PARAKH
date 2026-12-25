import { createServer, request as httpRequest, type Server } from 'node:http';
import { once } from 'node:events';
import { pinnedAddress } from './network.js';
import { permitted, type Target, type Command } from './policy.js';

// Chrome may load resources beyond the starting page. Every request crosses this
// loopback proxy and is checked again before connecting to a pinned private IP.
export async function createAuditGateway(t: Target, command: Command, start: URL, signal?: AbortSignal) {
  if (t.scheme !== 'http') throw new Error('Lighthouse currently requires an approved HTTP target');
  let count = 0;
  const server: Server = createServer(async (incoming, outgoing) => {
    try {
      if (incoming.socket.remoteAddress !== '127.0.0.1' &&
          incoming.socket.remoteAddress !== '::ffff:127.0.0.1') throw new Error('Local proxy only');
      if (!['GET', 'HEAD'].includes(incoming.method ?? '')) throw new Error('Write method denied');
      if (!incoming.url?.startsWith('http://')) throw new Error('Absolute target URL required');
      const url = permitted(t, { targetId: t.id, command, url: incoming.url });
      if (++count > t.maxRequests) throw new Error('Audit request limit reached');
      signal?.throwIfAborted();
      const pinned = await pinnedAddress(url, t);
      const upstream = httpRequest(url, {
        method: incoming.method, agent: false, signal,
        timeout: t.timeoutMs, maxHeaderSize: 16384,
        lookup: (_host, _options, callback) => callback(null, pinned.address, pinned.family),
        headers: { 'User-Agent': 'PARAKH-LocalRunner/1', Accept: incoming.headers.accept ?? '*/*' },
      }, response => {
        const status = response.statusCode ?? 502;
        if (status >= 300 && status < 400) {
          response.resume(); outgoing.writeHead(403).end('Redirect denied'); return;
        }
        outgoing.writeHead(status, {
          'Content-Type': response.headers['content-type'] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
          ...(response.headers['content-encoding'] ? { 'Content-Encoding': response.headers['content-encoding'] } : {}),
        });
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2_000_000) {
            upstream.destroy(new Error('Audit response too large')); outgoing.destroy();
          } else outgoing.write(chunk);
        });
        response.on('end', () => outgoing.end());
        response.on('error', () => outgoing.destroy());
      });
      upstream.on('timeout', () => upstream.destroy(new Error('Audit timeout')));
      upstream.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502).end('Target unavailable'); else outgoing.destroy(); });
      upstream.end();
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(403).end('Target denied');
    }
  });
  server.on('connect', (_request, socket) => socket.destroy());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Audit gateway failed');
  return { port: address.port, close: async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
