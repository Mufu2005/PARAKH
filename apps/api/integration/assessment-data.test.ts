import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import * as c from '@parakh/contracts/assessment-data';
import {
  installAssessmentData,
  privileges,
  requireAssessmentData,
} from '../src/assessment-data/migration.js';
import { toBson } from '../src/assessment-data/codec.js';
import {
  runWriter,
  openRun,
  purgeExpiredRun,
  setRetentionHold,
} from '../src/assessment-data/store.js';
import { createDatabase } from '../src/database.js';
import { createOrganizationRouter } from '../src/organizations.js';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/sessions.js';

const id = () => new ObjectId().toHexString();
const hash = 'a'.repeat(64);
const actor = { kind: 'service', principal: 'test-retention' } as const;
const now = new Date().toISOString();
async function seedAssessment(db: Db, status = 'running') {
  const s = { orgId: id(), projectId: id(), assessmentId: id() },
    targetId = id(),
    createdBy = id();
  const target = {
    id: targetId,
    orgId: s.orgId,
    projectId: s.projectId,
    name: 'Fixture target',
    kind: 'staging',
    environment: 'staging',
    accessTypes: ['runtime'],
    scope: [
      {
        scheme: 'https',
        host: 'example.test',
        port: 443,
        pathPrefixes: ['/'],
        excludedPaths: [],
      },
    ],
    repositories: [],
    credentialRefs: [],
    version: 2,
    approval: {
      actorId: createdBy,
      evidenceRef: 'evidence://fixture/scope',
      approvedAt: now,
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      targetVersion: 2,
    },
    createdAt: now,
    updatedAt: now,
  };
  await db
    .collection('organizations')
    .insertOne(
      toBson({
        id: s.orgId,
        name: 'Fixture org',
        createdAt: now,
        lockVersion: 0,
      }),
    );
  await db
    .collection('assessments')
    .insertOne(
      toBson({
        id: s.assessmentId,
        orgId: s.orgId,
        projectId: s.projectId,
        targetId,
        targetSnapshot: target,
        createdAt: now,
        updatedAt: now,
        version: 1,
        status,
        mode: 'black-box',
        name: 'Assessment fixture',
        createdBy,
      }),
    );
  return s;
}
test(
  'assessment records on a disposable authenticated replica set',
  { timeout: 180000 },
  async (t) => {
    const rs = await MongoMemoryReplSet.create({
      binary: { version: process.env.PARAKH_TEST_MONGO_VERSION ?? '8.0.16' },
      replSet: {
        count: 1,
        args: ['--nounixsocket'],
        auth: {
          enable: true,
          customRootName: 'testroot',
          customRootPwd: 'ephemeral-test-password',
        },
      },
    });
    const uri = rs.getUri();
    const client = new MongoClient(uri, {
      auth: { username: 'testroot', password: 'ephemeral-test-password' },
      authSource: 'admin',
    });
    const db = client.db('parakh_assessment_test');
    const roleClients: MongoClient[] = [];
    async function identity(role: 'reader' | 'writer' | 'retention') {
      await db.command({
        createRole: role,
        privileges: privileges(db.databaseName, role),
        roles: [],
      });
      await db.command({
        createUser: role,
        pwd: 'local-test-only-password',
        roles: [role],
      });
      const conn = new MongoClient(uri, {
        auth: { username: role, password: 'local-test-only-password' },
        authSource: db.databaseName,
      });
      roleClients.push(conn);
      return conn.db(db.databaseName);
    }
    try {
      const scope = await seedAssessment(db);
      const legacy = await seedAssessment(db, 'draft');
      await t.test(
        'migration preserves existing draft BSON and refuses invalid legacy rows before doing DDL',
        async () => {
          const original = await db
            .collection('assessments')
            .findOne({ _id: new ObjectId(legacy.assessmentId) });
          const bad = await db
            .collection('assessments')
            .insertOne({ name: 'invalid' });
          await assert.rejects(installAssessmentData(db), /Existing record/);
          assert.equal(
            await db.listCollections({ name: 'evidence' }).hasNext(),
            false,
          );
          await db.collection('assessments').deleteOne({ _id: bad.insertedId });
          await installAssessmentData(db);
          await installAssessmentData(db);
          assert.deepEqual(
            await db
              .collection('assessments')
              .findOne({ _id: new ObjectId(legacy.assessmentId) }),
            original,
          );
          await assert.rejects(
            db
              .collection('assessments')
              .updateOne(
                { _id: original!._id },
                { $set: { orgId: new ObjectId() } },
              ),
            { code: 121 },
          );
        },
      );
      const dbWriter = await identity('writer'),
        retainer = await identity('retention'),
        reader = await identity('reader');
      await requireAssessmentData(reader);
      const run = await openRun(
        dbWriter,
        scope,
        { attempt: 1, planHash: hash },
        'orchestrator',
      );
      const s = { ...scope, runId: run.id },
        w = runWriter(dbWriter, s, 'normalizer');
      const module = await w.recordModule({
        moduleKey: 'accessibility',
        moduleVersion: '1',
        result: { status: 'failed', assertion: 'heading' },
      });
      const exec = await w.recordExecution({
        moduleId: module.id,
        attempt: 1,
        adapter: 'fixture',
        adapterVersion: '1',
        tool: 'fixture',
        toolVersion: '1',
        scopeHash: hash,
        outcome: {
          state: 'succeeded',
          result: { status: 'failed', assertion: 'heading' },
        },
      });
      const artifact = await w.registerArtifact({
        executionId: exec.id,
        sourceRecordKey: 'screen-1',
        kind: 'screenshot',
        sha256: hash,
        sizeBytes: 11,
        mediaType: 'image/png',
        classification: 'internal',
        redactionStatus: 'redacted',
      });
      const raw = {
        executionId: exec.id,
        sourceRecordKey: 'heading-1',
        subject: 'Page heading',
        observedAt: now,
        observation: {
          kind: 'assertion',
          ruleId: 'heading',
          expected: true,
          actual: false,
        },
        artifactIds: [artifact.id],
        classification: 'internal',
      };
      const evidence = await w.acceptEvidence(raw);
      const pub = {
        publicationKey: 'finding-1',
        evidenceId: evidence.id,
        severity: 'medium',
      };
      const f = await w.publishAssertion(pub);
      const model = {
        sourceRecordKey: 'analysis-1',
        model: 'fixture',
        modelVersion: '1',
        promptVersion: '1',
        purpose: 'interpretation',
        inputEvidenceIds: [evidence.id],
        title: 'Possible cause',
        claim: 'The heading may be conditionally hidden.',
        subject: 'Page heading',
        limitations: 'Needs manual verification.',
      };
      const agent = await w.recordAgent(model);
      const ai = await w.publishInference({
        publicationKey: 'finding-ai',
        agentDecisionId: agent.id,
        severity: 'low',
      });
      await t.test(
        'drafts cannot open runs; matching retries reuse immutable identities',
        async () => {
          await assert.rejects(
            openRun(
              dbWriter,
              legacy,
              { attempt: 1, planHash: hash },
              'orchestrator',
            ),
            /running/,
          );
          assert.equal(
            (
              await openRun(
                dbWriter,
                scope,
                { attempt: 1, planHash: hash },
                'orchestrator',
              )
            ).id,
            run.id,
          );
          assert.equal((await w.acceptEvidence(raw)).id, evidence.id);
          await assert.rejects(
            w.acceptEvidence({ ...raw, subject: 'Changed' }),
            /different content/,
          );
          assert.deepEqual(f.evidence, [
            {
              evidenceId: evidence.id,
              evidenceHash: evidence.contentHash,
              relation: 'supports',
            },
          ]);
          const values = await Promise.all(
            Array.from({ length: 4 }, () =>
              w.publishAssertion({ ...pub, publicationKey: 'concurrent' }),
            ),
          );
          assert.equal(new Set(values.map((x) => x.id)).size, 1);
          assert.equal(
            await db
              .collection('assessmentAuditEvents')
              .countDocuments({ resourceId: new ObjectId(values[0]!.id) }),
            1,
          );
        },
      );
      await t.test(
        'AI decisions, policy decisions and proposed specs stay distinct from observations',
        async () => {
          assert.equal(ai.verification, 'needs-verification');
          assert.equal(ai.origin, 'ai-inference');
          assert.equal(f.verification, 'tool-confirmed');
          await assert.rejects(
            w.publishAssertion({ ...pub, evidenceId: agent.id }),
            /unavailable/i,
          );
          await assert.rejects(
            w.recordAgent({ ...model, inputEvidenceIds: [] }),
          );
          const policy = await w.recordPolicy({
            sourceRecordKey: 'policy-1',
            policyId: 'read-policy',
            policyVersion: '1',
            subjectHash: hash,
            decision: 'review',
            reason: 'Human review required',
            inputEvidenceIds: [evidence.id],
          });
          assert.equal(policy.origin, 'deterministic-policy');
          const dec = await w.recordAgent({
            ...model,
            sourceRecordKey: 'spec-agent',
            purpose: 'test-proposal',
          });
          const target = await db
            .collection('assessments')
            .findOne({ _id: new ObjectId(scope.assessmentId) });
          const spec = {
            sourceRecordKey: 'spec-1',
            specVersion: 1,
            targetId: target!.targetId.toHexString(),
            targetRevision: 2,
            name: 'Heading visibility',
            purpose: 'Check heading',
            inputEvidenceIds: [evidence.id],
            preconditions: [],
            steps: [
              {
                action: 'assert',
                locator: { by: 'test-id', value: 'heading' },
                predicate: 'visible',
              },
            ],
            timeBudgetMs: 5000,
            cleanupPlanRef: null,
            source: { kind: 'ai', agentDecisionId: dec.id },
          };
          assert.equal((await w.proposeSpec(spec)).status, 'proposed');
          await assert.rejects(w.proposeSpec({ ...spec, targetRevision: 3 }));
        },
      );
      await t.test(
        'missing, cross-run and cross-tenant evidence or artifact IDs roll back without a finding',
        async () => {
          await assert.rejects(
            w.publishAssertion({
              ...pub,
              evidenceId: id(),
              publicationKey: 'missing',
            }),
            /unavailable/i,
          );
          for (const parent of [scope, await seedAssessment(db)]) {
            const other = await openRun(
              dbWriter,
              parent,
              { attempt: 2, planHash: hash },
              'orchestrator',
            );
            const otherWriter = runWriter(
              dbWriter,
              { ...parent, runId: other.id },
              'fixture',
            );
            await assert.rejects(
              otherWriter.publishAssertion(pub),
              /unavailable/i,
            );
            await assert.rejects(
              otherWriter.recordAgent(model),
              /unavailable/i,
            );
            await assert.rejects(
              otherWriter.publishInference({
                publicationKey: 'f',
                agentDecisionId: agent.id,
                severity: 'low',
              }),
            );
            await assert.rejects(
              otherWriter.acceptEvidence(raw),
              /unavailable/i,
            );
            assert.equal(
              await db
                .collection('findings')
                .countDocuments({ runId: new ObjectId(other.id) }),
              0,
            );
          }
          const e2 = await w.recordExecution({
            ...c.executionInput.parse({
              moduleId: module.id,
              attempt: 2,
              adapter: 'fixture',
              adapterVersion: '1',
              tool: 'fixture',
              toolVersion: '1',
              scopeHash: hash,
              outcome: { state: 'succeeded', result: { status: 'passed' } },
            }),
          });
          await assert.rejects(
            w.acceptEvidence({
              ...raw,
              executionId: e2.id,
              observation: {
                kind: 'measurement',
                metric: 'latency',
                value: 1,
                unit: 'ms',
              },
            }),
            /unavailable/i,
          );
          await assert.rejects(
            w.acceptEvidence({ ...raw, executionId: e2.id, artifactIds: [] }),
            /contradicts/,
          );
        },
      );
      await t.test(
        'Mongo rejects malformed direct writes; ordinary credentials cannot mutate or remove evidence',
        async () => {
          await assert.rejects(
            db
              .collection('findings')
              .insertOne(toBson({ ...f, id: id(), evidence: [] })),
            { code: 121 },
          );
          await assert.rejects(
            db
              .collection('findings')
              .insertOne(
                toBson({
                  ...f,
                  id: id(),
                  evidence: [...f.evidence, ...f.evidence],
                }),
              ),
            { code: 121 },
          );
          await assert.rejects(
            db
              .collection('findings')
              .insertOne(
                toBson({ ...ai, id: id(), verification: 'tool-confirmed' }),
              ),
            { code: 121 },
          );
          const filter = { _id: new ObjectId(evidence.id) };
          for (const target of [dbWriter, reader]) {
            await assert.rejects(
              target
                .collection('evidence')
                .updateOne(filter, { $set: { subject: 'edited' } }),
              { code: 13 },
            );
            await assert.rejects(
              target.collection('evidence').deleteOne(filter),
              { code: 13 },
            );
          }
          await assert.rejects(
            reader.collection('findings').insertOne(toBson({ ...f, id: id() })),
            { code: 13 },
          );
          // Simulate a misconfigured administrative import, then restore the fixture.
          await db
            .collection('evidence')
            .updateOne(filter, { $set: { subject: 'tampered' } });
          await assert.rejects(
            w.publishAssertion({
              ...pub,
              publicationKey: 'rejected-integrity',
            }),
            /integrity/,
          );
          assert.equal(
            await db
              .collection('findings')
              .countDocuments({ publicationKey: 'rejected-integrity' }),
            0,
          );
          await db
            .collection('evidence')
            .updateOne(filter, { $set: { subject: evidence.subject } });
        },
      );
      await t.test(
        'real HTTP session limits result reads to membership and exact project/assessment/run; pagination works',
        async () => {
          const authUri = new URL(uri);
          authUri.username = 'testroot';
          authUri.password = 'ephemeral-test-password';
          authUri.searchParams.set('authSource', 'admin');
          const apiDb = createDatabase(authUri.toString(), db.databaseName);
          const config = {
            webOrigin: 'http://127.0.0.1:5173',
            secureCookies: false,
          };
          const server = createApp(
            undefined,
            undefined,
            createOrganizationRouter(apiDb, config),
          ).listen(0, '127.0.0.1');
          await once(server, 'listening');
          try {
            const address = server.address();
            assert.ok(address && typeof address === 'object');
            const root =
              'http://127.0.0.1:' + address.port + '/v1/organizations/';
            const path =
              scope.orgId +
              '/projects/' +
              scope.projectId +
              '/assessments/' +
              scope.assessmentId +
              '/data/runs';
            const user = new ObjectId();
            await apiDb.users.insertOne({
              _id: user,
              name: 'Reader',
              email: 'reader@example.test',
              passwordHash: 'unused',
              createdAt: new Date(),
            });
            const token = (await createSessionService(apiDb).create(user))
              .token;
            const url = root + path + '/' + run.id + '/findings';
            assert.equal((await fetch(url)).status, 401);
            const get = (url: string) =>
              fetch(url, { headers: { Cookie: 'parakh_session=' + token } });
            assert.equal((await get(url)).status, 404);
            await apiDb.memberships.insertOne({
              _id: new ObjectId(),
              orgId: new ObjectId(scope.orgId),
              userId: user,
              role: 'viewer',
              createdAt: new Date(),
              permissionVersion: 0,
            });
            const response = await get(url + '?limit=1');
            assert.equal(response.status, 200);
            const page = c.pageOf(c.finding).parse(await response.json());
            assert.ok(page.nextCursor);
            const page2 = await (
              await get(url + '?limit=1&after=' + page.nextCursor)
            ).json();
            assert.notEqual(page.items[0]!.id, page2.items[0].id);
            assert.equal((await get(url + '/' + ai.id)).status, 200);
            const malformed = {
              ...f,
              id: id(),
              publicationKey: 'malformed-import',
              evidence: [{ ...f.evidence[0]!, evidenceId: id() }],
            };
            await db.collection('findings').insertOne(toBson(malformed));
            assert.equal((await get(url + '/' + malformed.id)).status, 409);
            await db
              .collection('findings')
              .deleteOne({ _id: new ObjectId(malformed.id) });
            assert.equal(
              (await get(url.replace(scope.projectId, id()))).status,
              404,
            );
            assert.equal(
              (await get(url.replace(scope.assessmentId, id()))).status,
              404,
            );
            assert.equal((await get(url.replace(run.id, id()))).status, 404);
            assert.equal((await get(url + '?orgId=' + id())).status, 400);
            assert.equal((await get(url + '?limit=10000')).status, 400);
          } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await apiDb.close();
          }
        },
      );
      await t.test(
        'retention preserves active, young and held runs; an eligible purge atomically removes the graph and retains audit',
        async () => {
          assert.equal(await purgeExpiredRun(retainer, s, 'janitor'), false);
          const closed = await w.close('completed');
          assert.ok(
            closed.purgeAfter &&
              closed.closedAt &&
              Date.parse(closed.purgeAfter) - Date.parse(closed.closedAt) ===
                90 * 86400000,
          );
          await assert.rejects(
            w.publishAssertion({ ...pub, publicationKey: 'late' }),
          );
          assert.equal(await purgeExpiredRun(retainer, s, 'janitor'), false);
          await setRetentionHold(retainer, s, true, actor);
          await db
            .collection('assessmentRuns')
            .updateOne(
              { _id: new ObjectId(run.id) },
              {
                $set: {
                  createdAt: new Date(0),
                  closedAt: new Date(0),
                  purgeAfter: new Date(90 * 86400000),
                },
              },
            );
          assert.equal(await purgeExpiredRun(retainer, s, 'janitor'), false);
          await setRetentionHold(retainer, s, false, actor);
          const results = await Promise.all([
            purgeExpiredRun(retainer, s, 'janitor'),
            purgeExpiredRun(retainer, s, 'janitor'),
          ]);
          assert.deepEqual(results.sort(), [false, true]);
          for (const name of c.recordKinds.filter(
            (k) => k !== 'assessmentAuditEvents',
          ))
            assert.equal(
              await db.collection(name).countDocuments(toBson(s)),
              0,
            );
          assert.equal(
            await db
              .collection('assessmentAuditEvents')
              .countDocuments({ ...toBson(s), action: 'run.purged' }),
            1,
          );
          assert.ok(
            await db
              .collection('assessments')
              .findOne({ _id: new ObjectId(scope.assessmentId) }),
          );
        },
      );
    } finally {
      for (const conn of roleClients) await conn.close();
      await client.close();
      await rs.stop();
    }
  },
);
