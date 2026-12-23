import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import * as c from '@parakh/contracts/assessment-data';
import { decode, digest, toBson } from '../src/assessment-data/codec.js';
import {
  indexes,
  privileges,
  purgeCollections,
  validator,
} from '../src/assessment-data/migration.js';
import { artifactObjectKey } from '../src/assessment-data/store.js';

const id = () => new ObjectId().toHexString();
const base = {
  id: id(),
  orgId: id(),
  projectId: id(),
  assessmentId: id(),
  runId: id(),
  schemaVersion: 1,
  createdAt: new Date().toISOString(),
};
const hash = 'a'.repeat(64);
const grounding = {
  evidenceId: id(),
  evidenceHash: hash,
  relation: 'supports',
};
const claim = {
  ...base,
  publicationKey: 'x',
  title: 'Observed mismatch',
  claim: 'Expected value differs',
  subject: 'page heading',
  severity: 'medium',
  evidence: [grounding],
  origin: 'deterministic',
  verification: 'tool-confirmed',
  ruleId: 'heading',
};
const validExecution = {
  moduleId: id(),
  attempt: 1,
  adapter: 'fixture',
  tool: 'fixture',
  toolVersion: '1',
  adapterVersion: '1',
  scopeHash: hash,
};

test('all five outcomes have distinct valid representations', () => {
  for (const r of [
    { status: 'not-tested', reason: 'Excluded' },
    { status: 'blocked', reason: 'Permission missing' },
    { status: 'passed' },
    { status: 'failed', assertion: 'Heading present' },
    { status: 'error', code: 'TIMEOUT', reason: 'Time budget exhausted' },
  ])
    assert.deepEqual(c.checkResult.parse(r), r);
  for (const v of [
    { status: 'skipped' },
    { status: 'blocked' },
    { status: 'error' },
    { status: 'passed', reason: 'No access' },
  ])
    assert.equal(c.checkResult.safeParse(v).success, false);
});
test('a completed execution can report failed quality; tool errors cannot pass', () => {
  assert.ok(
    c.executionInput.safeParse({
      ...validExecution,
      outcome: {
        state: 'succeeded',
        result: { status: 'failed', assertion: 'heading' },
      },
    }).success,
  );
  for (const state of ['timed_out', 'failed', 'lost', 'blocked', 'cancelled'])
    assert.equal(
      c.executionInput.safeParse({
        ...validExecution,
        outcome: { state, result: { status: 'passed' } },
      }).success,
      false,
    );
});
test('findings require nonempty distinct typed evidence links and consistent verification', () => {
  assert.ok(c.finding.safeParse(claim).success);
  for (const evidence of [
    [],
    [{}],
    [{ ...grounding, evidenceId: 'bad' }],
    [grounding, grounding],
    [{ ...grounding, evidenceHash: 'text' }],
  ])
    assert.equal(c.finding.safeParse({ ...claim, evidence }).success, false);
  assert.equal(
    c.finding.safeParse({
      ...claim,
      origin: 'ai-inference',
      agentDecisionId: id(),
    }).success,
    false,
  );
  assert.equal(
    c.finding.safeParse({ ...claim, verification: 'needs-verification' })
      .success,
    false,
  );
});
test('input schemas reject tenant, identity, provenance and publication overrides', () => {
  for (const extra of [
    { orgId: id() },
    { id: id() },
    { claim: 'invented' },
    { verification: 'tool-confirmed' },
    { origin: 'deterministic' },
  ])
    assert.equal(
      c.publishInference.safeParse({
        publicationKey: 'x',
        agentDecisionId: id(),
        severity: 'low',
        ...extra,
      }).success,
      false,
    );
  assert.equal(c.agentInput.safeParse({}).success, false);
  assert.equal(c.pageQuery.safeParse({ limit: '101' }).success, false);
  assert.equal(c.pageQuery.safeParse({ orgId: id() }).success, false);
});
test('BSON ObjectIds and dates round-trip without coercing measurement strings', () => {
  const obs = {
    ...base,
    executionId: id(),
    sourceRecordKey: 'x',
    subject: 'Heading',
    observedAt: base.createdAt,
    classification: 'internal',
    observation: {
      kind: 'assertion',
      ruleId: 'heading',
      expected: id(),
      actual: base.createdAt,
    },
    artifactIds: [id()],
    origin: 'deterministic',
    tool: 'fixture',
    toolVersion: '1',
    adapter: 'fixture',
    adapterVersion: '1',
    scopeHash: hash,
    contentHash: hash,
  };
  const bson = toBson(obs);
  assert.ok(
    bson._id instanceof ObjectId &&
      bson.createdAt instanceof Date &&
      bson.artifactIds[0] instanceof ObjectId,
  );
  assert.deepEqual(decode(c.evidence, bson), obs);
  assert.equal(digest({ b: 1, a: 2 }), digest({ a: 2, b: 1 }));
  assert.notEqual(digest({ ...obs, subject: 'Edited' }), digest(obs));
});
test('an artifact descriptor cannot carry bytes, a client object path or a public URL', () => {
  const desc = {
    ...base,
    executionId: id(),
    sourceRecordKey: 'x',
    kind: 'screenshot',
    sha256: hash,
    sizeBytes: 12,
    mediaType: 'image/png',
    classification: 'internal',
    redactionStatus: 'redacted',
  };
  const value = c.artifact.parse(desc);
  const { orgId, projectId, assessmentId, runId } = base;
  const scope = { orgId, projectId, assessmentId, runId };
  assert.match(artifactObjectKey(scope, value), /^assessment-v1\//);
  assert.throws(() => artifactObjectKey({ ...scope, orgId: id() }, value));
  for (const key of ['bytes', 'url', 'storageKey'])
    assert.equal(
      c.artifact.safeParse({ ...desc, [key]: 'untrusted' }).success,
      false,
    );
});
test('specs accept bounded declarative proposals and reject executable strings or self-approval', () => {
  const spec = {
    sourceRecordKey: 'case-1',
    specVersion: 1,
    targetId: id(),
    targetRevision: 1,
    name: 'Title',
    purpose: 'Check heading',
    inputEvidenceIds: [],
    preconditions: [],
    steps: [
      {
        action: 'assert',
        locator: { by: 'test-id', value: 'title' },
        predicate: 'visible',
      },
    ],
    timeBudgetMs: 5000,
    cleanupPlanRef: null,
    source: { kind: 'template', templateVersion: 'v1' },
  };
  assert.ok(c.specInput.safeParse(spec).success);
  for (const invalid of [
    { steps: [{ action: 'script', code: 'arbitrary' }] },
    { status: 'approved' },
    { timeBudgetMs: 999999 },
  ])
    assert.equal(c.specInput.safeParse({ ...spec, ...invalid }).success, false);
});
test('every entity has a strict BSON schema, embedded link index, and no independent TTL', () => {
  for (const name of Object.keys(c.schemas) as (keyof typeof c.schemas)[]) {
    assert.ok(
      JSON.stringify(validator(name)).includes('"additionalProperties":false'),
    );
    assert.ok(indexes(name).length > 0);
    assert.ok(indexes(name).every((i) => i.expireAfterSeconds === undefined));
  }
  assert.ok(
    indexes('findings').some((i) =>
      Object.keys(i.key).includes('evidence.evidenceId'),
    ),
  );
  assert.ok(
    !purgeCollections.some((name) => String(name) === 'assessmentAuditEvents'),
  );
  const evidenceRole = privileges('test', 'writer').find(
    (p) => p.resource.collection === 'evidence',
  )!;
  assert.deepEqual(evidenceRole.actions, ['find', 'listIndexes', 'insert']);
  const reader = privileges('test', 'reader');
  assert.ok(
    reader.every((p) =>
      p.actions.every((a) =>
        ['find', 'listCollections', 'listIndexes'].includes(a),
      ),
    ),
  );
});
