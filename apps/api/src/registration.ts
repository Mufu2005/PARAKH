import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { MongoServerError, ObjectId } from 'mongodb';
import { z } from 'zod';

import type { AuthConfig } from './auth-config.js';
import type { Database } from './database.js';
import { AppError } from './errors.js';
import { hashPassword } from './passwords.js';
import { createSessionService } from './sessions.js';

// Strict validation rejects unexpected fields such as role or userId.
// Callers cannot choose their own identifiers or privileges.
export const registrationSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(15).max(128),

    // Missing, null, empty and whitespace-only values mean:
    // create an account without creating an organization.
    organizationName: z.preprocess((value) => {
      if (value === null || value === undefined) {
        return undefined;
      }

      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed === '' ? undefined : trimmed;
      }

      // Leave invalid types unchanged so validation rejects them.
      return value;
    }, z.string().min(2).max(100).optional()),
  })
  .strict();

export function createRegistrationRouter(
  db: Database,
  config: AuthConfig,
): Router {
  const router = Router();
  const sessions = createSessionService(db);

  // Local, per-process protection. Distributed deployment will need
  // a shared rate-limit store.
  const registrationLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(
        new AppError(
          429,
          'RATE_LIMITED',
          'Too many attempts. Please try again later.',
        ),
      );
    },
  });

  router.post(
    '/register',
    registrationLimit,

    // Browser request protection. The frontend uses a same-origin
    // Vite proxy; no permissive CORS configuration is needed.
    (req, _res, next) => {
      if (
        req.get('origin') !== config.webOrigin ||
        req.get('x-parakh-request') !== '1'
      ) {
        next(
          new AppError(
            403,
            'REQUEST_REJECTED',
            'The request origin or security header is not allowed.',
          ),
        );
        return;
      }

      if (!req.is('application/json')) {
        next(
          new AppError(
            415,
            'UNSUPPORTED_MEDIA_TYPE',
            'Send the request as application/json.',
          ),
        );
        return;
      }

      next();
    },

    async (req, res) => {
      const parsed = registrationSchema.safeParse(req.body);

      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Provide a valid name, email and a password of 15–128 characters. If provided, the organization name must contain 2–100 characters.',
        );
      }

      const input = parsed.data;

      // Expensive hashing happens before opening the transaction.
      const passwordHash = await hashPassword(input.password);
      const userId = new ObjectId();
      const createdAt = new Date();

      // Allocate an organization ID only when a name was provided.
      const orgId = input.organizationName ? new ObjectId() : null;

      const transaction = db.client.startSession();

      try {
        const issuedSession = await transaction.withTransaction(
          async () => {
            // Operations within a transaction must run sequentially.
            // Every registration creates a user.
            await db.users.insertOne(
              {
                _id: userId,
                email: input.email,
                name: input.name,
                passwordHash,
                createdAt,
              },
              { session: transaction },
            );

            // Account-only registration skips both inserts.
            // A name creates a NEW organization; it does not join
            // an existing organization with the same name.
            if (orgId && input.organizationName) {
              await db.organizations.insertOne(
                {
                  _id: orgId,
                  name: input.organizationName,
                  createdAt,
                },
                { session: transaction },
              );

              // Owner applies only to this newly created organization.
              await db.memberships.insertOne(
                {
                  _id: new ObjectId(),
                  orgId,
                  userId,
                  role: 'owner',
                  permissionVersion: 0,
                  createdAt,
                },
                { session: transaction },
              );
            }

            // Both registration paths create a signed-in session.
            // A failure rolls back all writes in this transaction.
            return sessions.create(userId, transaction);
          },
          {
            readPreference: 'primary',
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
          },
        );

        if (!issuedSession) {
          throw new Error('Registration transaction did not complete.');
        }

        // Set the cookie only after the transaction commits.
        // __Host- cookies require HTTPS, Path=/ and no Domain.
        const cookieName = config.secureCookies
          ? '__Host-parakh_session'
          : 'parakh_session';

        res.cookie(cookieName, issuedSession.token, {
          httpOnly: true,
          secure: config.secureCookies,
          sameSite: 'strict',
          path: '/',
          expires: issuedSession.expiresAt,
        });

        // Explicitly select public fields.
        // Never serialize the stored user or session directly.
        res.status(201).json({
          user: {
            id: userId.toHexString(),
            name: input.name,
            email: input.email,
          },
          organization:
            orgId && input.organizationName
              ? {
                  id: orgId.toHexString(),
                  name: input.organizationName,
                  role: 'owner',
                }
              : null,
        });
      } catch (error: unknown) {
        // The unique email index also protects against simultaneous
        // attempts to register the same normalized address.
        if (error instanceof MongoServerError && error.code === 11000) {
          throw new AppError(
            409,
            'ACCOUNT_CONFLICT',
            'An account could not be created with those details.',
          );
        }

        throw error;
      } finally {
        await transaction.endSession();
      }
    },
  );

  return router;
}
