import { Router, type Request } from 'express';
import { MongoServerError, ObjectId, type ClientSession } from 'mongodb';
import { z } from 'zod';

import type { AuthConfig } from './auth-config.js';
import { readSessionCookie, requireTrustedRequest } from './auth-http.js';
import type { Database } from './database.js';
import { AppError } from './errors.js';
import { canManageMembership } from './membership-policy.js';
import type { Membership } from './models.js';
import { createSessionService } from './sessions.js';

const roleSchema = z.enum(['admin', 'assessor', 'viewer']);

const addSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    role: roleSchema,
  })
  .strict();

const changeSchema = z.object({ role: roleSchema }).strict();

function readId(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{24}$/.test(value)) {
    throw new AppError(400, 'INVALID_ID', 'The supplied ID is invalid.');
  }

  return new ObjectId(value);
}

function requireRolePermission(
  actorRole: unknown,
  desiredRole: unknown,
  currentRole: unknown = null,
): void {
  if (!canManageMembership(actorRole, desiredRole, currentRole)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Your role cannot make this membership change.',
    );
  }
}

interface WriteContext {
  orgId: ObjectId;
  actor: Membership;
  transaction: ClientSession;
}

export function createMembershipRouter(
  db: Database,
  config: AuthConfig,
): Router {
  const router = Router();
  const sessions = createSessionService(db);
  const trustedRequest = requireTrustedRequest(config);

  // Authenticate and run each permission change in a transaction.
  async function withMembershipWrite<T>(
    req: Request,
    operation: (context: WriteContext) => Promise<T>,
  ): Promise<T> {
    const user = await sessions.authenticate(readSessionCookie(req, config));

    if (!user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }

    const orgId = readId(req.params.orgId);
    const transaction = db.client.startSession();

    try {
      const result = await transaction.withTransaction(
        async () => {
          // Writing the actor's membership coordinates this operation
          // with concurrent role changes affecting the same actor.
          // If the transaction retries, the role is checked again.
          const actor = await db.memberships.findOneAndUpdate(
            { orgId, userId: user._id },
            { $inc: { permissionVersion: 1 } },
            {
              session: transaction,
              returnDocument: 'after',
              includeResultMetadata: false,
            },
          );

          if (!actor) {
            throw new AppError(
              404,
              'ORGANIZATION_NOT_FOUND',
              'Organization not found.',
            );
          }

          if (actor.role !== 'owner' && actor.role !== 'admin') {
            throw new AppError(
              403,
              'FORBIDDEN',
              'Your role cannot manage members.',
            );
          }

          const organization = await db.organizations.findOne(
            { _id: orgId },
            { session: transaction },
          );

          if (!organization) {
            throw new AppError(
              404,
              'ORGANIZATION_NOT_FOUND',
              'Organization not found.',
            );
          }

          return operation({ orgId, actor, transaction });
        },
        {
          readPreference: 'primary',
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );

      if (result === undefined) {
        throw new Error('Membership transaction did not complete.');
      }

      return result;
    } catch (error: unknown) {
      if (error instanceof MongoServerError && error.code === 11000) {
        throw new AppError(
          409,
          'MEMBERSHIP_EXISTS',
          'This user already belongs to the organization.',
        );
      }

      throw error;
    } finally {
      await transaction.endSession();
    }
  }

  router.post('/:orgId/members', trustedRequest, async (req, res) => {
    const input = addSchema.safeParse(req.body);

    if (!input.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Provide an email and an admin, assessor or viewer role.',
      );
    }

    const result = await withMembershipWrite(
      req,
      async ({ orgId, actor, transaction }) => {
        requireRolePermission(actor.role, input.data.role);

        // Only an authorized manager reaches this account lookup.
        const target = await db.users.findOne(
          { email: input.data.email },
          { session: transaction },
        );

        if (!target) {
          throw new AppError(
            404,
            'USER_NOT_FOUND',
            'An existing registered account is required.',
          );
        }

        await db.memberships.insertOne(
          {
            _id: new ObjectId(),
            orgId,
            userId: target._id,
            role: input.data.role,
            permissionVersion: 0,
            createdAt: new Date(),
          },
          { session: transaction },
        );

        // The access change and its audit record commit together.
        await db.auditEvents.insertOne(
          {
            _id: new ObjectId(),
            orgId,
            actorUserId: actor.userId,
            targetUserId: target._id,
            action: 'membership.added',
            previousRole: null,
            role: input.data.role,
            createdAt: new Date(),
          },
          { session: transaction },
        );

        return {
          member: {
            userId: target._id.toHexString(),
            name: target.name,
            email: target.email,
            role: input.data.role,
          },
        };
      },
    );

    res.status(201).json(result);
  });

  router.patch('/:orgId/members/:userId', trustedRequest, async (req, res) => {
    const input = changeSchema.safeParse(req.body);

    if (!input.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Provide an admin, assessor or viewer role.',
      );
    }

    const targetUserId = readId(req.params.userId);

    const result = await withMembershipWrite(
      req,
      async ({ orgId, actor, transaction }) => {
        // Scope the target lookup to this organization.
        const target = await db.memberships.findOne(
          { orgId, userId: targetUserId },
          { session: transaction },
        );

        if (!target) {
          throw new AppError(
            404,
            'MEMBERSHIP_NOT_FOUND',
            'Membership not found.',
          );
        }

        if (target.role === 'owner') {
          throw new AppError(
            403,
            'OWNER_PROTECTED',
            'Owner membership cannot be changed.',
          );
        }

        requireRolePermission(actor.role, input.data.role, target.role);

        await db.memberships.updateOne(
          { _id: target._id, orgId },
          {
            $set: { role: input.data.role },
            $inc: { permissionVersion: 1 },
          },
          { session: transaction },
        );

        await db.auditEvents.insertOne(
          {
            _id: new ObjectId(),
            orgId,
            actorUserId: actor.userId,
            targetUserId,
            action: 'membership.role_changed',
            previousRole: target.role,
            role: input.data.role,
            createdAt: new Date(),
          },
          { session: transaction },
        );

        return {
          member: {
            userId: targetUserId.toHexString(),
            role: input.data.role,
          },
        };
      },
    );

    res.json(result);
  });

  return router;
}
