// Requires local Redis. MongoDB, browser session and artifact files are disposable.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { ObjectId } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { chromium } from '@playwright/test';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { createAuthRouter } from '../src/auth.js';
import { createOrganizationRouter } from '../src/organizations.js';
import { createSessionService } from '../src/sessions.js';
import {
  seedPlans,
  createSubscription,
  transaction,
} from '../src/billing-service.js';
import { installAssessmentData } from '../src/assessment-data/migration.js';
import { artifactObjectKey } from '../src/assessment-data/store.js';
import { ArtifactService } from '../src/mock-assessment/tools.js';
import {
  AssessmentQueue,
  AssessmentWorker,
} from '../src/mock-assessment/worker.js';
import { jobs } from '../src/mock-assessment/service.js';

const rs = await MongoMemoryReplSet.create({
  binary: { version: process.env.PARAKH_TEST_MONGO_VERSION ?? '8.0.16' },
  replSet: { count: 1 },
});

const database = createDatabase(rs.getUri(), 'mock_demo');
const db = database.client.db('mock_demo');
const root = await mkdtemp(join(tmpdir(), 'parakh-mock-'));
const outer = express();
const server = outer.listen(0, '127.0.0.1');

await once(server, 'listening');

const addr = server.address();
assert.ok(addr && typeof addr === 'object');

const origin = 'http://127.0.0.1:' + addr.port;
const config = { webOrigin: origin, secureCookies: false };

const conn = {
  host: '127.0.0.1',
  port: Number(process.env.TEST_REDIS_PORT ?? 6379),
};

const name = 'fixture-' + new ObjectId();
const queue = new AssessmentQueue(db, conn, name);
const worker = new AssessmentWorker(
  db,
  new ArtifactService(root),
).listen(conn, name);

const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : {}),
  headless: true,
});

try {
  await database.connect();
  await installAssessmentData(db);

  const api = createApp(
    undefined,
    createAuthRouter(database, config),
    createOrganizationRouter(database, config),
  );

  outer.use((req, res, next) =>
    req.path.startsWith('/v1/') ? api(req, res, next) : next(),
  );

  outer.use(
    express.static(fileURLToPath(new URL('../../web/dist/', import.meta.url))),
  );

  const user = new ObjectId();
  const org = new ObjectId();

  await database.users.insertOne({
    _id: user,
    name: 'Fixture user',
    email: 'mock@example.test',
    passwordHash: 'unused',
    createdAt: new Date(),
  });

  await database.organizations.insertOne({
    _id: org,
    name: 'Fixture org',
    createdAt: new Date(),
  });

  await database.memberships.insertOne({
  _id: new ObjectId(),
  orgId: org,
  userId: user,
  role: 'owner',
  permissionVersion: 0,
  createdAt: new Date(),
});

  const token = (await createSessionService(database).create(user)).token;

  await seedPlans(database, [
    {
      code: 'trial',
      version: 1,
      name: 'Trial',
      description: 'Demo',
      priceMinor: 0,
      currency: 'PKR',
      durationDays: 14,
      assessmentQuota: 25,
      enabled: true,
    },
  ]);

  const plan = await database.plans.findOne({ code: 'trial' });
  assert.ok(plan);

  await transaction(database, (tx) =>
    createSubscription(
      database,
      org,
      user,
      plan._id,
      'fixture-subscription',
      tx,
    ),
  );

  const base = origin + '/v1/organizations/' + org + '/projects';

  async function request(
    url: string,
    method = 'GET',
    body?: unknown,
    code = 200,
    version?: number,
  ) {
    const response = await fetch(url, {
      method,
      headers: {
        Cookie: 'parakh_session=' + token,
        Origin: origin,
        'X-Parakh-Request': '1',
        'Content-Type': 'application/json',
        ...(version ? { 'If-Match': String(version) } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const data = response.status === 204 ? {} : await response.json();
    assert.equal(response.status, code, JSON.stringify(data));
    return data;
  }

  const p = (await request(base, 'POST', { name: 'Fixture project' }, 201))
    .project;

  const prefix = base + '/' + p.id;

  const target = (
    await request(
      prefix + '/targets',
      'POST',
      {
        name: 'Mock fixture',
        kind: 'staging',
        environment: 'staging',
        accessTypes: ['runtime'],
        scope: [
          {
            scheme: 'https',
            host: 'fixture.example.test',
            port: 443,
            pathPrefixes: ['/'],
            excludedPaths: [],
          },
        ],
        credentialRefs: [],
        repositories: [],
      },
      201,
    )
  ).target;

  await request(
    prefix + '/targets/' + target.id + '/approval',
    'POST',
    {
      evidenceRef: 'evidence://demo/permission',
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    },
    200,
    1,
  );

  const context = await browser.newContext();
  await context.addCookies([
    { name: 'parakh_session', value: token, url: origin },
  ]);

  const page = await context.newPage();
  await page.goto(origin + '/#projects');
  await page.getByRole('button', { name: 'Open project' }).click();
  await page.getByLabel('Assessment name').fill('Demo heading assessment');
  await page.locator('select[name=targetId]').selectOption(target.id);
  await page.getByRole('button', { name: 'Create assessment draft' }).click();
  await page.getByRole('button', { name: 'Run mock assessment' }).click();
  await page.getByText(/Mock fixture · queued/).waitFor();

  await queue.dispatch();

  const heading = page.getByText(
    /Assertion mismatch: fixture.heading-visible/,
  );
  await heading.waitFor();

  console.log('Dashboard:', await heading.textContent());

  if (process.env.MOCK_DEMO_SCREENSHOT)
    await heading
      .locator('xpath=ancestor::li[1]')
      .screenshot({ path: process.env.MOCK_DEMO_SCREENSHOT });

  const job = await jobs(db).findOne({ state: 'completed' });
  assert.ok(job?.runId);

  const url = prefix + '/assessments/' + job._id;
  const records = url + '/data/runs/' + job.runId;
  const finding = (await request(records + '/findings')).items[0];

  const e = (
    await request(records + '/evidence/' + finding.evidence[0].evidenceId)
  ).item;

  assert.equal(e.contentHash, finding.evidence[0].evidenceHash);

  const art = (await request(records + '/artifacts/' + e.artifactIds[0])).item;

  assert.equal(
    await readFile(
      join(
        root,
        artifactObjectKey(
          {
            orgId: String(org),
            projectId: p.id,
            assessmentId: String(job._id),
            runId: job.runId,
          },
          art,
        ),
      ),
      'utf8',
    ),
    '{"headingVisible":false}',
  );

  async function draft() {
    return (
      prefix +
      '/assessments/' +
      (
        await request(
          prefix + '/assessments',
          'POST',
          { name: 'Test draft', targetId: target.id, mode: 'black-box' },
          201,
        )
      ).assessment.id +
      '/mock-job'
    );
  }

  const cancelled = await draft();
  await request(cancelled, 'POST', {}, 202);
  await request(cancelled + '/cancel', 'POST', {}, 204);
  await queue.dispatch();
  assert.equal((await request(cancelled)).state, 'cancelled');

  const timed = await draft();
  await request(timed, 'POST', { timeoutMs: 50 }, 202);
  await request(timed, 'POST', { timeoutMs: 50 }, 202);

  for (let i = 0; i < 120; i++) {
    await queue.dispatch();
    if ((await request(timed)).state === 'failed') break;
    await delay(80);
  }

  const failed = await request(timed);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.attempt, 3);
  assert.equal(await db.collection('findings').countDocuments({}), 1);

  const quota = db.collection<{ _id: string; used: number }>(
    'mockUserDailyUsage',
  );

  const usage = await quota.findOne({});
  assert.equal(usage?.used, 3);

  await quota.updateOne({ _id: usage!._id }, { $set: { used: 10 } });
  await request(await draft(), 'POST', {}, 429);

  console.log(
    'Verified publication, artifact bytes, SSE dashboard, cancellation, retry limit, timeout and per-user quota.',
  );
} finally {
  await browser.close();
  await worker.close();
  await queue.close();
  server.closeAllConnections();
  server.close();
  await database.close();
  await rs.stop();
  await rm(root, { recursive: true, force: true });
}