import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ObjectId } from 'mongodb';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { createOrganizationRouter } from '../src/organizations.js';
import { installAssessmentData } from '../src/assessment-data/migration.js';
import { createSessionService } from '../src/sessions.js';
import { LocalAssessmentWorker } from '../src/local-assessment/worker.js';
import { ArtifactService } from '../src/mock-assessment/tools.js';
import { jobs } from '../src/local-assessment/service.js';
import { LocalRunner } from '../../../services/local-runner/src/runner.js';
import { createRunnerServer } from '../../../services/local-runner/src/server.js';

const binary = process.env.MONGOMS_SYSTEM_BINARY;
test(
  'organization pairing, local target, worker, evidence and finding',
  { timeout: 180000 },
  async () => {
    const originalKey = process.env.PARAKH_RUNNER_ENCRYPTION_KEY;
    process.env.PARAKH_RUNNER_ENCRYPTION_KEY = 'b'.repeat(64);
    const mongo = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
      binary: binary ? { systemBinary: binary } : { version: '8.0.16' },
    });
    const db = createDatabase(mongo.getUri(), 'local_runner_integration');
    const temp = await mkdtemp(join(tmpdir(), 'parakh-local-'));
    const targetServer = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><title>Fixture</title><img src="fixture.png"></html>');
    });
    let apiServer:
      ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
    let control: ReturnType<typeof createRunnerServer> | undefined;
    try {
      await db.connect();
      await installAssessmentData(db.client.db('local_runner_integration'));
      targetServer.listen(0, '127.0.0.1');
      await once(targetServer, 'listening');
      const targetPort = (targetServer.address() as { port: number }).port;
      const config = {
        webOrigin: 'http://127.0.0.1:5173',
        secureCookies: false,
      };
      apiServer = createApp(
        async () => true,
        undefined,
        createOrganizationRouter(db, config),
      ).listen(0, '127.0.0.1');
      await once(apiServer, 'listening');
      const api =
        'http://127.0.0.1:' + (apiServer.address() as { port: number }).port;
      const base = api + '/v1/organizations';
      const userId = new ObjectId(),
        orgId = new ObjectId(),
        projectId = new ObjectId(),
        targetId = new ObjectId(),
        assessmentId = new ObjectId();
      const now = new Date(),
        expiresAt = new Date(Date.now() + 60_000);
      await db.users.insertOne({
        _id: userId,
        name: 'Local owner',
        email: 'owner@local.test',
        passwordHash: 'fixture',
        createdAt: now,
      });
      await db.organizations.insertOne({
        _id: orgId,
        name: 'Fixture organization',
        createdAt: now,
        lockVersion: 0,
      });
      await db.memberships.insertOne({
        _id: new ObjectId(),
        orgId,
        userId,
        role: 'owner',
        permissionVersion: 0,
        createdAt: now,
      });
      await db.projects.insertOne({
        _id: projectId,
        orgId,
        name: 'Fixture project',
        description: '',
        createdAt: now,
        updatedAt: now,
        lockVersion: 0,
      });
      const scope = [
        {
          scheme: 'http' as const,
          host: '127.0.0.1',
          port: targetPort,
          pathPrefixes: ['/app'],
          excludedPaths: [],
        },
      ];
      const snapshot = {
        _id: targetId,
        orgId,
        projectId,
        name: 'Local fixture',
        kind: 'localhost' as const,
        environment: 'test' as const,
        accessTypes: ['runtime' as const],
        scope,
        repositories: [],
        credentialRefs: [],
        version: 1,
        approval: {
          actorId: userId,
          evidenceRef: 'evidence://fixture/local',
          approvedAt: now,
          expiresAt,
          targetVersion: 1,
        },
        createdAt: now,
        updatedAt: now,
      };
      await db.targets.insertOne(snapshot);
      await db.assessments.insertOne({
        _id: assessmentId,
        orgId,
        projectId,
        targetId,
        name: 'Local assessment',
        mode: 'black-box',
        status: 'draft',
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        targetSnapshot: snapshot,
      });
      const token = (await createSessionService(db).create(userId)).token;
      async function request(path: string, method = 'GET', body?: object) {
        return fetch(base + path, {
          method,
          headers: {
            Origin: config.webOrigin,
            'X-Parakh-Request': '1',
            'Content-Type': 'application/json',
            Cookie: 'parakh_session=' + token,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      }
      const runner = new LocalRunner(
        join(temp, 'state.json'),
        undefined,
        async (ticket, code) => {
          const response = await fetch(base + '/runner-pairing/consume', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticket, code }),
          });
          if (response.status !== 200) assert.fail(await response.text());
          const answer = (await response.json()) as { organizationId: string };
          return answer.organizationId;
        },
      );
      control = createRunnerServer(runner);
      control.listen(0, '127.0.0.1');
      await once(control, 'listening');
      const runnerPort = (control.address() as { port: number }).port;
      const connected = await request(
        '/' + orgId + '/local-runners/auto-connect',
        'POST',
        { port: runnerPort },
      );
      if (connected.status !== 201) assert.fail(await connected.text());
      const identity = (await connected.json()) as {
        runnerId: string;
        token?: string;
      };
      assert.equal(identity.runnerId, runner.profile().runnerId);
      assert.equal(
        identity.token,
        undefined,
        'The browser must never receive the runner token',
      );
      await runner.register({
        id: 'local-web',
        environment: 'test',
        network: 'localhost',
        scheme: 'http',
        host: '127.0.0.1',
        ports: [targetPort],
        pathPrefixes: ['/app'],
        allowedCommands: ['accessibility.static'],
      });
      const path =
        '/' +
        orgId +
        '/projects/' +
        projectId +
        '/assessments/' +
        assessmentId +
        '/local-job';
      const queued = await request(path, 'POST', {
        runnerId: identity.runnerId,
        targetId: 'local-web',
        command: 'accessibility.static',
        url: 'http://127.0.0.1:' + targetPort + '/app',
      });
      if (queued.status !== 202) assert.fail(await queued.text());
      const store = db.client.db('local_runner_integration');
      await new LocalAssessmentWorker(
        store,
        new ArtifactService(join(temp, 'artifacts')),
      ).process(assessmentId.toHexString(), 1);
      const job = await jobs(store).findOne({ _id: assessmentId, orgId });
      assert.equal(job?.state, 'completed', job?.events.at(-1)?.reason);
      const findings = await store
        .collection('findings')
        .find({ orgId, assessmentId })
        .toArray();
      const evidence = await store
        .collection('evidence')
        .find({ orgId, assessmentId })
        .toArray();
      const artifacts = await store
        .collection('artifacts')
        .find({ orgId, assessmentId })
        .toArray();
      assert.equal(findings.length, 1);
      assert.equal(evidence.length, 1);
      assert.equal(artifacts.length, 1);
      assert.equal(findings[0]?.origin, 'deterministic');
      assert.equal(evidence[0]?.origin, 'deterministic');
      assert.equal(
        findings[0]?.evidence[0].evidenceId,
        evidence[0]?._id.toHexString(),
      );
      assert.equal(
        evidence[0]?.artifactIds[0],
        artifacts[0]?._id.toHexString(),
      );
      const progress = await request(path);
      assert.equal((await progress.json()).state, 'completed');
      const seoId = new ObjectId();
      await db.assessments.insertOne({
        _id: seoId,
        orgId,
        projectId,
        targetId,
        name: 'SEO assessment',
        mode: 'black-box',
        status: 'draft',
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        targetSnapshot: snapshot,
      });
      const seoPath =
        '/' +
        orgId +
        '/projects/' +
        projectId +
        '/assessments/' +
        seoId +
        '/local-job';
      const auto = await request(seoPath, 'POST', {
        auto: true,
        command: 'seo.crawl',
      });
      if (auto.status !== 202) assert.fail(await auto.text());
      await new LocalAssessmentWorker(
        store,
        new ArtifactService(join(temp, 'artifacts')),
      ).process(seoId.toHexString(), 1);
      const seoJob = await jobs(store).findOne({ _id: seoId, orgId });
      assert.equal(seoJob?.state, 'completed', seoJob?.events.at(-1)?.reason);
      assert.ok(
        await store
          .collection('evidence')
          .findOne({ orgId, assessmentId: seoId }),
      );
    } finally {
      control?.closeAllConnections();
      control?.close();
      apiServer?.closeAllConnections();
      apiServer?.close();
      targetServer.closeAllConnections();
      targetServer.close();
      await db.close();
      await mongo.stop();
      await rm(temp, { recursive: true, force: true });
      if (originalKey === undefined)
        delete process.env.PARAKH_RUNNER_ENCRYPTION_KEY;
      else process.env.PARAKH_RUNNER_ENCRYPTION_KEY = originalKey;
    }
  },
);
