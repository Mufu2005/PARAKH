import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { PlaywrightAdapter } from '../src/playwright-adapter.js';
import { target } from '../src/policy.js';

let browserAvailable = true;
try { const b = await chromium.launch({ headless: true, ...(process.env.PARAKH_CHROMIUM_PATH ? { executablePath: process.env.PARAKH_CHROMIUM_PATH } : {}) }); await b.close(); }
catch { browserAvailable = false; }
let writes = 0;
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/app/save' && req.method === 'POST') { writes++; res.end('saved'); return; }
  if (req.url === '/app/second') { res.end('<h1>Second</h1>'); return; }
  if (req.url === '/app/missing') { res.statusCode = 404; res.end('missing'); return; }
  res.end(`<title>Fixture</title><h1>Welcome</h1><form method="post" action="/app/save"><label>Name <input name="name"></label><button>Save</button></form><a href="/app/second">Second</a><a href="http://169.254.169.254/latest/">Forbidden</a><script>fetch('/app/save',{method:'POST'}).catch(()=>{});fetch('/app/missing').catch(()=>{});console.error('fixture-console-error')</script>`);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const port = (server.address() as { port: number }).port;
const url = `http://127.0.0.1:${port}/app`;
const readOnly = target.parse({ id: 'fixture', environment: 'production', network: 'localhost', scheme: 'http', host: '127.0.0.1',
  ports: [port], pathPrefixes: ['/app'], allowedCommands: ['ui.discover','ui.test'], maxPages: 2, maxDepth: 1, maxRequests: 10 });
const adapter = new PlaywrightAdapter();
const heading = { by: 'role' as const, role: 'heading' as const, value: 'Welcome' };

test('discovers scoped routes, forms and controls without submitting writes', { skip: !browserAvailable }, async () => {
  const r = await adapter.run(readOnly, { targetId: 'fixture', command: 'ui.discover', url });
  assert.equal(r.observation.status, 'passed');
  assert.equal(r.observation.pages?.length, 2);
  assert.equal(r.observation.pages?.[0]?.forms[0]?.method, 'POST');
  assert.deepEqual(r.observation.pages?.[0]?.routes, [`http://127.0.0.1:${port}/app/second`]);
  assert.equal(writes, 0);
  assert.ok(r.observation.consoleErrors.includes('fixture-console-error'));
  assert.ok(r.observation.networkProblems.some(p => p.status === 404));
});
test('runs deterministic success and failure assertions with screenshot and trace', { skip: !browserAvailable }, async () => {
  const input = { targetId: 'fixture', command: 'ui.test' as const, url, definition: {
    id: 'heading', actions: [], writeRequests: [], assertions: [{ type: 'visible' as const, locator: heading, expected: true }] } };
  const success = await adapter.run(readOnly, input);
  assert.equal(success.observation.status, 'passed');
  assert.ok(success.artifacts.some(a => a.kind === 'screenshot'));
  assert.ok(success.artifacts.some(a => a.kind === 'trace'));
  const failure = await adapter.run(readOnly, { ...input, definition: { ...input.definition, assertions: [{ type: 'visible' as const, locator: heading, expected: false }] } });
  assert.equal(failure.observation.status, 'failed');
  assert.deepEqual(failure.observation.assertions?.map(a => a.passed), [false]);
  assert.equal(writes, 0);
});
test('blocks write actions unless both request and target explicitly authorize them', async () => {
  const input = { targetId: 'fixture', command: 'ui.test' as const, url,
    definition: { id: 'write', writeRequests: [{ method: 'POST' as const, path: '/app/save' }], actions: [{ type: 'click' as const, locator: { by: 'role' as const, role: 'button' as const, value: 'Save' } }],
      assertions: [{ type: 'status' as const, expected: 200 }] } };
  await assert.rejects(() => adapter.run(readOnly, input), /Write action requires|Write authorization required/);
  await assert.rejects(() => adapter.run(readOnly, { ...input, writeAuthorization: true }), /Write action requires|Write authorization required/);
  const writable = target.parse({ ...readOnly, environment: 'test', allowWriteTests: true });
  await assert.rejects(() => adapter.run(writable, input), /Write action requires|Write authorization required/);
  assert.equal(writes, 0);
  if (!browserAvailable) return;
  const result = await adapter.run(writable, { ...input, writeAuthorization: true });
  assert.equal(result.observation.status, 'passed');
  assert.equal(writes, 1);
});
test('rejects arbitrary executable definitions and out-of-scope URLs', () => {
  assert.throws(() => adapter.validateInput({ targetId: 'fixture', command: 'ui.test', url,
    definition: { id: 'bad', actions: [{ type: 'evaluate', script: 'process.exit()' }], assertions: [{ type: 'status', expected: 200 }] } }));
  assert.throws(() => adapter.validateInput({ targetId: 'fixture', command: 'ui.test', url,
    definition: { id: 'bad', assertions: [{ type: 'status', expected: 200, javascript: 'alert(1)' }] } }));
});
