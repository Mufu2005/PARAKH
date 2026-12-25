import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { Router, type Request } from 'express';
import { ObjectId, type Db } from 'mongodb';
import { z } from 'zod';
import type { Database } from '../database.js';
import type { AuthConfig } from '../auth-config.js';
import { readSessionCookie, requireTrustedRequest } from '../auth-http.js';
import { createSessionService } from '../sessions.js';
import { AppError } from '../errors.js';
import { allows } from '../platform-schema.js';
import { testDefinition } from '@parakh/contracts/playwright-test';
import { jobs, transition, terminal, type LocalJob } from './service.js';

const hex = (s: string) => createHash('sha256').update(s).digest('hex');
const oid = (s: unknown) => {
  if (typeof s !== 'string' || !/^[a-f\d]{24}$/i.test(s))
    throw new AppError(400, 'INVALID_ID', 'Invalid identifier.');
  return new ObjectId(s);
};
const invalid = () => new AppError(404, 'NOT_FOUND', 'Resource unavailable.');
async function localRequest(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new AppError(
      409,
      'RUNNER_UNAVAILABLE',
      'Open the PARAKH Runner app on this computer and try again.',
    );
  }
}
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AppError(400, 'INVALID_INPUT', 'Invalid local runner request.');
  return result.data;
}
const key = () => {
  const raw = process.env.PARAKH_RUNNER_ENCRYPTION_KEY;
  if (!raw || !/^[a-f0-9]{64}$/i.test(raw))
    throw new AppError(
      503,
      'RUNNER_KEY_REQUIRED',
      'Configure a 32-byte runner encryption key.',
    );
  return Buffer.from(raw, 'hex');
};
export function seal(token: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [
    iv.toString('hex'),
    cipher.getAuthTag().toString('hex'),
    data.toString('hex'),
  ].join('.');
}
export function unseal(value: string) {
  const [iv, tag, bytes] = value.split('.');
  if (!iv || !tag || !bytes) throw new Error('Invalid runner token envelope');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key(),
    Buffer.from(iv, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(bytes, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}
export interface RunnerRegistration {
  _id: ObjectId;
  orgId: ObjectId;
  runnerId: string;
  endpoint: string;
  encryptedToken: string;
  createdAt: Date;
}
const registrations = (db: Db) =>
  db.collection<RunnerRegistration>('localRunnerRegistrations');
const tickets = (db: Db) =>
  db.collection<{
    _id: string;
    orgId: ObjectId;
    actorId: ObjectId;
    codeHash: string;
    expiresAt: Date;
  }>('localRunnerTickets');
const audit = async (
  db: Database,
  orgId: ObjectId,
  actorId: ObjectId,
  action: string,
  resourceId: ObjectId,
) =>
  db.platformEvents.insertOne({
    _id: new ObjectId(),
    orgId,
    actorId,
    action,
    resourceId,
    createdAt: new Date(),
  });
const pairBody = z.strictObject({
  ticket: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.string().regex(/^[a-f0-9]{48}$/),
});
const autoJobBody = z.strictObject({
  auto: z.literal(true),
  command: z.literal('seo.crawl'),
});
const jobBody = z
  .strictObject({
    runnerId: z.string().uuid(),
    targetId: z.string().min(1).max(100),
    command: z.enum([
      'http.head',
      'api.get',
      'ui.static',
      'crawl.static',
      'performance.response',
      'accessibility.static',
      'seo.static',
      'security.headers',
      'ui.discover',
      'ui.test',
      'audit.lighthouse',
      'audit.axe',
      'seo.crawl',
    ]),
    url: z.url().max(2048),
    timeoutMs: z.int().min(100).max(120000).optional(),
    credentialRef: z
      .string()
      .regex(/^secret:\/\/[a-zA-Z0-9/_-]{1,180}$/)
      .optional(),
    definition: testDefinition.optional(),
    writeAuthorization: z.literal(true).optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.command === 'ui.test') !== Boolean(v.definition))
      ctx.addIssue({
        code: 'custom',
        message: 'Definition required for ui.test only',
      });
    if (
      (v.definition?.actions.length || v.definition?.writeRequests.length) &&
      !v.writeAuthorization
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Explicit write authorization required',
      });
    if (
      v.command.startsWith('ui.') &&
      ['ui.test', 'ui.discover'].includes(v.command) &&
      v.credentialRef
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Browser credentials are unsupported',
      });
    if (
      (v.command.startsWith('audit.') || v.command === 'seo.crawl') &&
      (v.credentialRef || v.definition || v.writeAuthorization)
    )
      ctx.addIssue({
        code: 'custom',
        message:
          'Audits accept only an approved URL without credentials or write actions',
      });
    if (
      !v.command.startsWith('audit.') &&
      v.command !== 'seo.crawl' &&
      (v.timeoutMs ?? 10000) > 12000
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Non-audit timeout exceeds 12 seconds',
      });
  });
export function createLocalAssessmentRouter(
  database: Database,
  config: AuthConfig,
) {
  const router = Router(),
    sessions = createSessionService(database),
    trusted = requireTrustedRequest(config);
  const db = database.client.db(database.assessments.dbName);
  async function access(req: Request, role: 'manage' | 'assess' | 'read') {
    const actor = await sessions.authenticate(readSessionCookie(req, config));
    if (!actor)
      throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    const orgId = oid(req.params.orgId);
    const membership = await database.memberships.findOne({
      orgId,
      userId: actor._id,
    });
    if (
      !membership ||
      !allows(membership.role, role) ||
      !(await database.organizations.findOne({ _id: orgId }))
    )
      throw invalid();
    return { orgId, actorId: actor._id };
  }
  // A short-lived, one-use ticket is issued only to a current organization owner/admin.
  router.post('/:orgId/runner-pairing/tickets', trusted, async (req, res) => {
    const { orgId, actorId } = await access(req, 'manage');
    const body = parsed(
      z.strictObject({ code: z.string().regex(/^[a-f0-9]{48}$/) }),
      req.body,
    );
    const ticket = randomBytes(32).toString('hex');
    await tickets(db).insertOne({
      _id: hex(ticket),
      orgId,
      actorId,
      codeHash: hex(body.code),
      expiresAt: new Date(Date.now() + 5 * 60_000),
    });
    await audit(database, orgId, actorId, 'runner.ticket-issued', orgId);
    res.status(201).json({ ticket, expiresInSeconds: 300 });
  });
  router.post('/runner-pairing/consume', async (req, res) => {
    const parsed = pairBody.safeParse(req.body);
    if (!parsed.success)
      throw new AppError(400, 'INVALID_TICKET', 'Invalid pairing request.');
    const row = await tickets(db).findOneAndDelete({
      _id: hex(parsed.data.ticket),
      codeHash: hex(parsed.data.code),
      expiresAt: { $gt: new Date() },
    });
    if (!row) throw new AppError(403, 'PAIRING_DENIED', 'Pairing denied.');
    const owner = await database.memberships.findOne({
      orgId: row.orgId,
      userId: row.actorId,
      role: { $in: ['owner', 'admin'] },
    });
    if (!owner) throw new AppError(403, 'PAIRING_DENIED', 'Pairing denied.');
    await audit(
      database,
      row.orgId,
      row.actorId,
      'runner.ticket-consumed',
      row.orgId,
    );
    res.json({ organizationId: row.orgId.toHexString() });
  });
  // The API handles the one-time code and bearer token; neither reaches the browser.
  // This same-machine connector is explicitly unavailable for hosted APIs.
  router.post(
    '/:orgId/local-runners/auto-connect',
    trusted,
    async (req, res) => {
      const { orgId, actorId } = await access(req, 'manage');
      if (config.secureCookies)
        throw new AppError(
          409,
          'LOCAL_ONLY',
          'Use an installed outbound runner for hosted PARAKH.',
        );
      const { port } = parsed(
        z.strictObject({
          port: z.number().int().min(1).max(65535).default(3107),
        }),
        req.body,
      );
      const endpoint = 'http://127.0.0.1:' + port;
      const setupResponse = await localRequest(endpoint + '/setup', {});
      if (!setupResponse.ok)
        throw new AppError(
          409,
          'RUNNER_UNAVAILABLE',
          'Local runner unavailable.',
        );
      const setup = (await setupResponse.json()) as {
        paired: boolean;
        code: string | null;
      };
      if (setup.paired || !setup.code || !/^[a-f0-9]{48}$/.test(setup.code))
        throw new AppError(
          409,
          'RUNNER_ALREADY_PAIRED',
          'Runner is already paired. Use its current registration or reset it in the runner app.',
        );
      const ticket = randomBytes(32).toString('hex');
      await tickets(db).insertOne({
        _id: hex(ticket),
        orgId,
        actorId,
        codeHash: hex(setup.code),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const pairResponse = await localRequest(endpoint + '/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId: orgId.toHexString(),
          ticket,
          code: setup.code,
        }),
      });
      if (!pairResponse.ok)
        throw new AppError(
          409,
          'PAIRING_DENIED',
          'Local runner pairing failed.',
        );
      const identity = (await pairResponse.json()) as {
        organizationId: string;
        runnerId: string;
        token: string;
      };
      if (
        identity.organizationId !== orgId.toHexString() ||
        !z.string().uuid().safeParse(identity.runnerId).success ||
        !/^[a-f0-9]{64}$/.test(identity.token)
      )
        throw new AppError(409, 'RUNNER_MISMATCH', 'Runner identity invalid.');
      const profileResponse = await localRequest(endpoint + '/profile', {
        headers: { Authorization: 'Bearer ' + identity.token },
      });
      if (!profileResponse.ok)
        throw new AppError(
          409,
          'RUNNER_UNAVAILABLE',
          'Paired runner unavailable.',
        );
      const profile = (await profileResponse.json()) as {
        runnerId: string;
        organizationId: string;
      };
      if (
        profile.runnerId !== identity.runnerId ||
        profile.organizationId !== identity.organizationId
      )
        throw new AppError(409, 'RUNNER_MISMATCH', 'Runner identity mismatch.');
      await registrations(db).insertOne({
        _id: new ObjectId(),
        orgId,
        runnerId: identity.runnerId,
        endpoint,
        encryptedToken: seal(identity.token),
        createdAt: new Date(),
      });
      await audit(database, orgId, actorId, 'runner.auto-connected', orgId);
      res.status(201).json({ runnerId: identity.runnerId });
    },
  );
  router.get('/:orgId/local-runners', async (req, res) => {
    const { orgId } = await access(req, 'read');
    const items = await registrations(db)
      .find({ orgId }, { projection: { runnerId: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();
    res.json({
      items: items.map((item) => ({
        runnerId: item.runnerId,
        createdAt: item.createdAt,
      })),
    });
  });
  router.post('/:orgId/local-runners', trusted, async (req, res) => {
    const { orgId, actorId } = await access(req, 'manage');
    const input = parsed(
      z.strictObject({
        runnerId: z.string().uuid(),
        token: z.string().regex(/^[a-f0-9]{64}$/),
        port: z.int().min(1).max(65535).default(3107),
      }),
      req.body,
    );
    const endpoint = 'http://127.0.0.1:' + input.port;
    let response: Response;
    try {
      response = await fetch(endpoint + '/profile', {
        headers: { Authorization: 'Bearer ' + input.token },
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      throw new AppError(
        409,
        'RUNNER_UNAVAILABLE',
        'Runner identity unavailable.',
      );
    }
    if (!response.ok)
      throw new AppError(
        409,
        'RUNNER_UNAVAILABLE',
        'Runner identity unavailable.',
      );
    const profile = (await response.json()) as {
      runnerId: string;
      organizationId: string;
    };
    if (
      profile.organizationId !== orgId.toHexString() ||
      profile.runnerId !== input.runnerId
    )
      throw new AppError(
        403,
        'RUNNER_MISMATCH',
        'Runner belongs to another organization.',
      );
    const record = {
      _id: new ObjectId(),
      orgId,
      runnerId: input.runnerId,
      endpoint,
      encryptedToken: seal(input.token),
      createdAt: new Date(),
    };
    await registrations(db).updateOne(
      { orgId, runnerId: input.runnerId },
      {
        $set: {
          endpoint,
          encryptedToken: record.encryptedToken,
          createdAt: record.createdAt,
        },
        $setOnInsert: { _id: record._id, orgId, runnerId: input.runnerId },
      },
      { upsert: true },
    );
    await audit(database, orgId, actorId, 'runner.registered', record._id);
    res.status(201).json({ runnerId: input.runnerId });
  });
  router.delete(
    '/:orgId/local-runners/:runnerId',
    trusted,
    async (req, res) => {
      const { orgId, actorId } = await access(req, 'manage');
      const runnerId = parsed(z.string().uuid(), req.params.runnerId);
      const deleted = await registrations(db).deleteOne({ orgId, runnerId });
      if (!deleted.deletedCount) throw invalid();
      await audit(database, orgId, actorId, 'runner.revoked', orgId);
      res.status(204).end();
    },
  );
  const base =
    '/:orgId/projects/:projectId/assessments/:assessmentId/local-job';
  async function read(req: Request) {
    const { orgId } = await access(req, 'read');
    const j = await jobs(db).findOne({
      _id: oid(req.params.assessmentId),
      orgId,
      projectId: oid(req.params.projectId),
    });
    if (!j) throw invalid();
    return {
      state: j.state,
      revision: j.revision,
      attempt: j.attempt,
      events: j.events,
      runId: j.runId ?? null,
    };
  }
  router.post(base, trusted, async (req, res) => {
    const { orgId, actorId } = await access(req, 'assess');
    const parent = {
      _id: oid(req.params.assessmentId),
      orgId,
      projectId: oid(req.params.projectId),
    };
    const auto = autoJobBody.safeParse(req.body);
    let input: z.infer<typeof jobBody>;
    if (auto.success) {
      if (config.secureCookies)
        throw new AppError(
          409,
          'LOCAL_ONLY',
          'Use an installed outbound runner for hosted PARAKH.',
        );
      const a = await database.assessments.findOne({
        ...parent,
        status: 'draft',
      });
      const t =
        a &&
        (await database.targets.findOne({
          _id: a.targetId,
          orgId,
          projectId: parent.projectId,
        }));
      const now = new Date();
      if (
        !a ||
        !t ||
        !['localhost', 'docker', 'private'].includes(t.kind) ||
        t.version !== a.targetSnapshot.version ||
        !t.approval ||
        t.approval.expiresAt <= now ||
        t.approval.targetVersion !== t.version ||
        !(await database.memberships.findOne({
          orgId,
          userId: t.approval.actorId,
          role: { $in: ['owner', 'admin'] },
        }))
      )
        throw new AppError(
          409,
          'APPROVAL_REQUIRED',
          'Current approved local target required.',
        );
      const runner = await registrations(db)
        .find({ orgId })
        .sort({ createdAt: -1 })
        .limit(1)
        .next();
      if (!runner)
        throw new AppError(
          409,
          'RUNNER_REQUIRED',
          'Connect a local runner first.',
        );
      const scope = t.scope[0];
      if (!scope)
        throw new AppError(
          409,
          'SCOPE_REQUIRED',
          'Target needs a runtime endpoint.',
        );
      const token = unseal(runner.encryptedToken);
      const runnerTarget = {
        id: t._id.toHexString(),
        environment: t.environment,
        network: t.kind,
        scheme: scope.scheme,
        host: scope.host,
        includeSubdomains: false,
        ports: [scope.port],
        pathPrefixes: scope.pathPrefixes,
        excludedPaths: scope.excludedPaths,
        allowedCommands: ['seo.crawl'],
        allowWriteTests: false,
        credentialRefs: [],
        credentialPermissions: [],
        maxPages: t.environment === 'production' ? 5 : 20,
        maxDepth: t.environment === 'production' ? 1 : 2,
        maxRequests: t.environment === 'production' ? 10 : 40,
        timeoutMs: 3000,
      };
      const synced = await localRequest(runner.endpoint + '/targets/sync', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(runnerTarget),
      });
      if (!synced.ok)
        throw new AppError(
          409,
          'RUNNER_SCOPE_DENIED',
          'Runner rejected approved target scope.',
        );
      input = {
        runnerId: runner.runnerId,
        targetId: runnerTarget.id,
        command: 'seo.crawl',
        url:
          scope.scheme +
          '://' +
          (scope.host.includes(':') ? '[' + scope.host + ']' : scope.host) +
          ':' +
          scope.port +
          scope.pathPrefixes[0],
      };
    } else input = parsed(jobBody, req.body);
    const runner = await registrations(db).findOne({
      orgId,
      runnerId: input.runnerId,
    });
    if (!runner) throw invalid();
    const now = new Date();
    await db.client.withSession(async (session) =>
      session.withTransaction(async () => {
        const a = await database.assessments.findOne(
          { ...parent, status: 'draft' },
          { session },
        );
        if (
          !a ||
          !['localhost', 'docker', 'private'].includes(a.targetSnapshot.kind) ||
          a.mode === 'white-box'
        )
          throw new AppError(
            409,
            'LOCAL_DRAFT_REQUIRED',
            'Select a local runtime draft.',
          );
        const target = await database.targets.findOne(
          { _id: a.targetId, orgId, projectId: parent.projectId },
          { session },
        );
        const approval = target?.approval;
        if (
          !target ||
          target.version !== a.targetSnapshot.version ||
          !approval ||
          approval.expiresAt <= now ||
          approval.targetVersion !== target.version
        )
          throw new AppError(
            409,
            'APPROVAL_REQUIRED',
            'Current target approval required.',
          );
        const approver = await database.memberships.findOne(
          {
            orgId,
            userId: approval.actorId,
            role: { $in: ['owner', 'admin'] },
          },
          { session },
        );
        if (!approver)
          throw new AppError(
            409,
            'APPROVAL_REQUIRED',
            'Approver no longer has authority.',
          );
        if (
          input.credentialRef &&
          !target.credentialRefs.includes(input.credentialRef)
        )
          throw new AppError(
            403,
            'CREDENTIAL_DENIED',
            'Credential reference denied.',
          );
        if (
          (input.definition?.actions.length ||
            input.definition?.writeRequests.length) &&
          target.environment === 'production'
        )
          throw new AppError(
            403,
            'WRITE_DENIED',
            'Production browser writes are denied.',
          );
        const j: LocalJob = {
          ...parent,
          userId: actorId,
          runnerId: runner.runnerId,
          targetId: input.targetId,
          command: input.command,
          url: input.url,
          ...(input.definition ? { definition: input.definition } : {}),
          ...(input.writeAuthorization
            ? { writeAuthorization: true as const }
            : {}),
          ...(input.credentialRef
            ? { credentialRef: input.credentialRef }
            : {}),
          targetVersion: target.version,
          timeoutMs:
            input.timeoutMs ??
            (input.command.startsWith('audit.') || input.command === 'seo.crawl'
              ? 90000
              : 10000),
          state: 'queued',
          revision: 1,
          attempt: 0,
          availableAt: now,
          leaseUntil: now,
          events: [
            {
              state: 'queued',
              reason: 'Local assessment requested',
              at: now,
              actor: actorId.toHexString(),
            },
          ],
        };
        const quota = await db
          .collection<{ _id: string; used: number }>('localUserDailyUsage')
          .findOneAndUpdate(
            {
              _id: orgId + '/' + actorId + '/' + now.toISOString().slice(0, 10),
            },
            { $inc: { used: 1 } },
            { upsert: true, returnDocument: 'after', session },
          );
        if (!quota || quota.used > 10)
          throw new AppError(
            429,
            'DAILY_QUOTA',
            'Daily local job limit reached.',
          );
        await database.assessments.updateOne(
          { ...parent, status: 'draft' },
          { $set: { status: 'queued', updatedAt: now }, $inc: { version: 1 } },
          { session },
        );
        await jobs(db).insertOne(j, { session });
        await database.platformEvents.insertOne(
          {
            _id: new ObjectId(),
            orgId,
            actorId,
            action:
              input.definition?.actions.length ||
              input.definition?.writeRequests.length
                ? 'local-job.write-authorized'
                : 'local-job.queued',
            resourceId: parent._id,
            createdAt: now,
          },
          { session },
        );
      }),
    );
    res.status(202).json({ state: 'queued', revision: 1 });
  });
  router.get(base, async (req, res) => {
    res.json(await read(req));
  });
  router.post(base + '/cancel', trusted, async (req, res) => {
    const { orgId, actorId } = await access(req, 'assess');
    const j = await jobs(db).findOne({
      _id: oid(req.params.assessmentId),
      orgId,
      projectId: oid(req.params.projectId),
    });
    if (!j) throw invalid();
    if (!terminal(j.state))
      await db.client.withSession(async (s) =>
        s.withTransaction(async () => {
          const current = await jobs(db).findOne(
            { _id: j._id, orgId, projectId: j.projectId },
            { session: s },
          );
          if (current && !terminal(current.state))
            await transition(
              db,
              current,
              'cancelled',
              'Cancellation requested',
              actorId.toHexString(),
              s,
            );
        }),
      );
    res.status(204).end();
  });
  router.get(base + '/events', async (req, res) => {
    let snapshot = await read(req);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    let revision = Number(req.get('Last-Event-ID') ?? 0);
    try {
      while (!res.destroyed) {
        if (snapshot.revision !== revision || terminal(snapshot.state)) {
          revision = snapshot.revision;
          res.write(
            'id: ' + revision + '\ndata: ' + JSON.stringify(snapshot) + '\n\n',
          );
        } else res.write(': heartbeat\n\n');
        if (terminal(snapshot.state)) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (!res.destroyed) snapshot = await read(req);
      }
    } finally {
      res.end();
    }
  });
  return router;
}
