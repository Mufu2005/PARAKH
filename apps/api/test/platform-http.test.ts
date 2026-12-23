import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { memoryDatabase } from './support/platform-memory.js';
import { ObjectId } from 'mongodb';

import { createSessionService } from '../src/sessions.js';
import { createApp } from '../src/app.js';
import { createOrganizationRouter } from '../src/organizations.js';

import {
  seedPlans,
  createSubscription,
  transaction,
} from '../src/billing-service.js';

// HTTP behavior tests against a database double. Real MongoDB tests are separate.
test(
  'platform CRUD, tenant isolation, approval and draft lifecycle',
  { timeout: 180000 },
  async () => {
    const db = memoryDatabase();
    let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
    try {
      await db.connect();
      const config = {
        webOrigin: 'http://127.0.0.1:5173',
        secureCookies: false,
      };
      server = createApp(
        async () => true,
        undefined,
        createOrganizationRouter(db, config),
      ).listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const base = `http://127.0.0.1:${address.port}/v1/organizations`;
      async function account() {
        const _id = new ObjectId();
        await db.users.insertOne({
          _id,
          name: 'Fixture user',
          email: `${_id}@example.test`,
          passwordHash: 'not-used',
          createdAt: new Date(),
        });
        return {
          id: _id,
          token: (await createSessionService(db).create(_id)).token,
        };
      }
      const owner = await account(),
        other = await account(),
        viewer = await account(),
        assessor = await account();
      async function request(
        path: string,
        method = 'GET',
        body: unknown = undefined,
        token = owner.token,
        version?: number,
        expected = 200,
      ) {
        const response = await fetch(base + path, {
          method,
          headers: {
            Origin: config.webOrigin,
            'X-Parakh-Request': '1',
            'Content-Type': 'application/json',
            ...(token ? { Cookie: `parakh_session=${token}` } : {}),
            ...(version !== undefined ? { 'If-Match': String(version) } : {}),
          },
          ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
        });
        const data = response.status === 204 ? null : await response.json();
        assert.equal(
          response.status,
          expected,
          `${method} ${path}: ${JSON.stringify(data)}`,
        );
        return data;
      }
      const org = (
        await request(
          '',
          'POST',
          { name: 'Organization A' },
          owner.token,
          undefined,
          201,
        )
      ).organization.id;

      // Give Organization A an active trial so its assessor can create a draft.
      await seedPlans(db, [
        {
          code: 'trial',
          version: 1,
          name: 'Trial',
          description: 'Test fixture',
          priceMinor: 0,
          currency: 'PKR',
          durationDays: 14,
          assessmentQuota: 100,
          enabled: true,
        },
      ]);

      const trial = await db.plans.findOne({ code: 'trial' });
      assert.ok(trial, 'Expected the trial plan to be seeded');

      await transaction(db, (tx) =>
        createSubscription(
          db,
          new ObjectId(org),
          owner.id,
          trial._id,
          'fixture-subscription-key',
          tx,
        ),
      );

      const orgB = (
        await request(
          '',
          'POST',
          { name: 'Organization B' },
          other.token,
          undefined,
          201,
        )
      ).organization.id;
      for (const [u, role] of [
        [viewer, 'viewer'],
        [assessor, 'assessor'],
      ] as const)
        await db.memberships.insertOne({
          _id: new ObjectId(),
          orgId: new ObjectId(org),
          userId: u.id,
          role,
          permissionVersion: 0,
          createdAt: new Date(),
        });
      await request(`/${org}/projects`, 'GET', undefined, '', undefined, 401);
      await request(`/${org}`, 'GET', undefined, other.token, undefined, 404);
      await request(
        `/${org}`,
        'PATCH',
        { name: 'Stolen' },
        other.token,
        undefined,
        404,
      );
      await request(`/${org}`, 'DELETE', {}, other.token, undefined, 404);
      const project = (
        await request(
          `/${org}/projects`,
          'POST',
          { name: 'Project A' },
          owner.token,
          undefined,
          201,
        )
      ).project.id;
      const project2 = (
        await request(
          `/${org}/projects`,
          'POST',
          { name: 'Project second' },
          owner.token,
          undefined,
          201,
        )
      ).project.id;
      const prefix = `/${org}/projects/${project}`;
      const payload = {
        name: 'Target A',
        kind: 'staging',
        environment: 'staging',
        accessTypes: ['runtime'],
        scope: [
          {
            scheme: 'https',
            host: 'app.example.test',
            port: 443,
            pathPrefixes: ['/'],
            excludedPaths: [],
          },
        ],
        repositories: [],
        credentialRefs: [],
      };
      const target = (
        await request(
          `${prefix}/targets`,
          'POST',
          payload,
          owner.token,
          undefined,
          201,
        )
      ).target;
      const tid = target.id;
      for (const [path, method, body] of [
        [`/${org}/projects`, 'GET', {}],
        [`/${org}/projects`, 'POST', { name: 'Nope' }],
        [prefix, 'GET', {}],
        [prefix, 'PATCH', { name: 'Nope' }],
        [prefix, 'DELETE', {}],
        [`${prefix}/targets`, 'GET', {}],
        [`${prefix}/targets`, 'POST', payload],
        [`${prefix}/targets/${tid}`, 'GET', {}],
        [`${prefix}/targets/${tid}`, 'PATCH', payload],
        [`${prefix}/targets/${tid}`, 'DELETE', {}],
        [`${prefix}/targets/${tid}/approval`, 'POST', {}],
        [`${prefix}/assessments`, 'GET', {}],
        [
          `${prefix}/assessments`,
          'POST',
          { name: 'Nope', targetId: tid, mode: 'black-box' },
        ],
      ] as const)
        await request(path, method, body, other.token, 1, 404);
      // A valid membership in B does not allow A's project to be used under B.
      await request(
        `/${orgB}/projects/${project}`,
        'GET',
        undefined,
        other.token,
        undefined,
        404,
      );
      await request(
        `/${org}/projects/${project2}/targets/${tid}`,
        'GET',
        undefined,
        owner.token,
        undefined,
        404,
      );
      await request(
        `/${org}/projects/${project2}/assessments`,
        'POST',
        { name: 'Wrong parent', targetId: tid, mode: 'black-box' },
        owner.token,
        undefined,
        404,
      );
      await request(
        `/${org}/projects`,
        'POST',
        { name: 'Viewer project' },
        viewer.token,
        undefined,
        403,
      );
      await request(
        `${prefix}/targets`,
        'POST',
        payload,
        assessor.token,
        undefined,
        403,
      );
      await request(
        `${prefix}/targets/${tid}/approval`,
        'POST',
        {},
        assessor.token,
        1,
        403,
      );
      await request(
        `${prefix}/assessments`,
        'POST',
        { name: 'Assessment', targetId: tid, mode: 'black-box' },
        owner.token,
        undefined,
        409,
      );
      await request(
        `${prefix}/targets/${tid}`,
        'PATCH',
        payload,
        owner.token,
        0,
        409,
      );
      await request(
        `${prefix}/targets/${tid}`,
        'PATCH',
        payload,
        owner.token,
        undefined,
        428,
      );
      const approved = (
        await request(
          `${prefix}/targets/${tid}/approval`,
          'POST',
          {
            evidenceRef: 'evidence://permissions/test',
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          },
          owner.token,
          1,
        )
      ).target;
      await request(
        `${prefix}/assessments`,
        'POST',
        { name: 'Missing repository', targetId: tid, mode: 'full' },
        owner.token,
        undefined,
        400,
      );
      await request(
        `${prefix}/assessments`,
        'POST',
        { name: 'Viewer cannot create', targetId: tid, mode: 'black-box' },
        viewer.token,
        undefined,
        403,
      );
      const assessment = (
        await request(
          `${prefix}/assessments`,
          'POST',
          { name: 'Draft assessment', targetId: tid, mode: 'black-box' },
          assessor.token,
          undefined,
          201,
        )
      ).assessment;
      assert.equal(assessment.status, 'draft');
      assert.equal(assessment.targetSnapshot.version, approved.version);
      await request(
        `${prefix}/assessments/${assessment.id}`,
        'GET',
        undefined,
        other.token,
        undefined,
        404,
      );
      await request(
        `${prefix}/assessments/${assessment.id}/cancel`,
        'POST',
        {},
        other.token,
        1,
        404,
      );
      await request(
        `${prefix}/assessments/${assessment.id}/cancel`,
        'POST',
        {},
        viewer.token,
        1,
        403,
      );
      await request(
        `${prefix}/assessments/${assessment.id}/cancel`,
        'POST',
        {},
        assessor.token,
        1,
      );
      await request(
        `${prefix}/assessments/${assessment.id}/cancel`,
        'POST',
        {},
        assessor.token,
        1,
        409,
      );
      await request(
        `${prefix}/targets/${tid}`,
        'DELETE',
        {},
        owner.token,
        approved.version,
        409,
      );
      const edited = (
        await request(
          `${prefix}/targets/${tid}`,
          'PATCH',
          { ...payload, name: 'Changed target' },
          owner.token,
          approved.version,
        )
      ).target;
      assert.equal(edited.approval, null);
      const snapshot = (await request(`${prefix}/assessments/${assessment.id}`))
        .assessment.targetSnapshot;
      assert.equal(snapshot.name, 'Target A');
      await request(prefix, 'DELETE', {}, owner.token, undefined, 409);
      await request(`/${org}`, 'DELETE', {}, owner.token, undefined, 409);
      // Verify dependency-free resources really support deletion.
      const spare = (
        await request(
          `/${org}/projects/${project2}/targets`,
          'POST',
          payload,
          owner.token,
          undefined,
          201,
        )
      ).target;
      await request(
        `/${org}/projects/${project2}/targets/${spare.id}`,
        'DELETE',
        {},
        owner.token,
        1,
        204,
      );
      await request(
        `/${org}/projects/${project2}`,
        'DELETE',
        {},
        owner.token,
        undefined,
        204,
      );
      await request(`/${orgB}`, 'DELETE', {}, other.token, undefined, 204);
      assert.equal(
        await db.memberships.countDocuments({ orgId: new ObjectId(orgB) }),
        0,
      );
      assert.ok(
        (await db.platformEvents.countDocuments({ orgId: new ObjectId(org) })) >
        0,
      );
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server!.close((e) => (e ? reject(e) : resolve())),
        );
      }
      await db.close();
    }
  },
);
