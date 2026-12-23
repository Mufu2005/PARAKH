import type { ObjectId } from 'mongodb';
import type { TargetInput } from './platform-schema.js';
export interface Project {
  _id: ObjectId;
  orgId: ObjectId;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lockVersion: number;
}
export interface ScopeApproval {
  actorId: ObjectId;
  evidenceRef: string;
  approvedAt: Date;
  expiresAt: Date;
  targetVersion: number;
}
export interface Target extends TargetInput {
  _id: ObjectId;
  orgId: ObjectId;
  projectId: ObjectId;
  version: number;
  approval: ScopeApproval | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface Assessment {
  _id: ObjectId;
  orgId: ObjectId;
  projectId: ObjectId;
  targetId: ObjectId;
  name: string;
  mode: 'black-box' | 'white-box' | 'full';
  status: import('@parakh/contracts/assessment-data').Assessment['status'];
  createdBy: ObjectId;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  targetSnapshot: Target;
}
export interface PlatformEvent {
  _id: ObjectId;
  orgId: ObjectId;
  actorId: ObjectId;
  action: string;
  resourceId: ObjectId;
  createdAt: Date;
}
