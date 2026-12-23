import assert from 'node:assert/strict';
import test from 'node:test';

import {
  generateSessionToken,
  hashSessionToken,
  isSessionExpired,
  isSessionToken,
  SESSION_DURATION_MS,
} from '../src/sessions.js';

test('generated session tokens have the expected format', () => {
  const token = generateSessionToken();

  assert.equal(token.length, 43);
  assert.equal(isSessionToken(token), true);
});

test('separately generated tokens differ', () => {
  const first = generateSessionToken();
  const second = generateSessionToken();

  assert.notEqual(first, second);
});

test('invalid token values are rejected', () => {
  const invalidValues: unknown[] = [
    undefined,
    null,
    123,
    {},
    '',
    'short',
    'a'.repeat(42),
    'a'.repeat(44),
    '!'.repeat(43),
  ];

  for (const value of invalidValues) {
    assert.equal(isSessionToken(value), false);
  }
});

test('token hashing is deterministic and does not store the raw token', () => {
  const token = generateSessionToken();
  const hash = hashSessionToken(token);

  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(hashSessionToken(token), hash);
  assert.notEqual(hash, token);

  assert.notEqual(hashSessionToken(generateSessionToken()), hash);
});

test('session expiry is enforced at the exact boundary', () => {
  const now = new Date('2026-01-01T12:00:00.000Z');

  assert.equal(isSessionExpired(new Date(now.getTime() + 1), now), false);

  assert.equal(isSessionExpired(new Date(now), now), true);

  assert.equal(isSessionExpired(new Date(now.getTime() - 1), now), true);
});

test('invalid expiry dates are rejected', () => {
  assert.equal(isSessionExpired(new Date('invalid')), true);
});

test('the session duration is eight hours', () => {
  assert.equal(SESSION_DURATION_MS, 28_800_000);
});
