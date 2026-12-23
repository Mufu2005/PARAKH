import assert from 'node:assert/strict';
import test from 'node:test';
import { registrationSchema } from '../src/registration.js';

// Test-only input. These tests do not create database records.
const validAccount = {
  name: 'PARAKH Test User',
  email: 'optional-org@example.test',
  password: 'test-only-password-12345',
};

test('registration accepts an omitted organization name', () => {
  const result = registrationSchema.safeParse(validAccount);

  assert.equal(result.success, true);

  if (result.success) {
    assert.equal(result.data.organizationName, undefined);
  }
});

test('registration treats null and blank organization names as absent', () => {
  for (const organizationName of [null, '', '   ']) {
    const result = registrationSchema.safeParse({
      ...validAccount,
      organizationName,
    });

    assert.equal(result.success, true);

    if (result.success) {
      assert.equal(result.data.organizationName, undefined);
    }
  }
});

test('registration trims a provided organization name', () => {
  const result = registrationSchema.safeParse({
    ...validAccount,
    organizationName: '  PARAKH Team  ',
  });

  assert.equal(result.success, true);

  if (result.success) {
    assert.equal(result.data.organizationName, 'PARAKH Team');
  }
});

test('registration rejects invalid organization names', () => {
  for (const organizationName of ['A', 'A'.repeat(101), 123, false, {}, []]) {
    const result = registrationSchema.safeParse({
      ...validAccount,
      organizationName,
    });

    assert.equal(result.success, false);
  }
});

test('name, email and password remain required', () => {
  for (const field of ['name', 'email', 'password'] as const) {
    const input: Record<string, unknown> = { ...validAccount };
    delete input[field];

    assert.equal(registrationSchema.safeParse(input).success, false);
  }
});

test('account-only signup rejects caller-supplied privileges', () => {
  for (const extra of [
    { role: 'owner' },
    { userId: 'caller-selected-id' },
    { orgId: 'caller-selected-organization' },
  ]) {
    assert.equal(
      registrationSchema.safeParse({
        ...validAccount,
        ...extra,
      }).success,
      false,
    );
  }
});
