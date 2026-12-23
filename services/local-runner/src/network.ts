import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import type { Target } from './policy.js';

function classOf(address: string): 'loopback' | 'private' | 'forbidden' | 'public' {
  const ip = address.toLowerCase();
  if (ip === '::1' || ip.startsWith('127.')) return 'loopback';
  if (ip === '::' || ip.startsWith('ff') || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd'))
    return ip.startsWith('fc') || ip.startsWith('fd') ? 'private' : 'forbidden';
  if (ip.startsWith('::ffff:')) return classOf(ip.slice(7));
  if (isIP(ip) === 6) return 'public';
  if (isIP(ip) !== 4) return 'forbidden';
  const [a = 0, b = 0, c = 0] = ip.split('.').map(Number);
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 0 || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127 ||
      a === 192 && b === 0 && c === 0 || a === 192 && b === 0 && c === 2 ||
      a === 198 && b === 51 && c === 100 || a === 203 && b === 0 && c === 113 ||
      a >= 224 || a === 198 && b >= 18 && b <= 19) return 'forbidden';
  return 'public';
}

export async function pinnedAddress(url: URL, t: Target) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const answers = isIP(host) ? [{ address: host, family: isIP(host) }] :
    await lookup(host, { all: true, verbatim: true });
  if (!answers.length) throw new Error('Target DNS returned no addresses');
  const allowed = t.network === 'localhost' ? ['loopback'] : ['private'];
  // Reject a mixed response rather than selecting a convenient address.
  if (answers.some(answer => !allowed.includes(classOf(answer.address))))
    throw new Error('Target resolves outside its permitted network');
  return answers[0]!;
}

export async function readTarget(url: URL, t: Target, method: 'GET' | 'HEAD', signal?: AbortSignal, bearer?: string) {
  const address = await pinnedAddress(url, t);
  return new Promise<{ status: number; headers: Record<string, string>; body: string; durationMs: number }>((resolve, reject) => {
    const started = performance.now();
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, {
      method,
      agent: false,
      signal,
      timeout: t.timeoutMs,
      // DNS pinning prevents a second lookup from changing the destination.
      lookup: (_hostname, _options, done) => done(null, address.address, address.family),
      headers: { Accept: 'text/html, application/json;q=0.9, */*;q=0.1', 'User-Agent': 'PARAKH-LocalRunner/1', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
      maxHeaderSize: 16384,
    }, res => {
      const status = res.statusCode ?? 0;
      const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')]));
      if (status >= 300 && status < 400) {
        res.resume();
        reject(new Error('Redirects are denied')); return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1024 * 1024) {
          req.destroy(new Error('Response size limit exceeded')); return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status, headers, body: Buffer.concat(chunks).toString('utf8'), durationMs: Math.round(performance.now() - started) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Target timeout')));
    req.on('error', reject);
    req.end();
  });
}
