import assert from 'node:assert/strict';
import test from 'node:test';

import { registrationSchema } from '../src/registration.js';
import { readAuthConfig } from '../src/auth-config.js';

// Synthetic data used only for validation tests.
const validInput = {
  name: 'Test User',
  email: 'person@example.test',
  password: 'A sample registration passphrase!',
  organizationName: 'Test Organization',
};

test('registration normalizes email and trims names', () => {
  const result = registrationSchema.parse({
    ...validInput,
    name: '  Test User  ',
    email: '  PERSON@EXAMPLE.TEST  ',
    organizationName: '  Test Organization  ',
  });

  assert.equal(result.name, 'Test User');
  assert.equal(result.email, 'person@example.test');
  assert.equal(result.organizationName, 'Test Organization');
});

test('registration preserves password whitespace', () => {
  const password = ` ${validInput.password} `;

  const result = registrationSchema.parse({
    ...validInput,
    password,
  });

  assert.equal(result.password, password);
});

test('registration rejects client-supplied roles', () => {
  const result = registrationSchema.safeParse({
    ...validInput,
    role: 'admin',
  });

  assert.equal(result.success, false);
});

test('registration rejects invalid fields', () => {
  const invalidInputs = [
    { ...validInput, email: 'not-an-email' },
    { ...validInput, password: 'short' },
    { ...validInput, password: 'x'.repeat(129) },
    { ...validInput, name: ' ' },
    { ...validInput, organizationName: 'A' },
    { ...validInput, email: { $ne: null } },
  ];

  for (const input of invalidInputs) {
    assert.equal(registrationSchema.safeParse(input).success, false);
  }
});

test('development uses local origin and non-Secure cookies', () => {
  assert.deepEqual(readAuthConfig({}), {
    webOrigin: 'http://127.0.0.1:5173',
    secureCookies: false,
  });
});

test('production requires an explicit HTTPS origin', () => {
  assert.throws(() => readAuthConfig({ NODE_ENV: 'production' }));

  assert.throws(() =>
    readAuthConfig({
      NODE_ENV: 'production',
      WEB_ORIGIN: 'http://example.test',
    }),
  );

  assert.equal(
    readAuthConfig({
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://example.test',
    }).secureCookies,
    true,
  );
});

test('origins with paths or credentials are rejected', () => {
  for (const origin of [
    'http://127.0.0.1:5173/',
    'https://example.test/path',
    'https://user:password@example.test',
  ]) {
    assert.throws(() => readAuthConfig({ WEB_ORIGIN: origin }));
  }
});
