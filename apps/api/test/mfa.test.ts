import assert from 'node:assert/strict';
import test from 'node:test';
import { matchingStep, totp } from '../src/mfa.js';

test('RFC 6238 SHA-1 vector, bounded drift and malformed codes', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(secret, 1), '287082');
  assert.equal(matchingStep(secret, '287082', 59_000), 1);
  assert.equal(matchingStep(secret, '287082', 150_000), null);
  assert.equal(matchingStep(secret, '28708a', 59_000), null);
  assert.equal(matchingStep(secret, '0000000', 59_000), null);
});
