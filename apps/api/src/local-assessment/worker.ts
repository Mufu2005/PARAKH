import { createHash } from 'node:crypto';
import { ObjectId, type Db } from 'mongodb';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { Assessment, Target } from '../platform-models.js';
import { openRun, runWriter } from '../assessment-data/store.js';
import { ArtifactService } from '../mock-assessment/tools.js';
import { jobs, transition, type LocalJob } from './service.js';
import { unseal, type RunnerRegistration } from './routes.js';
import { persistAuditResult } from './audit-results.js';
import { persistSeoResult } from './seo-results.js';

const planHash = createHash('sha256').update('parakh.local-runner.v1').digest('hex');
const queueName = 'parakh-local-v1';
export class LocalAssessmentQueue {
  private queue: Queue;
  constructor(private db: Db, connection: ConnectionOptions) { this.queue = new Queue(queueName, { connection }); }
  async dispatch() {
    const now = new Date();
    for await (const j of jobs(this.db).find({ $or: [
      { state: 'queued', availableAt: { $lte: now } },
      { state: 'running', leaseUntil: { $lte: now } },
    ] }).limit(100)) {
      await this.queue.add('local', { id: j._id.toHexString(), revision: j.revision },
        { jobId: j._id.toHexString() + '-' + j.revision, removeOnComplete: true, removeOnFail: true });
    }
  }
  close() { return this.queue.close(); }
}
interface RunnerTarget {
  id: string; environment: string; network: string; scheme: string; host: string;
  includeSubdomains: boolean; ports: number[]; pathPrefixes: string[]; excludedPaths: string[];
  credentialRefs: string[]; allowWriteTests: boolean; capabilities: Record<string, string[]>;
}
const equal = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
export function checkedTarget(snapshot: Target, profile: RunnerTarget, job: LocalJob) {
  if (profile.id !== job.targetId || profile.includeSubdomains || profile.environment !== snapshot.environment ||
      profile.network !== snapshot.kind || !Object.values(profile.capabilities).flat().includes(job.command))
    throw new Error('Runner capability or environment mismatch');
  if (!snapshot.scope.some(s => s.scheme === profile.scheme && s.host === profile.host &&
      profile.ports.length === 1 && s.port === profile.ports[0] &&
      equal(s.pathPrefixes, profile.pathPrefixes) && equal(s.excludedPaths, profile.excludedPaths)))
    throw new Error('Runner scope differs from approved snapshot');
  if ((job.definition?.actions.length || job.definition?.writeRequests.length) && (!job.writeAuthorization || !profile.allowWriteTests || profile.environment === 'production'))
    throw new Error('Browser write authorization or runner permission missing');
  if (job.credentialRef && (!snapshot.credentialRefs.includes(job.credentialRef) || !profile.credentialRefs.includes(job.credentialRef)))
    throw new Error('Credential reference outside approved scope');
  const u = new URL(job.url);
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const rawPath = job.url.slice(job.url.indexOf(u.host) + u.host.length).split(/[?#]/)[0] || '/';
  const includes = (p: string) => p === '/' || u.pathname === p || u.pathname.startsWith(p.replace(/\/$/, '') + '/');
  if (u.username || u.password || u.search || u.hash || /[%\\\s]/.test(rawPath) ||
      rawPath.split('/').some(p => p === '.' || p === '..') || u.protocol !== profile.scheme + ':' ||
      u.hostname.toLowerCase().replace(/^\[|\]$/g, '') !== profile.host || !profile.ports.includes(port) ||
      !profile.pathPrefixes.some(includes) || profile.excludedPaths.some(includes))
    throw new Error('Job URL outside approved scope');
}
export class LocalAssessmentWorker {
  constructor(private db: Db, private artifacts: ArtifactService) {}

  private async persistBrowserResult(j: LocalJob, id: string, result: {
    observation: Record<string, unknown>; artifacts?: { kind: 'screenshot' | 'trace' | 'log'; mediaType: string; base64: string }[];
  }, scopeHash: string, signal: AbortSignal) {
    const obs = result.observation as {
      status?: string; reason?: string; assertions?: { ruleId: string; expected: string | number | boolean; actual: string | number | boolean; passed: boolean }[];
      networkProblems?: unknown[]; consoleErrors?: string[];
    };
    if (!['passed', 'failed', 'blocked'].includes(obs.status ?? '')) throw new Error('Invalid browser result status');
    if ((obs.assertions?.length ?? 0) > 12 || (result.artifacts?.length ?? 0) > 3) throw new Error('Browser output limit exceeded');
    const runId = new ObjectId().toHexString();
    const scope = { orgId: j.orgId.toHexString(), projectId: j.projectId.toHexString(), assessmentId: id, runId };
    const report = await this.artifacts.store(scope, JSON.stringify(obs));
    const blobs = [] as { kind: 'screenshot' | 'trace' | 'log' | 'report'; mediaType: string; sha256: string; sizeBytes: number }[];
    blobs.push({ ...report, kind: 'report', mediaType: 'application/json' });
    for (const a of result.artifacts ?? []) {
      if (!['screenshot','trace','log'].includes(a.kind) || !/^[A-Za-z0-9+/]+={0,2}$/.test(a.base64) || a.base64.length > 3_000_000)
        throw new Error('Invalid browser artifact');
      const media = { screenshot: 'image/png', trace: 'application/zip', log: 'application/json' }[a.kind];
      if (a.mediaType !== media) throw new Error('Artifact media mismatch');
      blobs.push({ ...await this.artifacts.store(scope, Buffer.from(a.base64, 'base64')), kind: a.kind, mediaType: media });
    }
    signal.throwIfAborted();
    await this.db.client.withSession(s => s.withTransaction(async () => {
      const current = await jobs(this.db).findOne({ _id: j._id, orgId: j.orgId, projectId: j.projectId, revision: j.revision, state: 'running' }, { session: s });
      if (!current) return;
      const run = await openRun(this.db, scope, { planHash: scopeHash, attempt: j.attempt }, 'local-worker', s, runId);
      const w = runWriter(this.db, { ...scope, runId: run.id }, 'local-worker', s);
      const blocked = obs.status === 'blocked';
      const failed = obs.status === 'failed';
      const check = blocked ? { status: 'blocked' as const, reason: (obs.reason ?? 'Browser navigation blocked').slice(0, 500) } :
        failed ? { status: 'failed' as const, assertion: 'Validated browser assertion mismatch' } : { status: 'passed' as const };
      const mod = await w.recordModule({ moduleKey: 'local.' + j.command, moduleVersion: '1', result: check });
      const execution = await w.recordExecution({ moduleId: mod.id, attempt: j.attempt, tool: j.command, adapter: 'parakh.playwright',
        toolVersion: '1', adapterVersion: '1', scopeHash, outcome: blocked ? { state: 'blocked', result: check } : { state: 'succeeded', result: check } });
      const artifactIds: string[] = [];
      for (const [n, blob] of blobs.entries()) {
        const art = await w.registerArtifact({ ...blob, executionId: execution.id, sourceRecordKey: 'browser-' + n,
          classification: 'confidential', redactionStatus: 'restricted' });
        artifactIds.push(art.id);
      }
      if (!blocked) {
        for (const [n, assertion] of (obs.assertions ?? []).entries()) {
          const e = await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'assertion-' + n, subject: j.url,
            observedAt: new Date().toISOString(), observation: { kind: 'assertion', ruleId: assertion.ruleId,
              expected: assertion.expected, actual: assertion.actual }, artifactIds, classification: 'confidential' });
          if (!assertion.passed) await w.publishAssertion({ publicationKey: assertion.ruleId, evidenceId: e.id, severity: 'medium' });
        }
        const diagnostics = [...(obs.networkProblems ?? []).map(x => JSON.stringify(x)), ...(obs.consoleErrors ?? [])].slice(0, 20);
        for (const [n, message] of diagnostics.entries()) await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'diagnostic-' + n,
          subject: j.url, observedAt: new Date().toISOString(), observation: { kind: 'diagnostic', ruleId: 'browser.problem', message: message.slice(0, 500) },
          artifactIds, classification: 'confidential' });
        if (!obs.assertions?.length && !diagnostics.length) await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'browser-discovery',
          subject: j.url, observedAt: new Date().toISOString(), observation: { kind: 'diagnostic', ruleId: 'browser.discovery', message: 'See linked discovery report.' },
          artifactIds, classification: 'confidential' });
      }
      await w.close('completed');
      await transition(this.db, current, 'completed', blocked ? 'Browser test blocked' : failed ? 'Browser assertion failed' : 'Browser test passed', 'worker', s, { runId: run.id });
    }));
  }
  listen(connection: ConnectionOptions) {
    return new Worker(queueName, job => this.process(job.data.id, job.data.revision), { connection, concurrency: 2 });
  }
  async process(id: string, revision: number) {
    const filter = { _id: new ObjectId(id), revision };
    const j = await this.db.client.withSession(s => s.withTransaction(async () => {
      const old = await jobs(this.db).findOne(filter, { session: s });
      if (!old || (old.state === 'queued' && old.availableAt > new Date()) ||
          (old.state === 'running' && old.leaseUntil > new Date()) || !['queued', 'running'].includes(old.state)) return null;
      if (old.attempt >= 3) { await transition(this.db, old, 'failed', 'Attempt limit reached', 'worker', s); return null; }
      await transition(this.db, old, 'running', 'Local worker claimed job', 'worker', s,
        { attempt: old.attempt + 1, leaseUntil: new Date(Date.now() + old.timeoutMs + 10000) });
      return jobs(this.db).findOne({ _id: old._id, orgId: old.orgId, projectId: old.projectId }, { session: s });
    }));
    if (!j) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), j.timeoutMs);
    const watch = setInterval(() => void jobs(this.db).findOne({ _id: j._id, orgId: j.orgId, state: 'running', revision: j.revision })
      .then(row => { if (!row) controller.abort(); }).catch(() => controller.abort()), 300);
    try {
      const a = await this.db.collection<Assessment>('assessments').findOne({ _id: j._id, orgId: j.orgId, projectId: j.projectId, status: 'running' });
      const target = a && await this.db.collection<Target>('targets').findOne({ _id: a.targetId, orgId: j.orgId, projectId: j.projectId });
      if (!a || !target || target.version !== j.targetVersion || a.targetSnapshot.version !== j.targetVersion ||
          !target.approval || target.approval.expiresAt <= new Date() || target.approval.targetVersion !== target.version ||
          !await this.db.collection('memberships').findOne({ orgId: j.orgId, userId: target.approval.actorId, role: { $in: ['owner', 'admin'] } }))
        throw new Error('Scope approval expired or changed');
      const runner = await this.db.collection<RunnerRegistration>('localRunnerRegistrations').findOne({ orgId: j.orgId, runnerId: j.runnerId });
      if (!runner) throw new Error('Runner registration unavailable');
      const endpoint = new URL(runner.endpoint);
      if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/' ||
          endpoint.search || endpoint.hash || endpoint.username || endpoint.password)
        throw new Error('Runner control endpoint must be local');
      const token = unseal(runner.encryptedToken);
      const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
      const profileResponse = await fetch(runner.endpoint + '/profile', { headers, signal: controller.signal });
      if (!profileResponse.ok) throw new Error('Runner unavailable');
      const profile = await profileResponse.json() as { organizationId: string; runnerId: string; targets: RunnerTarget[] };
      if (profile.organizationId !== j.orgId.toHexString() || profile.runnerId !== j.runnerId) throw new Error('Runner identity mismatch');
      const scoped = profile.targets.find(t => t.id === j.targetId);
      if (!scoped) throw new Error('Runner target missing');
      checkedTarget(a.targetSnapshot, scoped, j);
      const response = await fetch(runner.endpoint + '/execute', { method: 'POST', headers,
        body: JSON.stringify({ targetId: j.targetId, command: j.command, url: j.url, ...(j.credentialRef ? { credentialRef: j.credentialRef } : {}),
          ...(j.definition ? { definition: j.definition } : {}), ...(j.writeAuthorization ? { writeAuthorization: true } : {}) }), signal: controller.signal });
      if (!response.ok) throw new Error('Runner rejected command: ' + response.status);
      const result = await response.json() as { status?: number; observation: Record<string, unknown>; command: string; url: string;
        artifacts?: { kind: 'screenshot' | 'trace' | 'log'; mediaType: string; base64: string }[] };
      if (result.command !== j.command || result.url !== new URL(j.url).href) throw new Error('Runner result mismatch');
      controller.signal.throwIfAborted();
      if (j.command === 'ui.test' || j.command === 'ui.discover') {
        await this.persistBrowserResult(j, id, result, planHash, controller.signal);
        return;
      }
      if (j.command === 'audit.lighthouse' || j.command === 'audit.axe') {
        await persistAuditResult(this.db, this.artifacts, j, id, result, planHash, controller.signal);
        return;
      }
      if (j.command === 'seo.crawl') {
        await persistSeoResult(this.db, this.artifacts, j, id, result, planHash, controller.signal);
        return;
      }
      const failure = j.command === 'accessibility.static' &&
        typeof result.observation.imagesMissingAlt === 'number' && result.observation.imagesMissingAlt > 0;
      const outcome = failure ? { status: 'failed' as const, assertion: 'All images have alt attributes' } :
        j.command === 'accessibility.static' && result.observation.imagesMissingAlt === 0 ?
          { status: 'passed' as const } :
          { status: 'not-tested' as const, reason: 'Observation recorded without an assertion.' };
      const scope = { orgId: j.orgId.toHexString(), projectId: j.projectId.toHexString(), assessmentId: id };
      const runId = new ObjectId().toHexString();
      const bytes = await this.artifacts.store({ ...scope, runId }, JSON.stringify(result));
      await this.db.client.withSession(s => s.withTransaction(async () => {
        const current = await jobs(this.db).findOne({ _id: j._id, orgId: j.orgId, projectId: j.projectId, revision: j.revision, state: 'running' }, { session: s });
        if (!current) return;
        const run = await openRun(this.db, scope, { planHash, attempt: j.attempt }, 'local-worker', s, runId);
        const w = runWriter(this.db, { ...scope, runId: run.id }, 'local-worker', s);
        const mod = await w.recordModule({ moduleKey: 'local.' + j.command, moduleVersion: '1', result: outcome });
        const execution = await w.recordExecution({ moduleId: mod.id, attempt: j.attempt, tool: j.command, adapter: 'parakh.local-runner', toolVersion: '1', adapterVersion: '1', scopeHash: planHash,
          outcome: { state: 'succeeded', result: outcome } });
        const art = await w.registerArtifact({ ...bytes, executionId: execution.id, sourceRecordKey: 'runner-output', kind: 'report', mediaType: 'application/json', classification: 'confidential', redactionStatus: 'restricted' });
        const observation = failure ? { kind: 'assertion' as const, ruleId: 'accessibility.images-alt', expected: 0, actual: result.observation.imagesMissingAlt as number } :
          result.status && Number.isInteger(result.status) && result.status >= 100 && result.status <= 599 ?
          { kind: 'http' as const, method: j.command === 'http.head' ? 'HEAD' as const : 'GET' as const, statusCode: result.status } :
          { kind: 'diagnostic' as const, ruleId: 'local.runner-output', message: 'Inspect the linked immutable runner artifact.' };
        const evidence = await w.acceptEvidence({ executionId: execution.id, sourceRecordKey: 'runner-observation', subject: j.url,
          observedAt: new Date().toISOString(), observation, artifactIds: [art.id], classification: 'confidential' });
        if (failure) await w.publishAssertion({ publicationKey: 'accessibility.images-alt', evidenceId: evidence.id, severity: 'medium' });
        await w.close('completed');
        await transition(this.db, current, 'completed', 'Local observation recorded', 'worker', s, { runId: run.id });
      }));
    } catch (error) {
      await this.db.client.withSession(s => s.withTransaction(async () => {
        const current = await jobs(this.db).findOne({ _id: j._id, orgId: j.orgId, projectId: j.projectId, revision: j.revision, state: 'running' }, { session: s });
        if (current) await transition(this.db, current, j.attempt < 3 && !controller.signal.aborted ? 'queued' : 'failed',
          controller.signal.aborted ? 'Cancelled or timed out' : 'Local worker could not complete the request', 'worker', s,
          { availableAt: new Date(Date.now() + 500 * 2 ** j.attempt) });
      }));
    } finally { clearTimeout(timer); clearInterval(watch); }
  }
}
