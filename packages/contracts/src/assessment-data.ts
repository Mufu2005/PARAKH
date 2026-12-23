// Wire contracts. Only this module knows the public field shapes. Mongo validators
// and the portable API schema catalogue are derived from these same schemas.
import { z } from 'zod';

const obj = z.strictObject;
export const objectId = z
  .string()
  .regex(/^[0-9a-f]{24}$/)
  .meta({ 'x-bson': 'objectId' });
const instant = z.iso.datetime({ precision: 3 }).meta({ 'x-bson': 'date' });
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/);
const label = z.string().min(1).max(240);
const note = z.string().min(1).max(2000);
const count = z.int().min(0).max(2147483647);
const positive = count.min(1);
const ids = (min: number) =>
  z
    .array(objectId)
    .min(min)
    .max(32)
    .refine((xs) => new Set(xs).size === xs.length, 'Duplicate IDs')
    .meta({ uniqueItems: true });

export const resultStatus = z.enum([
  'not-tested',
  'blocked',
  'passed',
  'failed',
  'error',
]);
export const checkResult = z.discriminatedUnion('status', [
  obj({ status: z.literal('not-tested'), reason: note }),
  obj({ status: z.literal('blocked'), reason: note }),
  obj({ status: z.literal('passed') }),
  obj({ status: z.literal('failed'), assertion: label }),
  obj({ status: z.literal('error'), code: key, reason: note }),
]);
export type CheckResult = z.infer<typeof checkResult>;
export const assessmentState = z.enum([
  'draft',
  'discovering',
  'awaiting_approval',
  'queued',
  'running',
  'blocked',
  'finalizing',
  'completed',
  'partial',
  'failed',
  'cancelling',
  'cancelled',
]);
export const mode = z.enum(['black-box', 'white-box', 'full']);
const path = z.string().min(1).max(1000).regex(/^\//);
const pathList = z.array(path).max(20);
const target = obj({
  id: objectId,
  orgId: objectId,
  projectId: objectId,
  version: positive,
  name: z.string().min(2).max(100),
  kind: z.enum([
    'public',
    'staging',
    'localhost',
    'docker',
    'private',
    'repository-only',
  ]),
  environment: z.enum(['development', 'test', 'staging', 'production']),
  accessTypes: z
    .array(
      z.enum([
        'runtime',
        'repository',
        'authenticated-browser',
        'api',
        'database',
      ]),
    )
    .min(1)
    .max(5),
  scope: z
    .array(
      obj({
        scheme: z.enum(['http', 'https']),
        host: z.string().min(1).max(253),
        port: z.int().min(1).max(65535),
        pathPrefixes: pathList.min(1),
        excludedPaths: pathList,
      }),
    )
    .max(20),
  repositories: z
    .array(
      obj({
        url: z.string().min(1).max(1000),
        revision: z.string().regex(/^[a-fA-F0-9]{40}(?:[a-fA-F0-9]{24})?$/),
        paths: pathList.min(1),
      }),
    )
    .max(10),
  credentialRefs: z
    .array(z.string().regex(/^secret:\/\/[A-Za-z0-9/_-]{1,180}$/))
    .max(10),
  approval: obj({
    actorId: objectId,
    evidenceRef: z.string().regex(/^evidence:\/\/[A-Za-z0-9/_-]{1,180}$/),
    approvedAt: instant,
    expiresAt: instant,
    targetVersion: positive,
  }).nullable(),
  createdAt: instant,
  updatedAt: instant,
});
export const createAssessmentRequest = obj({
  name: z.string().trim().min(2).max(100),
  targetId: z.string().regex(/^[a-fA-F0-9]{24}$/),
  mode,
});
export const assessmentResponse = obj({
  id: objectId,
  orgId: objectId,
  projectId: objectId,
  targetId: objectId,
  name: z.string().min(2).max(100),
  mode,
  status: assessmentState,
  version: positive,
  createdAt: instant,
  updatedAt: instant,
  targetSnapshot: target,
});
export const assessment = assessmentResponse.extend({ createdBy: objectId });
export const scope = obj({
  orgId: objectId,
  projectId: objectId,
  assessmentId: objectId,
});
export const runScope = scope.extend({ runId: objectId });
const record = scope.extend({
  id: objectId,
  schemaVersion: z.literal(1),
  createdAt: instant,
});
const child = record.extend({ runId: objectId });
const moduleKey = z.string().regex(/^[a-z][a-z0-9.-]{0,79}$/);

export const runInput = obj({ attempt: positive, planHash: sha });
export const terminalRunState = z.enum([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);
const runCore = record.extend({
  ...runInput.shape,
  hold: z.boolean(),
  writeVersion: count,
});
export const assessmentRun = z.union([
  runCore.extend({
    status: z.literal('running'),
    closedAt: z.null(),
    purgeAfter: z.null(),
  }),
  runCore.extend({
    status: terminalRunState,
    closedAt: instant,
    purgeAfter: instant,
  }),
]);
export const moduleInput = obj({
  moduleKey,
  moduleVersion: key,
  result: checkResult,
});
export const assessmentModule = child.extend(moduleInput.shape);

// A tool can finish successfully and demonstrate a failing product assertion.
// Infrastructure failures and missing permissions cannot produce a passed result.
const attemptResult = z.discriminatedUnion('state', [
  obj({
    state: z.literal('succeeded'),
    result: z.union([
      obj({ status: z.literal('passed') }),
      obj({ status: z.literal('failed'), assertion: label }),
      obj({ status: z.literal('not-tested'), reason: note }),
    ]),
  }),
  obj({
    state: z.literal('blocked'),
    result: obj({ status: z.literal('blocked'), reason: note }),
  }),
  obj({
    state: z.literal('cancelled'),
    result: obj({ status: z.literal('not-tested'), reason: note }),
  }),
  obj({
    state: z.enum(['failed', 'timed_out', 'lost']),
    result: obj({ status: z.literal('error'), code: key, reason: note }),
  }),
]);
export const executionInput = obj({
  moduleId: objectId,
  attempt: positive,
  adapter: key,
  adapterVersion: key,
  tool: key,
  toolVersion: key,
  scopeHash: sha,
  outcome: attemptResult,
});
export const toolExecution = child.extend(executionInput.shape);

const scalar = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
]);
export const observation = z.discriminatedUnion('kind', [
  obj({
    kind: z.literal('assertion'),
    ruleId: key,
    expected: scalar,
    actual: scalar,
  }),
  obj({
    kind: z.literal('measurement'),
    metric: key,
    value: z.number().finite(),
    unit: key,
  }),
  obj({
    kind: z.literal('http'),
    method: z.enum([
      'GET',
      'HEAD',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ]),
    statusCode: z.int().min(100).max(599),
  }),
  obj({ kind: z.literal('diagnostic'), ruleId: key, message: note }),
  obj({
    kind: z.literal('verified-record'),
    provider: key,
    recordKey: key,
    verifiedAt: instant,
    value: scalar,
  }),
]);
export const evidenceInput = obj({
  executionId: objectId,
  sourceRecordKey: key,
  subject: label,
  observedAt: instant,
  observation,
  artifactIds: ids(0),
  classification: z.enum(['internal', 'confidential']),
});
export const evidence = child.extend({
  ...evidenceInput.shape,
  origin: z.literal('deterministic'),
  tool: key,
  toolVersion: key,
  adapter: key,
  adapterVersion: key,
  scopeHash: sha,
  contentHash: sha,
});
export const findingEvidence = obj({
  evidenceId: objectId,
  evidenceHash: sha,
  relation: z.literal('supports'),
});
const links = z
  .array(findingEvidence)
  .min(1)
  .max(32)
  .refine(
    (xs) => new Set(xs.map((x) => x.evidenceId)).size === xs.length,
    'Duplicate evidence links',
  );
const severity = z.enum(['info', 'low', 'medium', 'high', 'critical']);
const findingCore = child.extend({
  publicationKey: key,
  title: label,
  claim: note,
  subject: label,
  severity,
  evidence: links,
});
export const finding = z.discriminatedUnion('origin', [
  findingCore.extend({
    origin: z.literal('deterministic'),
    verification: z.literal('tool-confirmed'),
    ruleId: key,
  }),
  findingCore.extend({
    origin: z.literal('ai-inference'),
    verification: z.literal('needs-verification'),
    agentDecisionId: objectId,
  }),
]);
export const publishAssertion = obj({
  publicationKey: key,
  evidenceId: objectId,
  severity,
});
export const publishInference = obj({
  publicationKey: key,
  agentDecisionId: objectId,
  severity,
});
export const artifactInput = obj({
  executionId: objectId,
  sourceRecordKey: key,
  kind: z.enum(['screenshot', 'trace', 'report', 'log', 'fixture']),
  sha256: sha,
  sizeBytes: z
    .int()
    .min(0)
    .max(2 ** 30),
  mediaType: z.string().regex(/^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}$/),
  classification: z.enum(['internal', 'confidential']),
  redactionStatus: z.enum(['redacted', 'restricted']),
});
export const artifact = child.extend(artifactInput.shape);

export const agentInput = obj({
  sourceRecordKey: key,
  model: key,
  modelVersion: key,
  promptVersion: key,
  purpose: z.enum(['interpretation', 'test-proposal']),
  inputEvidenceIds: ids(1),
  title: label,
  claim: note,
  subject: label,
  limitations: note,
});
export const agentDecision = child.extend({
  ...agentInput.shape,
  origin: z.literal('ai-inference'),
  verification: z.literal('needs-verification'),
});
export const policyInput = obj({
  sourceRecordKey: key,
  policyId: key,
  policyVersion: key,
  subjectHash: sha,
  decision: z.enum(['allow', 'deny', 'review']),
  reason: note,
  inputEvidenceIds: ids(0),
});
export const policyDecision = child.extend({
  ...policyInput.shape,
  origin: z.literal('deterministic-policy'),
});

const locator = obj({ by: z.enum(['test-id', 'role-name']), value: label });
const step = z.discriminatedUnion('action', [
  obj({ action: z.literal('navigate'), routeRef: key }),
  obj({ action: z.literal('click'), locator }),
  obj({ action: z.literal('fill'), locator, fixtureRef: key }),
  obj({ action: z.literal('select'), locator, fixtureRef: key }),
  obj({
    action: z.literal('waitFor'),
    locator,
    timeoutMs: z.int().min(1).max(30000),
  }),
  obj({
    action: z.literal('assert'),
    locator,
    predicate: z.enum(['visible', 'hidden']),
  }),
  obj({ action: z.literal('capture'), label }),
]);
export const specInput = obj({
  sourceRecordKey: key,
  specVersion: positive,
  targetId: objectId,
  targetRevision: positive,
  name: label,
  purpose: note,
  inputEvidenceIds: ids(0),
  preconditions: z.array(label).max(16),
  steps: z.array(step).min(1).max(40),
  timeBudgetMs: z.int().min(1).max(120000),
  cleanupPlanRef: key.nullable(),
  source: z.discriminatedUnion('kind', [
    obj({ kind: z.literal('human'), userId: objectId }),
    obj({ kind: z.literal('template'), templateVersion: key }),
    obj({ kind: z.literal('ai'), agentDecisionId: objectId }),
  ]),
});
export const testCaseSpec = child.extend({
  ...specInput.shape,
  status: z.literal('proposed'),
  specHash: sha,
});
const actions = z.enum([
  'run.opened',
  'run.closed',
  'run.hold-placed',
  'run.hold-released',
  'run.purged',
  'module.recorded',
  'execution.recorded',
  'artifact.registered',
  'evidence.accepted',
  'finding.published',
  'agent.recorded',
  'policy.recorded',
  'spec.proposed',
]);
export const auditEvent = child.extend({
  action: actions,
  resourceId: objectId,
  actor: obj({ kind: z.enum(['service', 'user']), principal: key }),
});

export const schemas = {
  assessments: assessment,
  assessmentRuns: assessmentRun,
  assessmentModules: assessmentModule,
  toolExecutions: toolExecution,
  evidence,
  findings: finding,
  artifacts: artifact,
  testCaseSpecs: testCaseSpec,
  assessmentAuditEvents: auditEvent,
  agentDecisions: agentDecision,
  policyDecisions: policyDecision,
} as const;
export const recordKinds = [
  'assessmentModules',
  'toolExecutions',
  'evidence',
  'findings',
  'artifacts',
  'testCaseSpecs',
  'assessmentAuditEvents',
  'agentDecisions',
  'policyDecisions',
] as const;
export const recordKind = z.enum(recordKinds);
export const pageQuery = obj({
  after: objectId.optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]|[1-9][0-9]|100)$/)
    .optional(),
});
export const pageOf = <T extends z.ZodType>(item: T) =>
  obj({ items: z.array(item).max(100), nextCursor: objectId.nullable() });
export const itemOf = <T extends z.ZodType>(schema: T) => obj({ item: schema });
export const inputs = {
  openRun: runInput,
  recordModule: moduleInput,
  recordExecution: executionInput,
  registerArtifact: artifactInput,
  acceptEvidence: evidenceInput,
  recordAgent: agentInput,
  recordPolicy: policyInput,
  proposeSpec: specInput,
  publishAssertion,
  publishInference,
};
export type Assessment = z.infer<typeof assessment>;
export type AssessmentRun = z.infer<typeof assessmentRun>;
export type AssessmentModule = z.infer<typeof assessmentModule>;
export type ToolExecution = z.infer<typeof toolExecution>;
export type Evidence = Readonly<z.infer<typeof evidence>>;
export type Finding = z.infer<typeof finding>;
export type FindingEvidence = z.infer<typeof findingEvidence>;
export type Artifact = z.infer<typeof artifact>;
export type TestCaseSpec = z.infer<typeof testCaseSpec>;
export type AuditEvent = z.infer<typeof auditEvent>;
export type AgentDecision = z.infer<typeof agentDecision>;
export type PolicyDecision = z.infer<typeof policyDecision>;
export type Scope = z.infer<typeof scope>;
export type RunScope = z.infer<typeof runScope>;
export type RecordKind = (typeof recordKinds)[number];
