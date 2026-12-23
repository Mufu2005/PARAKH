import { ObjectId, type Db } from 'mongodb';
import { z } from 'zod';
import { openRun, runWriter } from '../assessment-data/store.js';
import { ArtifactService } from '../mock-assessment/tools.js';
import { jobs, transition, type LocalJob } from './service.js';

const issue = z.strictObject({ ruleId: z.string().regex(/^seo\.[a-z-]+$/), subject: z.url().max(2048),
  message: z.string().min(1).max(500), severity: z.enum(['low', 'medium', 'high']) });
const score = z.strictObject({ earned: z.int().min(0), possible: z.int().min(0), percent: z.number().min(0).max(100).nullable() });
const normalized = z.strictObject({
  kind: z.literal('seo-crawl'), version: z.literal('1'),
  coverage: z.strictObject({ pages: z.int().min(0).max(100), requests: z.int().min(0).max(100),
    maxPages: z.int().min(1).max(100), maxDepth: z.int().min(0).max(3), maxRequests: z.int().min(1).max(100),
    robots: z.enum(['available', 'missing', 'unavailable', 'out-of-scope']), sitemap: z.string().max(40),
    checkedLinks: z.int().min(0), uncheckedLinks: z.int().min(0), externalLinks: z.int().min(0), robotsBlocked: z.int().min(0), truncated: z.boolean() }),
  scores: z.strictObject({ technical: score, onPage: score, method: z.string().max(300) }),
  issues: z.array(issue).max(80),
});
export async function persistSeoResult(db: Db, artifacts: ArtifactService, j: LocalJob, id: string,
  result: { observation: unknown; artifacts?: { kind: string; mediaType: string; base64: string }[] },
  scopeHash: string, signal: AbortSignal) {
  const report = normalized.parse(result.observation);
  const raw = result.artifacts;
  if (!raw || raw.length !== 1 || raw[0]?.kind !== 'report' || raw[0].mediaType !== 'application/json' ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(raw[0].base64) || raw[0].base64.length > 3_000_000)
    throw new Error('Raw SEO report is missing or invalid');
  const bytes = Buffer.from(raw[0].base64, 'base64');
  if (bytes.length > 2_000_000) throw new Error('SEO report too large');
  const source = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
  if (source.kind !== report.kind || JSON.stringify(source.coverage) !== JSON.stringify(report.coverage) ||
      JSON.stringify(source.scores) !== JSON.stringify(report.scores) || JSON.stringify(source.issues) !== JSON.stringify(report.issues))
    throw new Error('SEO observation does not match its raw report');
  const runId = new ObjectId().toHexString();
  const scope = { orgId: j.orgId.toHexString(), projectId: j.projectId.toHexString(), assessmentId: id, runId };
  const stored = await artifacts.store(scope, bytes);
  signal.throwIfAborted();
  await db.client.withSession(s => s.withTransaction(async () => {
    const current = await jobs(db).findOne({ _id: j._id, orgId: j.orgId, projectId: j.projectId,
      revision: j.revision, state: 'running' }, { session: s });
    if (!current) return;
    const run = await openRun(db, scope, { planHash: scopeHash, attempt: j.attempt }, 'local-worker', s, runId);
    const w = runWriter(db, { ...scope, runId: run.id }, 'local-worker', s);
    const outcome = report.issues.length ? { status: 'failed' as const, assertion: 'Deterministic SEO checks' } :
      { status: 'not-tested' as const, reason: 'No SEO rule violations observed in the bounded crawl.' };
    const module = await w.recordModule({ moduleKey: 'local.seo.crawl', moduleVersion: report.version, result: outcome });
    const execution = await w.recordExecution({ moduleId: module.id, attempt: j.attempt, tool: j.command,
      adapter: 'parakh.seo-crawler', toolVersion: report.version, adapterVersion: '1', scopeHash,
      outcome: { state: 'succeeded', result: outcome } });
    const artifact = await w.registerArtifact({ ...stored, executionId: execution.id, sourceRecordKey: 'seo-raw',
      kind: 'report', mediaType: 'application/json', classification: 'confidential', redactionStatus: 'restricted' });
    const linked = [artifact.id], observedAt = new Date().toISOString();
    await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'coverage', subject: j.url.slice(0, 240), observedAt,
      observation: { kind: 'diagnostic', ruleId: 'seo.coverage', message: JSON.stringify(report.coverage) },
      artifactIds: linked, classification: 'confidential' });
    for (const kind of ['technical', 'onPage'] as const) {
      const item = report.scores[kind];
      if (item.percent !== null) await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'score-' + kind,
        subject: j.url.slice(0, 240), observedAt, observation: { kind: 'measurement', metric: 'seo.score.' + kind,
          value: item.percent, unit: 'percent' }, artifactIds: linked, classification: 'confidential' });
      await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'score-method-' + kind,
        subject: j.url.slice(0, 240), observedAt, observation: { kind: 'diagnostic', ruleId: 'seo.scoring',
          message: kind + ': ' + item.earned + '/' + item.possible + '. ' + report.scores.method },
        artifactIds: linked, classification: 'confidential' });
    }
    for (const [index, item] of report.issues.entries()) {
      const evidence = await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'issue-' + index,
        subject: item.subject.slice(0, 240), observedAt, observation: { kind: 'assertion', ruleId: item.ruleId,
          expected: 0, actual: 1 }, artifactIds: linked, classification: 'confidential' });
      await w.publishAssertion({ publicationKey: item.ruleId + '-' + index, evidenceId: evidence.id, severity: item.severity });
      await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'issue-detail-' + index,
        subject: item.subject.slice(0, 240), observedAt, observation: { kind: 'diagnostic', ruleId: item.ruleId, message: item.message },
        artifactIds: linked, classification: 'confidential' });
    }
    await w.close(report.coverage.truncated ? 'partial' : 'completed');
    await transition(db, current, 'completed', 'Bounded SEO crawl recorded', 'worker', s, { runId: run.id });
  }));
}
