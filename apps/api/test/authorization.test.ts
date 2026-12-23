import assert from 'node:assert/strict';
import test from 'node:test';
import { ObjectId } from 'mongodb';

import {
  authorizeOrganization,
  hasOrganizationPermission,
} from '../src/authorization.js';
import { AppError } from '../src/errors.js';
import type { Membership } from '../src/models.js';

const userId = new ObjectId();
const orgId = new ObjectId();

function member(role: Membership['role']): Membership {
  return {
    _id: new ObjectId(),
    userId,
    orgId,
    role,
    permissionVersion: 0,
    createdAt: new Date(),
  };
}

function isHttpError(status: number) {
  return (error: unknown) =>
    error instanceof AppError && error.status === status;
}

test('all recognized roles can read their organization', () => {
  for (const role of ['owner', 'admin', 'assessor', 'viewer']) {
    assert.equal(hasOrganizationPermission(role, 'organization:read'), true);
  }
});

test('only owners and admins can read the member list', () => {
  for (const role of ['owner', 'admin']) {
    assert.equal(hasOrganizationPermission(role, 'members:read'), true);
  }

  for (const role of ['assessor', 'viewer', 'superadmin', null]) {
    assert.equal(hasOrganizationPermission(role, 'members:read'), false);
  }

  assert.equal(
    hasOrganizationPermission('superadmin', 'organization:read'),
    false,
  );
});

test('membership lookup includes both user and organization', async () => {
  const result = await authorizeOrganization(
    userId,
    orgId.toHexString(),
    'organization:read',
    async (filter) => {
      assert.ok(filter.userId.equals(userId));
      assert.ok(filter.orgId.equals(orgId));
      return member('viewer');
    },
  );

  assert.equal(result.membership.role, 'viewer');
});

test('missing membership denies access', async () => {
  await assert.rejects(
    authorizeOrganization(
      userId,
      orgId.toHexString(),
      'organization:read',
      async () => null,
    ),
    isHttpError(404),
  );
});

test('membership in another organization cannot grant access', async () => {
  await assert.rejects(
    authorizeOrganization(
      userId,
      new ObjectId().toHexString(),
      'organization:read',
      async () => member('owner'),
    ),
    isHttpError(404),
  );
});

test('another user membership cannot grant access', async () => {
  await assert.rejects(
    authorizeOrganization(
      new ObjectId(),
      orgId.toHexString(),
      'organization:read',
      async () => member('owner'),
    ),
    isHttpError(404),
  );
});

test('viewer cannot read the member list', async () => {
  await assert.rejects(
    authorizeOrganization(
      userId,
      orgId.toHexString(),
      'members:read',
      async () => member('viewer'),
    ),
    isHttpError(403),
  );
});

test('role changes apply on the next authorization check', async () => {
  let current = member('admin');
  const lookup = async () => current;

  await authorizeOrganization(
    userId,
    orgId.toHexString(),
    'members:read',
    lookup,
  );

  current = member('viewer');

  await assert.rejects(
    authorizeOrganization(userId, orgId.toHexString(), 'members:read', lookup),
    isHttpError(403),
  );
});

test('malformed organization IDs fail before a database lookup', async () => {
  await assert.rejects(
    authorizeOrganization(
      userId,
      'invalid-id',
      'organization:read',
      async () => {
        assert.fail('The database lookup must not run.');
      },
    ),
    isHttpError(400),
  );
});
