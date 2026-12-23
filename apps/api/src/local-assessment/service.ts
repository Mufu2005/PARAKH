import type { TestDefinition } from '@parakh/contracts/playwright-test';
import { ObjectId, type ClientSession, type Db } from 'mongodb';
import { AppError } from '../errors.js';
export type LocalState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface LocalJob {
  _id: ObjectId; orgId: ObjectId; projectId: ObjectId; userId: ObjectId;
  runnerId: string; targetId: string; targetVersion: number; command: string; url: string;
  credentialRef?: string; definition?: TestDefinition; writeAuthorization?: true; timeoutMs: number; state: LocalState; revision: number;
  attempt: number; availableAt: Date; leaseUntil: Date; runId?: string;
  events: { state: LocalState; reason: string; at: Date; actor: string }[];
}
export const jobs = (db: Db) => db.collection<LocalJob>('localAssessmentJobs');
export const terminal = (s: LocalState) => ['completed', 'failed', 'cancelled'].includes(s);
export async function transition(db: Db, old: LocalJob, state: LocalState, reason: string, actor: string, session: ClientSession, extra: Partial<LocalJob> = {}) {
  const scope = { _id: old._id, orgId: old.orgId, projectId: old.projectId };
  const now = new Date();
  const changed = await jobs(db).updateOne({ ...scope, revision: old.revision, state: old.state },
    { $inc: { revision: 1 }, $set: { state, ...extra }, $push: { events: { state, reason, at: now, actor } } }, { session });
  if (!changed.matchedCount) throw new AppError(409, 'STALE_JOB', 'Job changed.');
  const parent = await db.collection('assessments').updateOne(scope, { $set: { status: state, updatedAt: now }, $inc: { version: 1 } }, { session });
  if (!parent.matchedCount) throw new AppError(404, 'NOT_FOUND', 'Assessment unavailable.');
  await db.collection('platformEvents').insertOne({ _id: new ObjectId(), orgId: old.orgId, actorId: old.userId,
    action: 'local-job.' + state, resourceId: old._id, createdAt: now }, { session });
}
