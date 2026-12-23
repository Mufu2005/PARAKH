import { ObjectId, type Db } from 'mongodb';
import { z } from 'zod';
import { openRun, runWriter } from '../assessment-data/store.js';
import { ArtifactService } from '../mock-assessment/tools.js';
import { jobs, transition, type LocalJob } from './service.js';

const rule = z.object({
  id: z.string().min(1).max(100), impact: z.string().optional(),
  help: z.string().optional(), helpUrl: z.string().optional(),
  wcag: z.array(z.string()).optional(), targets: z.array(z.string()).optional(),
  nodeCount: z.number().int().min(0).optional(),
  title: z.string().optional(), description: z.string().optional(),
  savingsMs: z.number().nullable().optional(),
});
const normalized = z.object({
  kind: z.enum(['axe', 'lighthouse']),
  version: z.string().max(100),
  coverage: z.record(z.string(), z.union([z.number(), z.string()])),
  categories: z.array(z.object({ id: z.string(), title: z.string(), score: z.number().nullable() })).max(10).optional(),
  metrics: z.array(z.object({ id: z.string(), name: z.string(), value: z.number().finite(), unit: z.string() })).max(20).optional(),
  opportunities: z.array(rule).max(30).optional(),
  violations: z.array(rule).max(50).optional(),
  incomplete: z.array(rule).max(50).optional(),
  errors: z.array(z.string().max(300)).max(25),
});

export async function persistAuditResult(db: Db, artifacts: ArtifactService, j: LocalJob, id: string,
  result: { observation: unknown; artifacts?: { kind: string; mediaType: string; base64: string }[] },
  scopeHash: string, signal: AbortSignal) {
  const report = normalized.parse(result.observation);
  if ((j.command === 'audit.axe' && report.kind !== 'axe') ||
      (j.command === 'audit.lighthouse' && report.kind !== 'lighthouse'))
    throw new Error('Audit engine mismatch');
  const raw = result.artifacts;
  if (!raw || raw.length !== 1 || raw[0]?.kind !== 'report' ||
      raw[0].mediaType !== 'application/json' ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(raw[0].base64) || raw[0].base64.length > 3_000_000)
    throw new Error('Raw audit report is missing or invalid');
  const bytes = Buffer.from(raw[0].base64, 'base64');
  const source = JSON.parse(bytes.toString('utf8')) as unknown;
  if (!source || typeof source !== 'object' ||
      (report.kind === 'axe' ? !('testEngine' in source) : !('lighthouseVersion' in source)))
    throw new Error('Raw audit report engine mismatch');
  const runId = new ObjectId().toHexString();
  const scope = { orgId: j.orgId.toHexString(), projectId: j.projectId.toHexString(), assessmentId: id, runId };
  const stored = await artifacts.store(scope, bytes);
  signal.throwIfAborted();
  await db.client.withSession(s => s.withTransaction(async () => {
    const current = await jobs(db).findOne({
      _id: j._id, orgId: j.orgId, projectId: j.projectId, revision: j.revision, state: 'running',
    }, { session: s });
    if (!current) return;
    const run = await openRun(db, scope, { planHash: scopeHash, attempt: j.attempt }, 'local-worker', s, runId);
    const w = runWriter(db, { ...scope, runId: run.id }, 'local-worker', s);
    const violations = report.violations ?? [];
    const outcome = report.errors.length ?
      { status: 'blocked' as const, reason: report.errors[0]! } :
      report.kind === 'lighthouse' ?
        { status: 'not-tested' as const, reason: 'Scores and opportunities are observations, not assertions.' } :
      violations.length ? { status: 'failed' as const, assertion: 'Automated axe rule violations' } :
      { status: 'passed' as const };
    const mod = await w.recordModule({ moduleKey: 'local.' + j.command, moduleVersion: report.version, result: outcome });
    const execution = await w.recordExecution({
      moduleId: mod.id, attempt: j.attempt, tool: j.command, adapter: 'parakh.' + report.kind,
      toolVersion: report.version, adapterVersion: '1', scopeHash,
      outcome: report.errors.length ?
        { state: 'succeeded', result: { status: 'not-tested', reason: 'Audit report contains errors' } } :
        { state: 'succeeded', result: outcome },
    });
    const artifact = await w.registerArtifact({
      ...stored, executionId: execution.id, sourceRecordKey: report.kind + '-raw',
      kind: 'report', mediaType: 'application/json',
      classification: 'confidential', redactionStatus: 'restricted',
    });
    const link = [artifact.id];
    // Even an empty result records what was checked, and what was not.
    await w.acceptEvidence({
        executionId: execution.id, sourceRecordKey: 'coverage', subject: j.url,
        observedAt: new Date().toISOString(),
        observation: {
          kind: 'diagnostic', ruleId: report.kind + '.coverage',
          message: JSON.stringify(report.coverage).slice(0, 1900),
        },
        artifactIds: link, classification: 'confidential',
    });
    for (const [index, error] of report.errors.entries()) await w.acceptEvidence({
      executionId: execution.id, sourceRecordKey: 'audit-error-' + index, subject: j.url,
      observedAt: new Date().toISOString(), observation: { kind: 'diagnostic', ruleId: report.kind + '.error', message: error },
      artifactIds: link, classification: 'confidential',
    });
    if (!report.errors.length) {
      for (const [index, category] of (report.categories ?? []).entries()) {
        if (category.score === null) continue;
        await w.acceptEvidence({
          executionId: execution.id, sourceRecordKey: 'category-' + index, subject: j.url,
          observedAt: new Date().toISOString(),
          observation: { kind: 'measurement', metric: 'lighthouse.score.' + category.id,
            value: category.score, unit: 'percent' },
          artifactIds: link, classification: 'confidential',
        });
      }
      for (const [index, metric] of (report.metrics ?? []).entries()) await w.acceptEvidence({
        executionId: execution.id, sourceRecordKey: 'metric-' + index, subject: j.url,
        observedAt: new Date().toISOString(),
        observation: { kind: 'measurement', metric: 'lighthouse.' + metric.id, value: metric.value, unit: metric.unit },
        artifactIds: link, classification: 'confidential',
      });
      for (const [index, opportunity] of (report.opportunities ?? []).entries()) await w.acceptEvidence({
        executionId: execution.id, sourceRecordKey: 'opportunity-' + index, subject: j.url,
        observedAt: new Date().toISOString(),
        observation: { kind: 'diagnostic', ruleId: 'lighthouse.' + opportunity.id,
          message: [opportunity.title, opportunity.description, opportunity.savingsMs == null ?
            '' : 'Potential savings: ' + opportunity.savingsMs + ' ms'].filter(Boolean).join(' — ').slice(0, 1900) },
        artifactIds: link, classification: 'confidential',
      });
      for (const [index, violation] of violations.entries()) {
        const id = 'axe.' + violation.id;
        const evidence = await w.acceptEvidence({
          executionId: execution.id, sourceRecordKey: 'violation-' + index, subject: j.url,
          observedAt: new Date().toISOString(),
          observation: { kind: 'assertion', ruleId: id, expected: 0, actual: violation.nodeCount ?? 1 },
          artifactIds: link, classification: 'confidential',
        });
        await w.publishAssertion({
          publicationKey: id + '-' + index, evidenceId: evidence.id,
          severity: violation.impact === 'critical' ? 'critical' : violation.impact === 'serious' ?
            'high' : violation.impact === 'moderate' ? 'medium' : 'low',
        });
        await w.acceptEvidence({
          executionId: execution.id, sourceRecordKey: 'violation-help-' + index, subject: j.url,
          observedAt: new Date().toISOString(),
          observation: { kind: 'diagnostic', ruleId: id,
            message: JSON.stringify({ help: violation.help, url: violation.helpUrl,
              wcag: violation.wcag, targets: violation.targets }).slice(0, 1900) },
          artifactIds: link, classification: 'confidential',
        });
      }
      for (const [index, item] of (report.incomplete ?? []).entries()) await w.acceptEvidence({
        executionId: execution.id, sourceRecordKey: 'incomplete-' + index, subject: j.url,
        observedAt: new Date().toISOString(),
        observation: { kind: 'diagnostic', ruleId: 'axe.incomplete.' + item.id,
          message: 'Needs manual review: ' + (item.help ?? item.id).slice(0, 400) },
        artifactIds: link, classification: 'confidential',
      });
    }
    await w.close(report.errors.length ? 'partial' : 'completed');
    await transition(db, current, 'completed', report.errors.length ?
      'Automated audit blocked: ' + report.errors[0] : report.kind + ' automated coverage recorded',
    'worker', s, { runId: run.id });
  }));
}
