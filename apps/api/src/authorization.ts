import { ObjectId } from 'mongodb';

import { AppError } from './errors.js';
import type { Membership } from './models.js';

export type OrganizationPermission = 'organization:read' | 'members:read';

// Explicit permission lists: unknown roles receive no permissions.
export function hasOrganizationPermission(
  role: unknown,
  permission: OrganizationPermission,
): boolean {
  switch (permission) {
    case 'organization:read':
      return (
        role === 'owner' ||
        role === 'admin' ||
        role === 'assessor' ||
        role === 'viewer'
      );

    case 'members:read':
      return role === 'owner' || role === 'admin';

    default:
      return false;
  }
}

// Accept a lookup function so authorization can be tested without
// connecting to Atlas. Production supplies the MongoDB lookup.
type FindMembership = (filter: {
  userId: ObjectId;
  orgId: ObjectId;
}) => Promise<Membership | null>;

export async function authorizeOrganization(
  userId: ObjectId,
  rawOrgId: unknown,
  permission: OrganizationPermission,
  findMembership: FindMembership,
): Promise<{ orgId: ObjectId; membership: Membership }> {
  if (typeof rawOrgId !== 'string' || !/^[a-fA-F0-9]{24}$/.test(rawOrgId)) {
    throw new AppError(
      400,
      'INVALID_ORGANIZATION_ID',
      'The organization ID is invalid.',
    );
  }

  const orgId = new ObjectId(rawOrgId);

  // Both IDs must be included. Looking up by user alone would allow
  // a role in one organization to grant access to another.
  const membership = await findMembership({ userId, orgId });

  if (
    !membership ||
    !membership.userId.equals(userId) ||
    !membership.orgId.equals(orgId)
  ) {
    // Use the same response for missing and inaccessible organizations.
    throw new AppError(
      404,
      'ORGANIZATION_NOT_FOUND',
      'Organization not found.',
    );
  }

  if (!hasOrganizationPermission(membership.role, permission)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Your organization role does not permit this action.',
    );
  }

  return { orgId, membership };
}
