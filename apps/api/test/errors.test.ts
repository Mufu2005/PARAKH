import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';

import { AppError, errorHandler, requestContext } from '../src/errors.js';
import { PasswordBusyError } from '../src/passwords.js';
import type { LogWriter } from '../src/logger.js';

test('error middleware returns safe responses and request IDs', async () => {
  const logs: string[] = [];

  // Capture logs in memory instead of printing them during this test.
  const captureLog: LogWriter = (level, event, fields) => {
    logs.push(JSON.stringify({ level, event, ...fields }));
  };

  const app = express();
  app.use(requestContext(captureLog));
  app.use(express.json({ limit: '16kb', inflate: false }));

  // These routes exist only inside this test.
  app.get('/unexpected', () => {
    throw new Error('PRIVATE_DATABASE_PASSWORD');
  });

  app.get('/forbidden', () => {
    throw new AppError(403, 'FORBIDDEN', 'Access denied.');
  });

  app.get('/busy', () => {
    throw new PasswordBusyError();
  });

  app.post('/body', (_req, res) => {
    res.json({ accepted: true });
  });

  app.use(errorHandler(captureLog));

  const server = app.listen(0, '127.0.0.1');

  try {
    await once(server, 'listening');

    const address = server.address();
    assert.ok(address && typeof address !== 'string');

    const base = `http://127.0.0.1:${address.port}`;

    // Unexpected errors must hide their original message.
    const unexpected = await fetch(`${base}/unexpected`, {
      headers: { 'X-Request-Id': 'caller-controlled-id' },
    });

    assert.equal(unexpected.status, 500);

    const unexpectedBody = await unexpected.json();
    assert.equal(unexpectedBody.error.code, 'INTERNAL_ERROR');

    const requestId = unexpected.headers.get('x-request-id');
    assert.ok(requestId);
    assert.notEqual(requestId, 'caller-controlled-id');
    assert.equal(unexpectedBody.error.requestId, requestId);
    assert.equal(unexpected.headers.get('cache-control'), 'no-store');

    assert.equal(
      JSON.stringify(unexpectedBody).includes('PRIVATE_DATABASE_PASSWORD'),
      false,
    );

    // Deliberate application errors preserve their safe message.
    const forbidden = await fetch(`${base}/forbidden`);
    assert.equal(forbidden.status, 403);

    const forbiddenBody = await forbidden.json();
    assert.equal(forbiddenBody.error.code, 'FORBIDDEN');
    assert.equal(forbiddenBody.error.message, 'Access denied.');

    // Hashing saturation becomes a retryable HTTP response.
    const busy = await fetch(`${base}/busy`);
    assert.equal(busy.status, 503);
    assert.equal(busy.headers.get('retry-after'), '1');
    assert.equal((await busy.json()).error.code, 'AUTH_BUSY');

    // Broken JSON must produce a controlled 400 response.
    const malformed = await fetch(`${base}/body`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"password":"PRIVATE_BODY_VALUE",',
    });

    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, 'INVALID_JSON');

    // Bodies exceeding 16 KB must be rejected.
    const oversized = await fetch(`${base}/body`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(20_000) }),
    });

    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).error.code, 'BODY_TOO_LARGE');

    // Neither raw errors nor request bodies belong in logs.
    const combinedLogs = logs.join('\n');
    assert.equal(combinedLogs.includes('PRIVATE_DATABASE_PASSWORD'), false);
    assert.equal(combinedLogs.includes('PRIVATE_BODY_VALUE'), false);
    assert.ok(combinedLogs.includes('request_completed'));
    assert.ok(combinedLogs.includes('request_failed'));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeIdleConnections();
    });
  }
});
