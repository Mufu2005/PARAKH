import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalRunner } from '../src/runner.js';
import { createRunnerServer } from '../src/server.js';

test('server-side enrollment and scope sync keep token out of browser origins', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'parakh-auto-'));
  const runner = new LocalRunner(join(dir, 'runner.json'));
  const server = createRunnerServer(runner);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base =
      'http://127.0.0.1:' + (server.address() as { port: number }).port;
    assert.equal(
      (
        await fetch(base + '/setup', {
          headers: { Origin: 'https://attacker.example' },
        })
      ).status,
      403,
    );
    const wrongHost = await new Promise<number>((resolve, reject) => {
      get(
        base + '/setup',
        { headers: { Host: 'attacker.example' } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      ).on('error', reject);
    });
    assert.equal(wrongHost, 403);
    const setup = (await (await fetch(base + '/setup')).json()) as {
      code: string;
      paired: boolean;
    };
    assert.equal(setup.paired, false);
    const pairing = await fetch(base + '/pair', {
      method: 'POST',
      body: JSON.stringify({
        organizationId: 'a'.repeat(24),
        code: setup.code,
      }),
    });
    assert.equal(pairing.status, 201);
    const identity = (await pairing.json()) as { token: string };
    assert.equal(
      ((await (await fetch(base + '/setup')).json()) as { code: string | null })
        .code,
      null,
    );
    const headers = {
      Authorization: 'Bearer ' + identity.token,
      'Content-Type': 'application/json',
    };
    const scope = {
      id: 'approved',
      environment: 'production',
      network: 'localhost',
      scheme: 'http',
      host: '127.0.0.1',
      ports: [5173],
      pathPrefixes: ['/'],
      excludedPaths: [],
      allowedCommands: ['seo.crawl'],
      maxPages: 5,
      maxDepth: 1,
      maxRequests: 10,
      timeoutMs: 3000,
    };
    assert.equal(
      (
        await fetch(base + '/targets/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify(scope),
        })
      ).status,
      200,
    );
    const profile = (await (
      await fetch(base + '/profile', { headers })
    ).json()) as { targets: { id: string }[] };
    assert.equal(profile.targets.length, 1);
    assert.equal(profile.targets[0]?.id, 'approved');
    assert.equal(
      (
        await fetch(base + '/targets/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ...scope,
            allowedCommands: ['seo.crawl', 'ui.test'],
            allowWriteTests: true,
          }),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(base + '/profile', {
          headers: { Authorization: 'Bearer ' + '0'.repeat(64) },
        })
      ).status,
      403,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
