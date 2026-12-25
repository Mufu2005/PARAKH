import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createAuditGateway } from '../src/audit-gateway.js';
import { target } from '../src/policy.js';

test('Lighthouse gateway allows scoped reads and denies cross-scope traffic and writes', async () => {
  let writes = 0;
  const fixture = createServer((req, res) => {
    if (req.url === '/app/redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }).end();
      return;
    }
    if (req.method === 'POST') writes++;
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Isolated local target</title>');
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const port = (fixture.address() as { port: number }).port;
  const scope = target.parse({
    id: 'web', environment: 'test', network: 'localhost', scheme: 'http',
    host: '127.0.0.1', ports: [port], pathPrefixes: ['/app'],
    excludedPaths: ['/app/private'], allowedCommands: ['audit.lighthouse'], maxRequests: 5,
  });
  const url = `http://127.0.0.1:${port}/app`;
  const gateway = await createAuditGateway(scope, 'audit.lighthouse', new URL(url));
  try {
    // Node fetch does not use a custom proxy. Send absolute-form requests
    // directly to the isolated gateway, as Chromium's proxy does.
    const { request } = await import('node:http');
    async function through(targetUrl: string, method = 'GET') {
      return new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: gateway.port, method, path: targetUrl },
          res => { const chunks: Buffer[] = []; res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() })); });
        req.on('error', reject); req.end();
      });
    }
    const allowed = await through(url);
    assert.equal(allowed.status, 200);
    assert.match(allowed.body, /Isolated local target/);
    assert.equal((await through(url + '/private')).status, 403);
    assert.equal((await through(`http://169.254.169.254:${port}/app`)).status, 403);
    assert.equal((await through(url, 'POST')).status, 403);
    assert.equal((await through(url + '/redirect')).status, 403);
    assert.equal(writes, 0);
  } finally {
    await gateway.close();
    fixture.closeAllConnections();
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});
