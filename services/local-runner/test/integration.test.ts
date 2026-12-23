import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LocalRunner, workerCommand } from '../src/runner.js';
import { createRunnerServer } from '../src/server.js';

const temp = await mkdtemp(join(tmpdir(), 'parakh-runner-'));
const target = createServer((req, res) => {
  if (req.url === '/app/redirect') {
    res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Content-Security-Policy', "default-src 'self'");
  res.end('<html><head><title>Isolated PARAKH target</title><meta name="description" content="Local test"></head><body><img src="logo.png"><a href="/app/second">next</a><a href="http://169.254.169.254/latest/meta-data/">blocked</a></body></html>');
});
target.listen(0, '127.0.0.1');
await once(target, 'listening');
const targetPort = (target.address() as { port: number }).port;
const runner = new LocalRunner(join(temp, 'state.json'));
const control = createRunnerServer(runner);
control.listen(0, '127.0.0.1');
await once(control, 'listening');
const base = 'http://127.0.0.1:' + (control.address() as { port: number }).port;
after(async () => {
  control.closeAllConnections(); target.closeAllConnections();
  control.close(); target.close();
  await rm(temp, { recursive: true, force: true });
});

test('pair, persist identity, check capabilities and inspect an isolated target', async () => {
  const code = runner.setupCode;
  assert.ok(code);
  const paired = await fetch(base + '/pair', { method: 'POST', body: JSON.stringify({ organizationId: 'a'.repeat(24), code }) });
  assert.equal(paired.status, 201);
  const { token } = await paired.json();
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const registered = await fetch(base + '/targets', { method: 'POST', headers, body: JSON.stringify({
    id: 'local-web', environment: 'production', network: 'localhost', scheme: 'http', host: '127.0.0.1',
    ports: [targetPort], pathPrefixes: ['/app'], excludedPaths: ['/app/private'],
    allowedCommands: ['http.head', 'api.get', 'ui.static', 'crawl.static', 'accessibility.static', 'seo.static', 'security.headers', 'performance.response'],
    maxPages: 3, maxRequests: 10,
  }) });
  assert.equal(registered.status, 201, await registered.text());
  const input = { targetId: 'local-web', command: 'ui.static' as const, url: `http://127.0.0.1:${targetPort}/app` };
  const result = await workerCommand(base, token, input) as { observation: { title: string } };
  assert.equal(result.observation.title, 'Isolated PARAKH target');
  const accessibility = await workerCommand(base, token, { ...input, command: 'accessibility.static' }) as { observation: { imagesMissingAlt: number } };
  assert.equal(accessibility.observation.imagesMissingAlt, 1);
  const crawl = await workerCommand(base, token, { ...input, command: 'crawl.static' }) as { observation: { pages: { url: string }[] } };
  assert.equal(crawl.observation.pages.length, 2);
  assert.ok(crawl.observation.pages.every(page => page.url.startsWith(`http://127.0.0.1:${targetPort}/app`)));
  const restored = new LocalRunner(join(temp, 'state.json'));
  await restored.load(); restored.authenticate(token);
  assert.equal(restored.profile().targets[0]?.capabilities.source.length, 0);
  assert.equal(restored.profile().targets[0]?.capabilities.db.length, 0);
  assert.equal(restored.profile().targets[0]?.capabilities.load.length, 0);
  assert.equal((await fetch(base + '/pair', { method: 'POST', body: JSON.stringify({ organizationId: 'a'.repeat(24), code }) })).status, 403);
});

test('credential references resolve only for permitted tools and never appear in results', async () => {
  const state = new LocalRunner(join(temp, 'credentials.json'), async ref => {
    assert.equal(ref, 'secret://test/token');
    return 'test-token';
  });
  await state.pair({ organizationId: 'c'.repeat(24), code: state.setupCode });
  await state.register({ id: 'authenticated', environment: 'staging', network: 'localhost', scheme: 'http', host: '127.0.0.1', ports: [targetPort], pathPrefixes: ['/app'], allowedCommands: ['http.head'], credentialRefs: ['secret://test/token'], credentialPermissions: [{ ref: 'secret://test/token', commands: ['http.head'] }] });
  const output = await state.execute({ targetId: 'authenticated', command: 'http.head', url: `http://127.0.0.1:${targetPort}/app`, credentialRef: 'secret://test/token' });
  assert.ok(!JSON.stringify(output).includes('test-token'));
  await assert.rejects(() => state.execute({ targetId: 'authenticated', command: 'http.head', url: `http://127.0.0.1:${targetPort}/app`, credentialRef: 'secret://other/token' }));
});

test('crawl depth and request budget are enforced on the isolated target', async () => {
  const state = new LocalRunner(join(temp, 'limits.json'));
  await state.pair({ organizationId: 'd'.repeat(24), code: state.setupCode });
  await state.register({ id: 'bounded', environment: 'production', network: 'localhost', scheme: 'http', host: '127.0.0.1', ports: [targetPort], pathPrefixes: ['/app'], allowedCommands: ['crawl.static'], maxPages: 2, maxDepth: 0, maxRequests: 1 });
  const input = { targetId: 'bounded', command: 'crawl.static', url: `http://127.0.0.1:${targetPort}/app` };
  const result = await state.execute(input) as { observation: { pages: unknown[] } };
  assert.equal(result.observation.pages.length, 1);
  await assert.rejects(() => state.execute(input), /crawl limit/);
});

test('denies unpaired access, mismatched hosts, ports, paths, redirects and credential refs', async () => {
  const profile = await fetch(base + '/profile');
  assert.equal(profile.status, 403);
  const state = new LocalRunner(join(temp, 'other.json'));
  const paired = await state.pair({ organizationId: 'b'.repeat(24), code: state.setupCode });
  await state.register({ id: 'strict', environment: 'test', network: 'localhost', scheme: 'http', host: '127.0.0.1', ports: [targetPort], pathPrefixes: ['/app'], excludedPaths: ['/app/private'], allowedCommands: ['api.get'], maxRequests: 20 });
  const url = `http://127.0.0.1:${targetPort}`;
  for (const path of ['/application', '/app/private', '/app/%2e%2e/private', '/app/../private'])
    await assert.rejects(() => state.execute({ targetId: 'strict', command: 'api.get', url: url + path }));
  await assert.rejects(() => state.execute({ targetId: 'strict', command: 'security.headers', url: url + '/app' }));
  await assert.rejects(() => state.execute({ targetId: 'strict', command: 'api.get', url: `http://169.254.169.254:${targetPort}/app` }));
  await assert.rejects(() => state.execute({ targetId: 'strict', command: 'api.get', url: `http://127.0.0.1:${targetPort + 1}/app` }));
  await assert.rejects(() => state.execute({ targetId: 'strict', command: 'api.get', url: url + '/app/redirect' }));
  await assert.rejects(() => state.execute({ targetId: 'strict', command: 'api.get', url: url + '/app', credentialRef: 'secret://unknown' }));
  await assert.rejects(() => workerCommand(base, paired.token, { targetId: 'strict', command: 'api.get', url: url + '/app' }));
  await assert.rejects(() => workerCommand('http://example.com', paired.token, { targetId: 'strict', command: 'api.get', url: url + '/app' }));
  await assert.rejects(() => state.register({ id: 'overlimit', environment: 'production', network: 'localhost', scheme: 'http', host: '127.0.0.1', ports: [targetPort], pathPrefixes: ['/app'], allowedCommands: ['api.get'], maxRequests: 100 }));
});
