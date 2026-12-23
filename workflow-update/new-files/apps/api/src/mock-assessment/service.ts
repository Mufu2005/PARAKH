import { ObjectId, type Db, type ClientSession } from 'mongodb';
import { AppError } from '../errors.js';
export type State = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface Job {
  _id: ObjectId;
  orgId: ObjectId;
  projectId: ObjectId;
  userId: ObjectId;
  state: State;
  revision: number;
  attempt: number;
  availableAt: Date;
  leaseUntil: Date;
  timeoutMs: number;
  runId?: string;
  events: { state: State; reason: string; at: Date; actor: string }[];
}
export type Parent = { _id: ObjectId; orgId: ObjectId; projectId: ObjectId };
export const missing = () =>
  new AppError(404, 'NOT_FOUND', 'Assessment job unavailable.');
export const jobs = (db: Db) => db.collection<Job>('mockAssessmentJobs');
export const parentOf = (j: Parent): Parent => ({
  _id: j._id,
  orgId: j.orgId,
  projectId: j.projectId,
});
export const terminal = (s: State) =>
  ['completed', 'failed', 'cancelled'].includes(s);
export async function transition(
  db: Db,
  j: Job,
  state: State,
  reason: string,
  actor: string,
  tx: ClientSession,
  extra: Partial<Job> = {},
) {
  const filter = parentOf(j),
    now = new Date();
  const result = await jobs(db).updateOne(
    { ...filter, revision: j.revision },
    {
      $inc: { revision: 1 },
      $set: { ...extra, state },
      $push: { events: { state, reason, at: now, actor } },
    },
    { session: tx },
  );
  if (!result.matchedCount)
    throw new AppError(409, 'STALE_JOB', 'Job changed.');
  const updated = await db
    .collection('assessments')
    .updateOne(
      filter,
      { $set: { status: state, updatedAt: now }, $inc: { version: 1 } },
      { session: tx },
    );
  if (!updated.matchedCount) throw missing();
}
export class AssessmentService {
  constructor(private db: Db) {}
  async enqueue(
    p: Parent,
    userId: ObjectId,
    timeoutMs: number,
    tx: ClientSession,
  ) {
    const old = await jobs(this.db).findOne(p, { session: tx });
    if (old) return old;
    const now = new Date();
    const changed = await this.db
      .collection('assessments')
      .updateOne(
        { ...p, status: 'draft' },
        { $set: { status: 'queued', updatedAt: now }, $inc: { version: 1 } },
        { session: tx },
      );
    if (!changed.matchedCount)
      throw new AppError(409, 'DRAFT_REQUIRED', 'Select a current draft.');
    const userQuota = this.db.collection<{ _id: string; used: number }>(
      'mockUserDailyUsage',
    );
    const quota = await userQuota.findOneAndUpdate(
      { _id: userId.toHexString() + '/' + now.toISOString().slice(0, 10) },
      { $inc: { used: 1 } },
      { upsert: true, returnDocument: 'after', session: tx },
    );
    if (!quota || quota.used > 10)
      throw new AppError(
        429,
        'DAILY_QUOTA',
        'Daily limit of ten fixture jobs reached.',
      );
    const job: Job = {
      ...p,
      userId,
      timeoutMs,
      state: 'queued',
      attempt: 0,
      revision: 1,
      availableAt: now,
      leaseUntil: now,
      events: [
        {
          state: 'queued',
          reason: 'Fixture requested',
          at: now,
          actor: userId.toHexString(),
        },
      ],
    };
    await jobs(this.db).insertOne(job, { session: tx });
    return job;
  }
  async cancel(p: Parent, userId: ObjectId, tx: ClientSession) {
    const j = await jobs(this.db).findOne(p, { session: tx });
    if (!j) throw missing();
    if (!terminal(j.state))
      await transition(
        this.db,
        j,
        'cancelled',
        'Cancellation requested',
        userId.toHexString(),
        tx,
      );
  }
}
