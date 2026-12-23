import { checkedEvidence } from './integrity.js';
import { ObjectId, type ClientSession, type Db, type Document } from 'mongodb';
import { z } from 'zod';
import * as c from '@parakh/contracts/assessment-data';
import { AppError } from '../errors.js';
import { decode, digest, toBson } from './codec.js';
import {
  defaultRetentionDays,
  purgeCollections,
  requireAssessmentData,
} from './migration.js';

const unavailable = () =>
  new AppError(404, 'NOT_FOUND', 'Record unavailable in this scope.');

const conflict = (message: string) =>
  new AppError(409, 'RECORD_CONFLICT', message);

const metadata = () => ({
  id: new ObjectId().toHexString(),
  createdAt: new Date().toISOString(),
  schemaVersion: 1 as const,
});

type Actor = c.AuditEvent['actor'];
type Tx = { db: Db; session: ClientSession; scope: c.RunScope; actor: Actor };
type Child = c.RecordKind;

async function transaction<T>(
  db: Db,
  fn: (session: ClientSession) => Promise<T>,
  existing?: ClientSession,
): Promise<T> {
  await requireAssessmentData(db);

  if (existing) {
    if (!existing.inTransaction())
      throw new Error('Active transaction required');

    return fn(existing);
  }

  return db.client.withSession((session) =>
    session.withTransaction(() => fn(session), {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
      readPreference: 'primary',
    }),
  );
}

async function audit(
  tx: Tx,
  action: c.AuditEvent['action'],
  resourceId: string,
) {
  const row = c.auditEvent.parse({
    ...metadata(),
    ...tx.scope,
    actor: tx.actor,
    action,
    resourceId,
  });

  await tx.db
    .collection('assessmentAuditEvents')
    .insertOne(toBson(row), { session: tx.session });
}

async function put<N extends Child>(
  tx: Tx,
  name: N,
  data: unknown,
  action: c.AuditEvent['action'],
) {
  const row = c.schemas[name].parse(data);

  await tx.db.collection(name).insertOne(toBson(row), {
    session: tx.session,
  });

  await audit(tx, action, row.id);
  return row as z.output<(typeof c.schemas)[N]>;
}

async function readChild<N extends Child>(
  tx: Tx,
  name: N,
  id: string,
) {
  const row = await tx.db.collection(name).findOne(
    toBson({ ...tx.scope, id: c.objectId.parse(id) }),
    { session: tx.session },
  );

  if (!row) throw unavailable();

  return decode(c.schemas[name], row) as z.output<
    (typeof c.schemas)[N]
  >;
}

async function loadEvidence(tx: Tx, id: string) {
  const row = await readChild(tx, 'evidence', id);
  return checkedEvidence(row);
}

async function grounding(tx: Tx, ids: string[]) {
  const links: c.FindingEvidence[] = [];

  for (const id of ids) {
    const e = await loadEvidence(tx, id);

    links.push({
      evidenceId: e.id,
      evidenceHash: e.contentHash,
      relation: 'supports',
    });
  }

  return links;
}

function runIdentity(scope: c.RunScope) {
  const { runId, ...parent } = scope;
  return toBson({ ...parent, id: runId });
}

async function withOpenRun<T>(
  db: Db,
  scope: c.RunScope,
  actor: Actor,
  fn: (tx: Tx) => Promise<T>,
  existing?: ClientSession,
) {
  const checked = c.runScope.parse(scope);

  return transaction(
    db,
    async (session) => {
      // Every child write, close, hold and purge contends on this parent.
      const changed = await db.collection('assessmentRuns').updateOne(
        { ...runIdentity(checked), status: 'running' },
        { $inc: { writeVersion: 1 } },
        { session },
      );

      if (!changed.matchedCount) throw unavailable();

      return fn({ db, session, scope: checked, actor });
    },
    existing,
  );
}

function common(tx: Tx) {
  return { ...metadata(), ...tx.scope };
}

// The caller supplies its authenticated service principal and a scope
// from the trusted job envelope.
export function runWriter(
  db: Db,
  rawScope: c.RunScope,
  principal: string,
  existing?: ClientSession,
) {
  const scope = c.runScope.parse(rawScope);
  const actor: Actor = { kind: 'service', principal };

  const write = <T>(fn: (tx: Tx) => Promise<T>) =>
    withOpenRun(db, scope, actor, fn, existing);

  return {
    async recordModule(raw: unknown) {
      const input = c.moduleInput.parse(raw);

      return write(
        async (tx) =>
          (await existingInput(tx, 'assessmentModules', input, {
            moduleKey: input.moduleKey,
          })) ??
          put(
            tx,
            'assessmentModules',
            { ...common(tx), ...input },
            'module.recorded',
          ),
      );
    },

    async recordExecution(raw: unknown) {
      const input = c.executionInput.parse(raw);

      return write(async (tx) => {
        await readChild(tx, 'assessmentModules', input.moduleId);

        return (
          (await existingInput(tx, 'toolExecutions', input, {
            moduleId: input.moduleId,
            attempt: input.attempt,
          })) ??
          put(
            tx,
            'toolExecutions',
            { ...common(tx), ...input },
            'execution.recorded',
          )
        );
      });
    },

    async registerArtifact(raw: unknown) {
      const input = c.artifactInput.parse(raw);

      return write(async (tx) => {
        await readChild(tx, 'toolExecutions', input.executionId);

        const replay = await existingInput(tx, 'artifacts', input, {
          executionId: input.executionId,
          sourceRecordKey: input.sourceRecordKey,
        });

        if (replay) return replay;

        return put(
          tx,
          'artifacts',
          { ...common(tx), ...input },
          'artifact.registered',
        );
      });
    },

    async acceptEvidence(raw: unknown) {
      const input = c.evidenceInput.parse(raw);

      return write(async (tx) => {
        const exec = await readChild(
          tx,
          'toolExecutions',
          input.executionId,
        );

        if (exec.outcome.state !== 'succeeded')
          throw conflict(
            'An observation requires a successful tool attempt.',
          );

        const ob = input.observation;

        if (
          ob.kind === 'assertion' &&
          (exec.outcome.result.status === 'not-tested' ||
            (exec.outcome.result.status === 'passed' &&
              ob.expected !== ob.actual))
        )
          throw conflict(
            'Assertion contradicts the recorded execution outcome.',
          );

        for (const id of input.artifactIds) {
          const artifact = await readChild(tx, 'artifacts', id);

          if (artifact.executionId !== exec.id)
            throw unavailable();
        }

        const replay = await existingInput(tx, 'evidence', input, {
          executionId: exec.id,
          sourceRecordKey: input.sourceRecordKey,
        });

        if (replay) return loadEvidence(tx, replay.id);

        const body = {
          ...common(tx),
          ...input,
          origin: 'deterministic',
          tool: exec.tool,
          toolVersion: exec.toolVersion,
          adapter: exec.adapter,
          adapterVersion: exec.adapterVersion,
          scopeHash: exec.scopeHash,
        };

        return put(
          tx,
          'evidence',
          { ...body, contentHash: digest(body) },
          'evidence.accepted',
        );
      });
    },

    async recordAgent(raw: unknown) {
      const input = c.agentInput.parse(raw);

      return write(async (tx) => {
        await grounding(tx, input.inputEvidenceIds);

        return (
          (await existingInput(tx, 'agentDecisions', input, {
            sourceRecordKey: input.sourceRecordKey,
          })) ??
          put(
            tx,
            'agentDecisions',
            {
              ...common(tx),
              ...input,
              origin: 'ai-inference',
              verification: 'needs-verification',
            },
            'agent.recorded',
          )
        );
      });
    },

    async recordPolicy(raw: unknown) {
      const input = c.policyInput.parse(raw);

      return write(async (tx) => {
        await grounding(tx, input.inputEvidenceIds);

        return (
          (await existingInput(tx, 'policyDecisions', input, {
            sourceRecordKey: input.sourceRecordKey,
          })) ??
          put(
            tx,
            'policyDecisions',
            { ...common(tx), ...input, origin: 'deterministic-policy' },
            'policy.recorded',
          )
        );
      });
    },

    async proposeSpec(raw: unknown) {
      const input = c.specInput.parse(raw);

      return write(async (tx) => {
        const parent = await db.collection('assessments').findOne(
          toBson({
            orgId: scope.orgId,
            projectId: scope.projectId,
            id: scope.assessmentId,
          }),
          { session: tx.session },
        );

        if (
          !parent ||
          !parent.targetId.equals(new ObjectId(input.targetId)) ||
          parent.targetSnapshot.version !== input.targetRevision
        )
          throw unavailable();

        await grounding(tx, input.inputEvidenceIds);

        if (input.source.kind === 'ai') {
          const decision = await readChild(
            tx,
            'agentDecisions',
            input.source.agentDecisionId,
          );

          if (
            decision.purpose !== 'test-proposal' ||
            !input.inputEvidenceIds.length ||
            input.inputEvidenceIds.some(
              (id) => !decision.inputEvidenceIds.includes(id),
            )
          )
            throw conflict('AI proposal grounding mismatch.');
        }

        return (
          (await existingInput(tx, 'testCaseSpecs', input, {
            sourceRecordKey: input.sourceRecordKey,
          })) ??
          put(
            tx,
            'testCaseSpecs',
            {
              ...common(tx),
              ...input,
              status: 'proposed',
              specHash: digest({ ...scope, ...input }),
            },
            'spec.proposed',
          )
        );
      });
    },

    async publishAssertion(raw: unknown) {
      const input = c.publishAssertion.parse(raw);

      return write(async (tx) => {
        const e = await loadEvidence(tx, input.evidenceId);
        const o = e.observation;

        if (o.kind !== 'assertion' || o.actual === o.expected)
          throw conflict(
            'A demonstrated assertion mismatch is required.',
          );

        // Only normalized observations determine this claim.
        return publish(tx, {
          origin: 'deterministic',
          verification: 'tool-confirmed',
          publicationKey: input.publicationKey,
          title: 'Assertion mismatch: ' + o.ruleId,
          ruleId: o.ruleId,
          subject: e.subject,
          severity: input.severity,
          claim:
            'Observed value differs from the expected value. See the linked assertion for both values.',
          evidence: [
            {
              evidenceId: e.id,
              evidenceHash: e.contentHash,
              relation: 'supports',
            },
          ],
        });
      });
    },

    async publishInference(raw: unknown) {
      const input = c.publishInference.parse(raw);

      return write(async (tx) => {
        const decision = await readChild(
          tx,
          'agentDecisions',
          input.agentDecisionId,
        );

        if (decision.purpose !== 'interpretation')
          throw conflict(
            'An interpretation decision is required.',
          );

        return publish(tx, {
          origin: 'ai-inference',
          verification: 'needs-verification',
          publicationKey: input.publicationKey,
          agentDecisionId: decision.id,
          title: decision.title,
          claim: decision.claim,
          subject: decision.subject,
          severity: input.severity,
          evidence: await grounding(tx, decision.inputEvidenceIds),
        });
      });
    },

    async close(state: z.infer<typeof c.terminalRunState>) {
      const status = c.terminalRunState.parse(state);

      return write(async (tx) => {
        const now = new Date();
        const purgeAfter = new Date(
          now.getTime() + defaultRetentionDays * 86400000,
        );

        const row = await db.collection('assessmentRuns').findOneAndUpdate(
          runIdentity(scope),
          { $set: { status, closedAt: now, purgeAfter } },
          { session: tx.session, returnDocument: 'after' },
        );

        if (!row) throw unavailable();

        await audit(tx, 'run.closed', scope.runId);
        return decode(c.assessmentRun, row);
      });
    },
  };
}

async function existingInput<
  N extends Exclude<Child, 'assessmentAuditEvents'>,
>(
  tx: Tx,
  name: N,
  input: Document,
  identity: Document,
) {
  const row = await tx.db.collection(name).findOne(
    toBson({ ...tx.scope, ...identity }),
    { session: tx.session },
  );

  if (!row) return null;

  const result = decode(c.schemas[name], row) as z.output<
    (typeof c.schemas)[N]
  >;

  const fields = Object.fromEntries(
    Object.keys(input).map((k) => [k, (result as Document)[k]]),
  );

  if (digest(fields) !== digest(input))
    throw conflict(
      'This source or publication key already identifies different content.',
    );

  return result;
}

async function publish(tx: Tx, body: Document) {
  const replay = await existingInput(tx, 'findings', body, {
    publicationKey: body.publicationKey,
  });

  if (replay) return replay;

  return put(
    tx,
    'findings',
    { ...common(tx), ...body },
    'finding.published',
  );
}

export async function openRun(
  db: Db,
  rawScope: c.Scope,
  raw: unknown,
  principal: string,
  existing?: ClientSession,
  reservedRunId?: string,
) {
  const scope = c.scope.parse(rawScope);
  const input = c.runInput.parse(raw);

  return transaction(
    db,
    async (session) => {
      const lock = await db.collection('organizations').updateOne(
        { _id: new ObjectId(scope.orgId) },
        { $inc: { lockVersion: 1 } },
        { session },
      );

      if (!lock.matchedCount) throw unavailable();

      const prior = await db.collection('assessmentRuns').findOne(
        { ...toBson(scope), attempt: input.attempt },
        { session },
      );

      if (prior) {
        const existingRun = decode(c.assessmentRun, prior);

        if (existingRun.planHash !== input.planHash)
          throw conflict(
            'Run attempt already uses a different plan.',
          );

        return existingRun;
      }

      const parent = await db.collection('assessments').findOne(
        toBson({
          orgId: scope.orgId,
          projectId: scope.projectId,
          id: scope.assessmentId,
        }),
        { session },
      );

      if (!parent || parent.status !== 'running')
        throw conflict(
          'The assessment must already be running.',
        );

      const row = c.assessmentRun.parse({
        ...metadata(),
        ...(reservedRunId
          ? { id: c.objectId.parse(reservedRunId) }
          : {}),
        ...scope,
        ...input,
        status: 'running',
        writeVersion: 0,
        hold: false,
        closedAt: null,
        purgeAfter: null,
      });

      await db.collection('assessmentRuns').insertOne(
        toBson(row),
        { session },
      );

      await audit(
        {
          db,
          session,
          actor: { kind: 'service', principal },
          scope: { ...scope, runId: row.id },
        },
        'run.opened',
        row.id,
      );

      return row;
    },
    existing,
  );
}

// Object keys belong to this run. The storage adapter verifies the digest.
export function artifactPrefix(raw: c.RunScope): string {
  const s = c.runScope.parse(raw);

  return (
    [
      'assessment-v1',
      s.orgId,
      s.projectId,
      s.assessmentId,
      s.runId,
    ].join('/') + '/'
  );
}

export function artifactObjectKey(
  raw: c.RunScope,
  a: c.Artifact,
) {
  const s = c.runScope.parse(raw);

  if (
    Object.entries(s).some(
      ([k, v]) => a[k as keyof c.RunScope] !== v,
    )
  )
    throw unavailable();

  return artifactPrefix(s) + a.sha256;
}

export async function setRetentionHold(
  db: Db,
  raw: c.RunScope,
  hold: boolean,
  actor: Actor,
) {
  const scope = c.runScope.parse(raw);

  return transaction(db, async (session) => {
    const result = await db.collection('assessmentRuns').updateOne(
      runIdentity(scope),
      {
        $set: { hold: z.boolean().parse(hold) },
        $inc: { writeVersion: 1 },
      },
      { session },
    );

    if (!result.matchedCount) throw unavailable();

    await audit(
      { db, session, scope, actor },
      hold ? 'run.hold-placed' : 'run.hold-released',
      scope.runId,
    );
  });
}

export async function purgeExpiredRun(
  db: Db,
  raw: c.RunScope,
  principal: string,
) {
  const scope = c.runScope.parse(raw);

  return transaction(db, async (session) => {
    const row = await db.collection('assessmentRuns').findOneAndDelete(
      {
        ...runIdentity(scope),
        hold: false,
        status: { $in: c.terminalRunState.options },
        purgeAfter: { $type: 'date', $lte: new Date() },
      },
      { session },
    );

    if (!row) return false;

    for (const name of purgeCollections)
      await db.collection(name).deleteMany(
        toBson(scope),
        { session },
      );

    // The retained event lets a blob storage consumer retry deletion.
    await audit(
      {
        db,
        session,
        scope,
        actor: { kind: 'service', principal },
      },
      'run.purged',
      scope.runId,
    );

    return true;
  });
}