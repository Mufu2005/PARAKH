import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { createApp } from '../src/app.js';

const scenarios = [
  {
    name: 'returns 200 when the dependency is ready',
    check: async () => true,
    expectedStatus: 200,
  },
  {
    name: 'returns 503 when the dependency is unavailable',
    check: async () => false,
    expectedStatus: 503,
  },
  {
    name: 'returns 503 without exposing internal errors',
    check: async (): Promise<boolean> => {
      throw new Error('Sensitive internal database information');
    },
    expectedStatus: 503,
  },
];

for (const scenario of scenarios) {
  test(scenario.name, async () => {
    // Use an available temporary port for each test.
    const server = createApp(scenario.check).listen(0, '127.0.0.1');

    await once(server, 'listening');

    try {
      const address = server.address();

      assert(address && typeof address !== 'string');

      const base = `http://127.0.0.1:${address.port}`;

      const response = await fetch(`${base}/ready`);

      assert.equal(response.status, scenario.expectedStatus);

      assert.deepEqual(await response.json(), {
        status: scenario.expectedStatus === 200 ? 'ready' : 'unavailable',
      });

      // Database failure must not change process liveness.
      const health = await fetch(`${base}/health`);

      assert.equal(health.status, 200);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
  });
}
