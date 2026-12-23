import assert from 'node:assert/strict';
import test from 'node:test';

import { canManageMembership } from '../src/membership-policy.js';

test('owners can add all supported non-owner roles', () => {
  for (const role of ['admin', 'assessor', 'viewer']) {
    assert.equal(canManageMembership('owner', role), true);
  }
});

test('admins can add only assessors and viewers', () => {
  assert.equal(canManageMembership('admin', 'assessor'), true);
  assert.equal(canManageMembership('admin', 'viewer'), true);
  assert.equal(canManageMembership('admin', 'admin'), false);
});

test('admins cannot modify existing admins', () => {
  for (const desired of ['admin', 'assessor', 'viewer']) {
    assert.equal(canManageMembership('admin', desired, 'admin'), false);
  }
});

test('admins cannot promote lower roles to admin', () => {
  assert.equal(canManageMembership('admin', 'admin', 'viewer'), false);
});

test('owner membership is protected from every actor', () => {
  for (const actor of ['owner', 'admin', 'assessor', 'viewer']) {
    assert.equal(canManageMembership(actor, 'viewer', 'owner'), false);
  }
});

test('owner cannot be assigned through membership management', () => {
  assert.equal(canManageMembership('owner', 'owner'), false);
});

test('assessors, viewers and unknown roles cannot manage members', () => {
  for (const actor of ['assessor', 'viewer', 'superadmin', null]) {
    assert.equal(canManageMembership(actor, 'viewer'), false);
  }
});

test('unknown target roles fail closed', () => {
  assert.equal(canManageMembership('owner', 'viewer', 'superadmin'), false);
});
