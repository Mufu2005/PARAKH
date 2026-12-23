import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalRunner } from '../src/runner.js';

test('runner requires a one-use organization ticket and rejects a tenant mismatch', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'runner-ticket-'));
  const org = 'a'.repeat(24);
  let consumed = false;
  const runner = new LocalRunner(join(temp, 'state.json'), undefined, async (ticket, code) => {
    assert.match(code, /^[a-f0-9]{48}$/);
    if (ticket !== 'authorized-ticket' || consumed) throw new Error('Invalid ticket');
    consumed = true;
    return org;
  });
  try {
    const code = runner.setupCode;
    assert.ok(code);
    await assert.rejects(() => runner.pair({ organizationId: org, code }), /pairing denied/i);
    await assert.rejects(() => runner.pair({ organizationId: 'b'.repeat(24), code, ticket: 'authorized-ticket' }), /pairing denied/i);
    assert.equal(consumed, true);
    await assert.rejects(() => runner.pair({ organizationId: org, code, ticket: 'authorized-ticket' }));
    assert.equal(runner.setupCode, code);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
