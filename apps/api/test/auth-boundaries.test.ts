import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { createAuthRouter, loginSchema } from '../src/auth.js';
import { createDatabase } from '../src/database.js';

test('login validation normalizes email and rejects extra fields', () => {
  const input = {
    email: '  PERSON@EXAMPLE.TEST  ',
    password: ' A sample test passphrase! ',
  };

  const parsed = loginSchema.parse(input);

  assert.equal(parsed.email, 'person@example.test');
  assert.equal(parsed.password, input.password);

  assert.equal(
    loginSchema.safeParse({ ...input, role: 'owner' }).success,
    false,
  );
});

test('authentication boundaries reject unsafe requests', async () => {
  // No connect() call: these cases must not need MongoDB.
  const db = createDatabase('mongodb://127.0.0.1:1', 'parakh_boundary_test');

  const config = {
    webOrigin: 'http://127.0.0.1:5173',
    secureCookies: false,
  };

  const app = createApp(async () => false, createAuthRouter(db, config));

  const server = app.listen(0, '127.0.0.1');

  try {
    await once(server, 'listening');

    const address = server.address();
    assert.ok(address && typeof address !== 'string');

    const base = `http://127.0.0.1:${address.port}/v1/auth`;

    // No session must result in 401.
    const anonymous = await fetch(`${base}/me`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, 'UNAUTHENTICATED');

    // A malformed token must also result in 401.
    const malformed = await fetch(`${base}/me`, {
      headers: { Cookie: 'parakh_session=invalid' },
    });
    assert.equal(malformed.status, 401);
    await malformed.text();

    // A foreign origin must not reach password verification.
    const foreign = await fetch(`${base}/login`, {
      method: 'POST',
      headers: {
        Origin: 'https://untrusted.example',
        'X-Parakh-Request': '1',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    assert.equal(foreign.status, 403);
    await foreign.text();

    const headers = {
      Origin: config.webOrigin,
      'X-Parakh-Request': '1',
      'Content-Type': 'application/json',
    };

    // Missing credentials produce a controlled validation error.
    const invalid = await fetch(`${base}/login`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');

    // Logout is a mutation and must reject missing protection headers.
    const unsafeLogout = await fetch(`${base}/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(unsafeLogout.status, 403);
    await unsafeLogout.text();

    // Repeated logout with no session is harmless.
    for (let attempt = 0; attempt < 2; attempt++) {
      const logout = await fetch(`${base}/logout`, {
        method: 'POST',
        headers,
        body: '{}',
      });

      assert.equal(logout.status, 204);

      const cookie = logout.headers.get('set-cookie') ?? '';
      assert.match(cookie, /parakh_session=/);
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /SameSite=Strict/i);
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeIdleConnections();
    });

    await db.close();
  }
});
