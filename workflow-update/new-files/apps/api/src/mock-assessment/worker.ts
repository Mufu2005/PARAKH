import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { ObjectId, type Db } from 'mongodb';
import { createHash } from 'node:crypto';
import { openRun, runWriter } from '../assessment-data/store.js';
import { ArtifactService, ToolRunner } from './tools.js';
import { jobs, parentOf, transition } from './service.js';
const planHash = createHash('sha256')
  .update('parakh.mock.heading.v1')
  .digest('hex');
export class AssessmentQueue {
  private queue: Queue;
  constructor(
    private db: Db,
    connection: ConnectionOptions,
    private name = 'parakh-fixture-v1',
  ) {
    this.queue = new Queue(name, { connection });
  }
  async dispatch() {
    const now = new Date();
    // Mongo is the durable outbox. Redis loss or a crash between commit and
    // enqueue is recovered by the next poll. Revision fences stale deliveries.
    const ready = jobs(this.db)
      .find({
        $or: [
          { state: 'queued', availableAt: { $lte: now } },
          { state: 'running', leaseUntil: { $lte: now } },
        ],
      })
      .sort({ availableAt: 1 })
      .limit(100);
    for await (const j of ready)
      await this.queue.add(
        'fixture',
        { id: j._id.toHexString(), revision: j.revision },
        {
          jobId: j._id + '-' + j.revision,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
  }
  close() {
    return this.queue.close();
  }
}
export class AssessmentWorker {
  constructor(
    private db: Db,
    private artifacts: ArtifactService,
    private runner = new ToolRunner(),
  ) {}
  listen(connection: ConnectionOptions, name = 'parakh-fixture-v1') {
    return new Worker(
      name,
      (job) => this.process(job.data.id, job.data.revision),
      { connection, concurrency: 2 },
    );
  }
  async process(id: string, revision: number) {
    const db = this.db,
      filter = { _id: new ObjectId(id), revision };
    const j = await db.client.withSession((s) =>
      s.withTransaction(async () => {
        const old = await jobs(db).findOne(filter, { session: s });
        if (!old) return null;
        if (old.state === 'queued' && old.availableAt > new Date()) return null;
        if (
          old.state !== 'queued' &&
          !(old.state === 'running' && old.leaseUntil <= new Date())
        )
          return null;
        if (old.attempt >= 3) {
          await transition(
            db,
            old,
            'failed',
            'Attempt limit reached',
            'worker',
            s,
          );
          return null;
        }
        await transition(
          db,
          old,
          'running',
          'Worker claimed fixture',
          'worker',
          s,
          {
            attempt: old.attempt + 1,
            leaseUntil: new Date(Date.now() + 60000),
          },
        );
        return jobs(db).findOne(parentOf(old), { session: s });
      }),
    );
    if (!j) return;
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), j.timeoutMs);
    const watch = setInterval(() => {
      void jobs(db)
        .findOne({ ...filter, revision: j.revision, state: 'running' })
        .then((row) => {
          if (!row) control.abort();
        })
        .catch(() => control.abort());
    }, 150);
    try {
      const result = await this.runner.run(control.signal);
      control.signal.throwIfAborted();
      await db.client.withSession((s) =>
        s.withTransaction(async () => {
          const current = await jobs(db).findOne(
            { ...filter, revision: j.revision, state: 'running' },
            { session: s },
          );
          if (!current) return;
          const scope = {
            orgId: j.orgId.toHexString(),
            projectId: j.projectId.toHexString(),
            assessmentId: id,
          };
          const run = await openRun(
            db,
            scope,
            { planHash, attempt: 1 },
            'mock-worker',
            s,
            id,
          );
          const full = { ...scope, runId: run.id },
            w = runWriter(db, full, 'mock-worker', s);
          const bytes = await this.artifacts.store(full, result.raw);
          const outcome = {
            status: 'failed',
            assertion: 'Fixture heading visible',
          };
          const mod = await w.recordModule({
            moduleKey: 'mock-heading',
            moduleVersion: '1',
            result: outcome,
          });
          const exec = await w.recordExecution({
            moduleId: mod.id,
            attempt: j.attempt,
            tool: 'mock-heading',
            adapter: 'fixture-heading',
            toolVersion: '1',
            adapterVersion: '1',
            scopeHash: planHash,
            outcome: { state: 'succeeded', result: outcome },
          });
          const art = await w.registerArtifact({
            ...bytes,
            executionId: exec.id,
            sourceRecordKey: 'fixture-output',
            kind: 'report',
            mediaType: 'application/json',
            classification: 'internal',
            redactionStatus: 'redacted',
          });
          const e = await w.acceptEvidence({
            executionId: exec.id,
            sourceRecordKey: 'heading',
            subject: 'Built-in mock page',
            classification: 'internal',
            observedAt: new Date().toISOString(),
            observation: result.observation,
            artifactIds: [art.id],
          });
          await w.publishAssertion({
            publicationKey: 'mock-heading',
            evidenceId: e.id,
            severity: 'low',
          });
          await w.close('completed');
          await transition(
            db,
            current,
            'completed',
            'Finding published',
            'worker',
            s,
            { runId: run.id },
          );
        }),
      );
    } catch {
      await db.client.withSession((s) =>
        s.withTransaction(async () => {
          const current = await jobs(db).findOne(
            { ...filter, revision: j.revision, state: 'running' },
            { session: s },
          );
          if (current)
            await transition(
              db,
              current,
              j.attempt < 3 ? 'queued' : 'failed',
              control.signal.aborted
                ? 'Tool timeout or interruption'
                : 'Fixture processing error',
              'worker',
              s,
              { availableAt: new Date(Date.now() + 500 * 2 ** j.attempt) },
            );
        }),
      );
    } finally {
      clearTimeout(timer);
      clearInterval(watch);
    }
  }
}
