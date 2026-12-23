import { mountAssessmentReads } from './assessment-data/read-routes.js';
import { Router, type Request } from 'express';
import { ObjectId, type ClientSession } from 'mongodb';
import type { z } from 'zod';

import type { Database } from './database.js';
import type { AuthConfig } from './auth-config.js';
import { readSessionCookie, requireTrustedRequest } from './auth-http.js';
import { createSessionService } from './sessions.js';
import { consumeAssessmentQuota } from './billing-service.js';
import { AppError } from './errors.js';
import {
  allows,
  organizationSchema,
  projectSchema,
  targetSchema,
  approvalSchema,
  assessmentSchema,
} from './platform-schema.js';
import type { Assessment, Target } from './platform-models.js';
import { mountMockRoutes } from './mock-assessment/routes.js';

const missing = () =>
  new AppError(404, 'NOT_FOUND', 'Resource not found.');

function id(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) {
    throw new AppError(
      400,
      'INVALID_ID',
      'Invalid resource identifier.',
    );
  }

  return new ObjectId(value);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      result.error.issues
        .map((issue) => issue.message)
        .join(' ')
        .slice(0, 1000),
    );
  }

  return result.data;
}

function version(req: Request): number {
  const value = req.get('if-match');

  if (
    !value ||
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw new AppError(
      428,
      'VERSION_REQUIRED',
      'Refresh the resource and supply its version in If-Match.',
    );
  }

  return Number(value);
}

export function publicTarget(target: Target) {
  const { _id, orgId, projectId, approval, ...data } = target;

  return {
    ...data,
    id: _id.toHexString(),
    orgId: orgId.toHexString(),
    projectId: projectId.toHexString(),
    approval: approval
      ? {
          ...approval,
          actorId: approval.actorId.toHexString(),
        }
      : null,
  };
}

function publicAssessment(assessment: Assessment) {
  return {
    id: assessment._id.toHexString(),
    orgId: assessment.orgId.toHexString(),
    projectId: assessment.projectId.toHexString(),
    targetId: assessment.targetId.toHexString(),
    name: assessment.name,
    mode: assessment.mode,
    status: assessment.status,
    version: assessment.version,
    createdAt: assessment.createdAt,
    updatedAt: assessment.updatedAt,
    targetSnapshot: publicTarget(assessment.targetSnapshot),
  };
}

// Mounted beneath /v1/organizations.
// Every resource lookup is scoped to its organization and project.
export function createPlatformRouter(
  db: Database,
  config: AuthConfig,
): Router {
  const router = Router();
  const sessions = createSessionService(db);
  const trusted = requireTrustedRequest(config);

  async function user(req: Request) {
    const actor = await sessions.authenticate(
      readSessionCookie(req, config),
    );

    if (!actor) {
      throw new AppError(
        401,
        'UNAUTHENTICATED',
        'Sign in to continue.',
      );
    }

    return actor;
  }

  type Context = {
    orgId: ObjectId;
    actorId: ObjectId;
    tx: ClientSession;
  };

  async function scoped<T>(
    req: Request,
    action: Parameters<typeof allows>[1],
    fn: (context: Context) => Promise<T>,
  ): Promise<T> {
    const actor = await user(req);
    const orgId = id(req.params.orgId);
    const tx = db.client.startSession();

    try {
      return (await tx.withTransaction(
        async () => {
          const filter = { orgId, userId: actor._id };

          // Mutations recheck live membership and serialize with role
          // changes through the membership write.
          const membership =
            action === 'read'
              ? await db.memberships.findOne(filter, { session: tx })
              : await db.memberships.findOneAndUpdate(
                  filter,
                  { $inc: { permissionVersion: 1 } },
                  { session: tx, returnDocument: 'after' },
                );

          if (!membership) {
            throw missing();
          }

          if (!allows(membership.role, action)) {
            throw new AppError(
              403,
              'FORBIDDEN',
              'Your role cannot perform this action.',
            );
          }

          // This organization write also serializes quota consumption
          // with other organization mutations and billing operations.
          const organization =
            action === 'read'
              ? await db.organizations.findOne(
                  { _id: orgId },
                  { session: tx },
                )
              : await db.organizations.findOneAndUpdate(
                  { _id: orgId },
                  { $inc: { lockVersion: 1 } },
                  { session: tx, returnDocument: 'after' },
                );

          if (!organization) {
            throw missing();
          }

          return fn({
            orgId,
            actorId: actor._id,
            tx,
          });
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        },
      )) as T;
    } finally {
      await tx.endSession();
    }
  }

  async function audit(
    context: Context,
    action: string,
    resourceId: ObjectId,
  ) {
    await db.platformEvents.insertOne(
      {
        _id: new ObjectId(),
        orgId: context.orgId,
        actorId: context.actorId,
        action,
        resourceId,
        createdAt: new Date(),
      },
      { session: context.tx },
    );
  }

  async function project(req: Request, context: Context) {
    const record = await db.projects.findOne(
      {
        _id: id(req.params.projectId),
        orgId: context.orgId,
      },
      { session: context.tx },
    );

    if (!record) {
      throw missing();
    }

    return record;
  }

  async function target(req: Request, context: Context) {
    const parent = await project(req, context);

    const record = await db.targets.findOne(
      {
        _id: id(req.params.targetId),
        orgId: context.orgId,
        projectId: parent._id,
      },
      { session: context.tx },
    );

    if (!record) {
      throw missing();
    }

    return record;
  }

  function publicProject(record: Awaited<ReturnType<typeof project>>) {
    return {
      id: record._id.toHexString(),
      orgId: record.orgId.toHexString(),
      name: record.name,
      description: record.description,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  // Organizations

  router.get('/', async (req, res) => {
    const actor = await user(req);

    const memberships = await db.memberships
      .find({ userId: actor._id })
      .limit(101)
      .toArray();

    const organizations = await db.organizations
      .find({
        _id: {
          $in: memberships.slice(0, 100).map((item) => item.orgId),
        },
      })
      .toArray();

    res.json({
      organizations: organizations.map((organization) => ({
        id: organization._id.toHexString(),
        name: organization.name,
        role: memberships.find((membership) =>
          membership.orgId.equals(organization._id),
        )!.role,
      })),
      truncated: memberships.length > 100,
    });
  });

  router.post('/', trusted, async (req, res) => {
    const actor = await user(req);
    const input = parse(organizationSchema, req.body);
    const orgId = new ObjectId();
    const tx = db.client.startSession();

    try {
      await tx.withTransaction(async () => {
        await db.organizations.insertOne(
          {
            _id: orgId,
            name: input.name,
            createdAt: new Date(),
            lockVersion: 0,
          },
          { session: tx },
        );

        await db.memberships.insertOne(
          {
            _id: new ObjectId(),
            orgId,
            userId: actor._id,
            role: 'owner',
            permissionVersion: 0,
            createdAt: new Date(),
          },
          { session: tx },
        );

        await audit(
          { orgId, actorId: actor._id, tx },
          'organization.created',
          orgId,
        );
      });

      res.status(201).json({
        organization: {
          id: orgId.toHexString(),
          name: input.name,
          role: 'owner',
        },
      });
    } finally {
      await tx.endSession();
    }
  });

  router.patch('/:orgId', trusted, async (req, res) => {
    const organization = await scoped(req, 'manage', async (context) => {
      const input = parse(organizationSchema, req.body);

      await db.organizations.updateOne(
        { _id: context.orgId },
        {
          $set: {
            name: input.name,
            updatedAt: new Date(),
          },
        },
        { session: context.tx },
      );

      await audit(
        context,
        'organization.updated',
        context.orgId,
      );

      return {
        id: context.orgId.toHexString(),
        name: input.name,
      };
    });

    res.json({ organization });
  });

  router.delete('/:orgId', trusted, async (req, res) => {
    await scoped(req, 'delete-org', async (context) => {
      // Retain organizations with billing history, including cancelled
      // or expired subscriptions and previously activated trials.
      const subscription = await db.subscriptions.findOne(
        { orgId: context.orgId },
        { session: context.tx },
      );

      if (subscription) {
        throw new AppError(
          409,
          'BILLING_HISTORY',
          'Organizations with billing history must be retained.',
        );
      }

      const existingProject = await db.projects.findOne(
        { orgId: context.orgId },
        { session: context.tx },
      );

      if (existingProject) {
        throw new AppError(
          409,
          'HAS_DEPENDENCIES',
          'Delete the organization’s projects first.',
        );
      }

      await db.memberships.deleteMany(
        { orgId: context.orgId },
        { session: context.tx },
      );

      await db.organizations.deleteOne(
        { _id: context.orgId },
        { session: context.tx },
      );

      await audit(
        context,
        'organization.deleted',
        context.orgId,
      );
    });

    res.status(204).end();
  });

  // Projects

  router.get('/:orgId/projects', async (req, res) => {
    const result = await scoped(req, 'read', async (context) => {
      const records = await db.projects
        .find({ orgId: context.orgId }, { session: context.tx })
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      return {
        projects: records.slice(0, 100).map(publicProject),
        truncated: records.length > 100,
      };
    });

    res.json(result);
  });

  router.post('/:orgId/projects', trusted, async (req, res) => {
    const result = await scoped(req, 'manage', async (context) => {
      const input = parse(projectSchema, req.body);
      const now = new Date();

      const record = {
        ...input,
        _id: new ObjectId(),
        orgId: context.orgId,
        createdAt: now,
        updatedAt: now,
        lockVersion: 0,
      };

      await db.projects.insertOne(record, {
        session: context.tx,
      });

      await audit(context, 'project.created', record._id);

      return publicProject(record);
    });

    res.status(201).json({ project: result });
  });

  router.get('/:orgId/projects/:projectId', async (req, res) => {
    const result = await scoped(req, 'read', async (context) =>
      publicProject(await project(req, context)),
    );

    res.json({ project: result });
  });

  router.patch(
    '/:orgId/projects/:projectId',
    trusted,
    async (req, res) => {
      const result = await scoped(req, 'manage', async (context) => {
        const old = await project(req, context);
        const input = parse(projectSchema, req.body);
        const updatedAt = new Date();

        await db.projects.updateOne(
          {
            _id: old._id,
            orgId: context.orgId,
          },
          { $set: { ...input, updatedAt } },
          { session: context.tx },
        );

        await audit(context, 'project.updated', old._id);

        return publicProject({ ...old, ...input, updatedAt });
      });

      res.json({ project: result });
    },
  );

  router.delete(
    '/:orgId/projects/:projectId',
    trusted,
    async (req, res) => {
      await scoped(req, 'manage', async (context) => {
        const parent = await project(req, context);
        const filter = {
          orgId: context.orgId,
          projectId: parent._id,
        };

        if (
          (await db.targets.findOne(filter, {
            session: context.tx,
          })) ||
          (await db.assessments.findOne(filter, {
            session: context.tx,
          }))
        ) {
          throw new AppError(
            409,
            'HAS_DEPENDENCIES',
            'Delete targets first. Projects with assessment history cannot be deleted.',
          );
        }

        await db.projects.deleteOne(
          {
            _id: parent._id,
            orgId: context.orgId,
          },
          { session: context.tx },
        );

        await audit(context, 'project.deleted', parent._id);
      });

      res.status(204).end();
    },
  );

  // Targets

  const base = '/:orgId/projects/:projectId';

  router.get(`${base}/targets`, async (req, res) => {
    const result = await scoped(req, 'read', async (context) => {
      const parent = await project(req, context);

      const records = await db.targets
        .find(
          {
            orgId: context.orgId,
            projectId: parent._id,
          },
          { session: context.tx },
        )
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      return {
        targets: records.slice(0, 100).map(publicTarget),
        truncated: records.length > 100,
      };
    });

    res.json(result);
  });

  router.post(`${base}/targets`, trusted, async (req, res) => {
    const result = await scoped(req, 'manage', async (context) => {
      const parent = await project(req, context);
      const input = parse(targetSchema, req.body);
      const now = new Date();

      const record: Target = {
        ...input,
        _id: new ObjectId(),
        orgId: context.orgId,
        projectId: parent._id,
        version: 1,
        approval: null,
        createdAt: now,
        updatedAt: now,
      };

      await db.targets.insertOne(record, {
        session: context.tx,
      });

      await audit(context, 'target.created', record._id);

      return publicTarget(record);
    });

    res.status(201).json({ target: result });
  });

  router.get(`${base}/targets/:targetId`, async (req, res) => {
    const result = await scoped(req, 'read', async (context) =>
      publicTarget(await target(req, context)),
    );

    res.json({ target: result });
  });

  router.patch(
    `${base}/targets/:targetId`,
    trusted,
    async (req, res) => {
      const result = await scoped(req, 'manage', async (context) => {
        const old = await target(req, context);

        if (old.version !== version(req)) {
          throw new AppError(
            409,
            'STALE_VERSION',
            'Target changed. Refresh before editing.',
          );
        }

        const input = parse(targetSchema, req.body);

        // Editing a target invalidates its previous scope approval.
        const next = {
          ...old,
          ...input,
          approval: null,
          version: old.version + 1,
          updatedAt: new Date(),
        };

        await db.targets.replaceOne(
          {
            _id: old._id,
            orgId: context.orgId,
            projectId: old.projectId,
          },
          next,
          { session: context.tx },
        );

        await audit(context, 'target.updated', old._id);

        return publicTarget(next);
      });

      res.json({ target: result });
    },
  );

  router.post(
    `${base}/targets/:targetId/approval`,
    trusted,
    async (req, res) => {
      const result = await scoped(req, 'manage', async (context) => {
        const old = await target(req, context);

        if (old.version !== version(req)) {
          throw new AppError(
            409,
            'STALE_VERSION',
            'Target changed. Refresh before approving.',
          );
        }

        const input = parse(approvalSchema, req.body);
        const expiresAt = new Date(input.expiresAt);
        const now = new Date();

        if (
          expiresAt <= now ||
          expiresAt.getTime() > now.getTime() + 90 * 86400000
        ) {
          throw new AppError(
            400,
            'INVALID_EXPIRY',
            'Approval must expire within the next 90 days.',
          );
        }

        const next = {
          ...old,
          version: old.version + 1,
          updatedAt: now,
          approval: {
            actorId: context.actorId,
            evidenceRef: input.evidenceRef,
            approvedAt: now,
            expiresAt,
            targetVersion: old.version + 1,
          },
        };

        await db.targets.replaceOne(
          {
            _id: old._id,
            orgId: context.orgId,
          },
          next,
          { session: context.tx },
        );

        await audit(context, 'target.approved', old._id);

        return publicTarget(next);
      });

      res.json({ target: result });
    },
  );

  router.delete(
    `${base}/targets/:targetId`,
    trusted,
    async (req, res) => {
      await scoped(req, 'manage', async (context) => {
        const record = await target(req, context);

        if (record.version !== version(req)) {
          throw new AppError(
            409,
            'STALE_VERSION',
            'Target changed. Refresh before deleting.',
          );
        }

        const existingAssessment = await db.assessments.findOne(
          {
            orgId: context.orgId,
            projectId: record.projectId,
            targetId: record._id,
          },
          { session: context.tx },
        );

        if (existingAssessment) {
          throw new AppError(
            409,
            'HAS_DEPENDENCIES',
            'Targets with assessment history cannot be deleted.',
          );
        }

        await db.targets.deleteOne(
          {
            _id: record._id,
            orgId: context.orgId,
            projectId: record.projectId,
          },
          { session: context.tx },
        );

        await audit(context, 'target.deleted', record._id);
      });

      res.status(204).end();
    },
  );

  // Assessments

  router.get(`${base}/assessments`, async (req, res) => {
    const result = await scoped(req, 'read', async (context) => {
      const parent = await project(req, context);

      const records = await db.assessments
        .find(
          {
            orgId: context.orgId,
            projectId: parent._id,
          },
          { session: context.tx },
        )
        .sort({ _id: -1 })
        .limit(101)
        .toArray();

      return {
        assessments: records.slice(0, 100).map(publicAssessment),
        truncated: records.length > 100,
      };
    });

    res.json(result);
  });

  router.post(`${base}/assessments`, trusted, async (req, res) => {
    const result = await scoped(req, 'assess', async (context) => {
      const parent = await project(req, context);
      const input = parse(assessmentSchema, req.body);

      const selectedTarget = await db.targets.findOne(
        {
          _id: id(input.targetId),
          orgId: context.orgId,
          projectId: parent._id,
        },
        { session: context.tx },
      );

      if (!selectedTarget) {
        throw missing();
      }

      if (
        !selectedTarget.approval ||
        selectedTarget.approval.expiresAt <= new Date() ||
        selectedTarget.approval.targetVersion !== selectedTarget.version
      ) {
        throw new AppError(
          409,
          'APPROVAL_REQUIRED',
          'A current owner/admin scope approval is required.',
        );
      }

      // Approval is valid only while its approver still has authority.
      const approver = await db.memberships.findOneAndUpdate(
        {
          orgId: context.orgId,
          userId: selectedTarget.approval.actorId,
          role: { $in: ['owner', 'admin'] },
        },
        { $inc: { permissionVersion: 1 } },
        {
          session: context.tx,
          returnDocument: 'after',
        },
      );

      if (!approver) {
        throw new AppError(
          409,
          'APPROVAL_REQUIRED',
          'The approver no longer has authority. Request a new scope approval.',
        );
      }

      if (
        (input.mode !== 'white-box' && !selectedTarget.scope.length) ||
        (input.mode !== 'black-box' && !selectedTarget.repositories.length)
      ) {
        throw new AppError(
          400,
          'MISSING_INPUT',
          'The chosen assessment mode needs runtime scope and/or repository access.',
        );
      }

      const now = new Date();

      const record: Assessment = {
        _id: new ObjectId(),
        orgId: context.orgId,
        projectId: parent._id,
        targetId: selectedTarget._id,
        name: input.name,
        mode: input.mode,
        status: 'draft',
        createdBy: context.actorId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        targetSnapshot: selectedTarget,
      };

      // The organization is already locked by scoped().
      // Quota consumption, usage recording, assessment insertion and
      // audit insertion all commit or roll back together.
      await consumeAssessmentQuota(
        db,
        context.orgId,
        record._id,
        context.tx,
      );

      await db.assessments.insertOne(record, {
        session: context.tx,
      });

      await audit(context, 'assessment.created', record._id);

      return publicAssessment(record);
    });

    res.status(201).json({ assessment: result });
  });

  router.get(
    `${base}/assessments/:assessmentId`,
    async (req, res) => {
      const result = await scoped(req, 'read', async (context) => {
        const parent = await project(req, context);

        const record = await db.assessments.findOne(
          {
            _id: id(req.params.assessmentId),
            orgId: context.orgId,
            projectId: parent._id,
          },
          { session: context.tx },
        );

        if (!record) {
          throw missing();
        }

        return publicAssessment(record);
      });

      res.json({ assessment: result });
    },
  );

  router.post(
    `${base}/assessments/:assessmentId/cancel`,
    trusted,
    async (req, res) => {
      const result = await scoped(req, 'assess', async (context) => {
        const parent = await project(req, context);

        const old = await db.assessments.findOne(
          {
            _id: id(req.params.assessmentId),
            orgId: context.orgId,
            projectId: parent._id,
          },
          { session: context.tx },
        );

        if (!old) {
          throw missing();
        }

        if (old.version !== version(req) || old.status !== 'draft') {
          throw new AppError(
            409,
            'INVALID_TRANSITION',
            'Only the current draft can be cancelled.',
          );
        }

        const next: Assessment = {
          ...old,
          status: 'cancelled',
          version: old.version + 1,
          updatedAt: new Date(),
        };

        await db.assessments.replaceOne(
          {
            _id: old._id,
            orgId: context.orgId,
          },
          next,
          { session: context.tx },
        );

        // Current FYP policy charges for draft creation.
        // Cancellation does not remove its usage record or refund quota.
        await audit(context, 'assessment.cancelled', old._id);

        return publicAssessment(next);
      });

      res.json({ assessment: result });
    },
  );

  let assessmentDatabase: import('mongodb').Db | undefined;
  mountMockRoutes(
  router,
  trusted,
  scoped,
  () => (assessmentDatabase ??= db.client.db(db.assessments.dbName)),
);
  mountAssessmentReads(router, (req, read) =>
    scoped(req, 'read', ({ orgId, tx }) =>
      read((assessmentDatabase ??= db.client.db(db.assessments.dbName)), orgId, tx),
    ),
  );
  return router;
}