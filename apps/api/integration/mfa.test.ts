import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { ObjectId } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { createAuthRouter } from '../src/auth.js';
import { hashPassword } from '../src/passwords.js';
import { totp } from '../src/mfa.js';

const binary = process.env.MONGOMS_SYSTEM_BINARY;
test('2FA setup, challenge, replay denial, recovery and disable on a disposable replica set', { timeout: 180000 }, async () => {
  const previous = process.env.PARAKH_MFA_ENCRYPTION_KEY;
  process.env.PARAKH_MFA_ENCRYPTION_KEY = '9'.repeat(64);
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: binary ? { systemBinary: binary } : { version: '8.0.16' } });
  const db = createDatabase(mongo.getUri(), 'parakh_mfa_integration');
  const config = { webOrigin: 'http://127.0.0.1:5173', secureCookies: false };
  let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
  try {
    await db.connect();
    const password = 'A long, unique password for this test';
    const userId = new ObjectId();
    await db.users.insertOne({ _id: userId, email: 'mfa@example.test', name: 'MFA Test', passwordHash: await hashPassword(password), createdAt: new Date() });
    server = createApp(async () => true, createAuthRouter(db, config)).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
    const url = `http://127.0.0.1:${addr.port}/v1/auth`;
    async function post(path: string, body: object, cookie = '') {
      return fetch(url + path, { method: 'POST', headers: { Origin: config.webOrigin, 'X-Parakh-Request': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    }
    const login = await post('/login', { email: 'mfa@example.test', password });
    assert.equal(login.status, 200, await login.clone().text());
    const firstCookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const setup = await post('/mfa/setup', { password }, firstCookie);
    assert.equal(setup.status, 200, await setup.clone().text());
    const { secret, otpauthUrl } = await setup.json() as { secret: string; otpauthUrl: string };
    assert.match(otpauthUrl, /^otpauth:\/\/totp\//);
    const enable = await post('/mfa/enable', { code: totp(secret) }, firstCookie);
    assert.equal(enable.status, 200, await enable.clone().text());
    const { recoveryCodes } = await enable.json() as { recoveryCodes: string[] };
    assert.equal(recoveryCodes.length, 10);
    const activeCookie = enable.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await fetch(url + '/me', { headers: { Cookie: firstCookie } })).status, 401);
    assert.equal((await fetch(url + '/me', { headers: { Cookie: activeCookie } })).status, 200);
    const challengeResponse = await post('/login', { email: 'mfa@example.test', password });
    assert.equal(challengeResponse.status, 202, await challengeResponse.clone().text());
    assert.equal(challengeResponse.headers.get('set-cookie'), null);
    const { challenge } = await challengeResponse.json() as { challenge: string };
    assert.equal((await fetch(url + '/me')).status, 401);
    // The code used at enrollment cannot be replayed for sign-in.
    assert.equal((await post('/mfa/verify', { challenge, code: totp(secret) })).status, 401);
    const recoveryLogin = await post('/mfa/verify', { challenge, code: recoveryCodes[0] });
    assert.equal(recoveryLogin.status, 200, await recoveryLogin.clone().text());
    assert.equal((await post('/mfa/verify', { challenge, code: recoveryCodes[0] })).status, 401);
    const stored = await db.client.db('parakh_mfa_integration').collection('mfaCredentials').findOne({ _id: userId });
    assert.ok(stored?.encryptedSecret);
    assert.ok(!JSON.stringify(stored).includes(secret));
    assert.ok(!JSON.stringify(stored).includes(recoveryCodes[0]!));
    delete process.env.PARAKH_MFA_ENCRYPTION_KEY;
    const missingKey = await post('/login', { email: 'mfa@example.test', password });
    assert.equal(missingKey.status, 503);
    process.env.PARAKH_MFA_ENCRYPTION_KEY = '9'.repeat(64);
    const recoveryCookie = recoveryLogin.headers.get('set-cookie')!.split(';')[0]!;
    const status = await fetch(url + '/mfa', { headers: { Cookie: recoveryCookie } });
    assert.equal((await status.json() as { recoveryCodesRemaining: number }).recoveryCodesRemaining, 9);
    const disable = await post('/mfa/disable', { password, code: recoveryCodes[1] }, recoveryCookie);
    assert.equal(disable.status, 200, await disable.clone().text());
    assert.equal((await fetch(url + '/me', { headers: { Cookie: recoveryCookie } })).status, 401);
    assert.equal((await post('/login', { email: 'mfa@example.test', password })).status, 200);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    await db.close(); await mongo.stop();
    if (previous === undefined) delete process.env.PARAKH_MFA_ENCRYPTION_KEY;
    else process.env.PARAKH_MFA_ENCRYPTION_KEY = previous;
  }
});
