import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { createApp } from '../src/app.js';
test('API obeys the shared health contract and exposes no assessment route', async () => {
  const schema = JSON.parse(
    await readFile(
      new URL(
        '../../../packages/contracts/schemas/health.v1.schema.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const validate = new Ajv2020().compile(schema);
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert(validate(await response.json()), JSON.stringify(validate.errors));
    assert.equal(
      (await fetch(`${base}/v1/assessments`, { method: 'POST' })).status,
      404,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
