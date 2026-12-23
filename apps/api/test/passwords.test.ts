import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  PasswordBusyError,
  verifyPassword,
} from '../src/passwords.js';

// Synthetic test data only. Never use a real password in tests.
const password = 'A sample passphrase for tests!';

test('correct password succeeds; wrong password fails', async () => {
  const hash = await hashPassword(password);

  assert.equal(await verifyPassword(password, hash), true);

  assert.equal(
    await verifyPassword('A different test passphrase!', hash),
    false,
  );
});

test('random salts produce different hashes', async () => {
  // The same password must not produce identical stored hashes.
  const first = await hashPassword(password);
  const second = await hashPassword(password);

  assert.notEqual(first, second);
});

test('spaces are preserved', async () => {
  const spacedPassword = ` ${password} `;
  const hash = await hashPassword(spacedPassword);

  assert.equal(await verifyPassword(spacedPassword, hash), true);
  assert.equal(await verifyPassword(password, hash), false);
});

test('invalid lengths are rejected', async () => {
  await assert.rejects(hashPassword('short'), RangeError);

  await assert.rejects(hashPassword('a'.repeat(129)), RangeError);

  assert.equal(
    await verifyPassword('a'.repeat(129), DUMMY_PASSWORD_HASH),
    false,
  );
});

test('malformed hashes fail closed', async () => {
  const invalidHashes = [
    '',
    'plain-text',
    `${DUMMY_PASSWORD_HASH}$extra`,
    DUMMY_PASSWORD_HASH.replace('scrypt-v1', 'scrypt-v2'),
  ];

  for (const hash of invalidHashes) {
    assert.equal(await verifyPassword(password, hash), false);
  }
});

test('dummy hash does not authenticate', async () => {
  assert.equal(await verifyPassword(password, DUMMY_PASSWORD_HASH), false);
});

test('concurrent work is bounded and capacity recovers', async () => {
  // These calls occupy both available hashing slots.
  const pending = [hashPassword(password), hashPassword(password)];

  try {
    // A third simultaneous operation must be rejected.
    await assert.rejects(hashPassword(password), PasswordBusyError);
  } finally {
    // Always finish the pending operations before leaving the test.
    await Promise.all(pending);
  }

  // The service must accept work again after capacity is released.
  const hash = await hashPassword(password);

  assert.equal(await verifyPassword(password, hash), true);
});
