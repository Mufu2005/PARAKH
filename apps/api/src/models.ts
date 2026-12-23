import type { ObjectId } from 'mongodb';

// Roles belong to an organization, not globally to a user.
export type OrganizationRole = 'owner' | 'admin' | 'assessor' | 'viewer';

export interface MembershipAuditEvent {
  _id: ObjectId;
  orgId: ObjectId;
  actorUserId: ObjectId;
  targetUserId: ObjectId;
  action: 'membership.added' | 'membership.role_changed';
  previousRole: OrganizationRole | null;
  role: OrganizationRole;
  createdAt: Date;
}

export interface User {
  _id: ObjectId;
  email: string;
  name: string;
  // Store only the password hash, never the original password.
  passwordHash: string;
  createdAt: Date;
}

export interface Organization {
  lockVersion?: number;
  updatedAt?: Date;
  _id: ObjectId;
  name: string;
  createdAt: Date;
}

export interface Membership {
  _id: ObjectId;
  orgId: ObjectId;
  userId: ObjectId;
  role: OrganizationRole;
  // Used later to coordinate concurrent permission changes.
  permissionVersion: number;
  createdAt: Date;
}

export interface Session {
  _id: ObjectId;
  userId: ObjectId;
  // Store a hash of the session token, never the browser's raw token.
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
}
