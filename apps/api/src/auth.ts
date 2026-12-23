import { ObjectId } from 'mongodb';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';

import type { AuthConfig } from './auth-config.js';
import {
  clearSessionCookie,
  readSessionCookie,
  requireTrustedRequest,
  setSessionCookie,
} from './auth-http.js';
import type { Database } from './database.js';
import { AppError } from './errors.js';
import type { User } from './models.js';
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  verifyPassword,
} from './passwords.js';
import { createRegistrationRouter } from './registration.js';
import { createSessionService } from './sessions.js';
import {
  createMfaRouter,
  createMfaChallenge,
  hasMfa,
} from './mfa.js';

export const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

const logoutSchema = z.object({}).strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(15).max(128),
  })
  .strict();

function publicUser(user: User) {
  return {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
  };
}

export function createAuthRouter(
  db: Database,
  config: AuthConfig,
): Router {
  const router = Router();
  const sessions = createSessionService(db);
  const trustedRequest = requireTrustedRequest(config);

  router.use(
    rateLimit({
      windowMs: 60 * 1000,
      limit: 120,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (_req, _res, next) => {
        next(
          new AppError(
            429,
            'RATE_LIMITED',
            'Too many requests. Please try again later.',
          ),
        );
      },
    }),
  );

  router.use(createRegistrationRouter(db, config));
  router.use(createMfaRouter(db, config));

  const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(
        new AppError(
          429,
          'RATE_LIMITED',
          'Too many login attempts. Please try again later.',
        ),
      );
    },
  });

  router.post(
    '/login',
    loginLimit,
    trustedRequest,
    async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);

      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Provide a valid email and password.',
        );
      }

      const user = await db.users.findOne({
        email: parsed.data.email,
      });

      const validPassword = await verifyPassword(
        parsed.data.password,
        user?.passwordHash ?? DUMMY_PASSWORD_HASH,
      );

      if (!user || !validPassword) {
        throw new AppError(
          401,
          'INVALID_CREDENTIALS',
          'Email or password is incorrect.',
        );
      }

      if (await hasMfa(db, user._id)) {
        const challenge = await createMfaChallenge(db, user._id);

        res.status(202).json({
          mfaRequired: true,
          challenge,
          expiresInSeconds: 300,
        });
        return;
      }

      const oldToken = readSessionCookie(req, config);
      const transaction = db.client.startSession();

      try {
        const issued = await transaction.withTransaction(
          async () => {
            await sessions.revoke(oldToken, transaction);
            return sessions.create(user._id, transaction);
          },
          {
            readPreference: 'primary',
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
          },
        );

        if (!issued) {
          throw new Error(
            'Login transaction did not complete.',
          );
        }

        setSessionCookie(
          res,
          config,
          issued.token,
          issued.expiresAt,
        );

        res.json({ user: publicUser(user) });
      } finally {
        await transaction.endSession();
      }
    },
  );

  router.get('/me', async (req, res) => {
    const user = await sessions.authenticate(
      readSessionCookie(req, config),
    );

    if (!user) {
      throw new AppError(
        401,
        'UNAUTHENTICATED',
        'Sign in to continue.',
      );
    }

    const memberships = await db.memberships
      .find({ userId: user._id })
      .toArray();

    const organizations = await db.organizations
      .find({
        _id: {
          $in: memberships.map((member) => member.orgId),
        },
      })
      .toArray();

    const names = new Map(
      organizations.map((organization) => [
        organization._id.toHexString(),
        organization.name,
      ]),
    );

    res.json({
      user: publicUser(user),
      organizations: memberships
        .filter((member) =>
          names.has(member.orgId.toHexString()),
        )
        .map((member) => ({
          id: member.orgId.toHexString(),
          name: names.get(member.orgId.toHexString()),
          role: member.role,
        })),
    });
  });

  const passwordLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.post(
    '/password',
    passwordLimit,
    trustedRequest,
    async (req, res) => {
      const parsed = changePasswordSchema.safeParse(
        req.body,
      );

      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Enter your current password and a new passphrase of 15 to 128 characters.',
        );
      }

      const user = await sessions.authenticate(
        readSessionCookie(req, config),
      );

      if (!user) {
        throw new AppError(
          401,
          'UNAUTHENTICATED',
          'Sign in to continue.',
        );
      }

      if (
        !(await verifyPassword(
          parsed.data.currentPassword,
          user.passwordHash,
        ))
      ) {
        throw new AppError(
          401,
          'INVALID_CREDENTIALS',
          'Current password is incorrect.',
        );
      }

      if (
        parsed.data.currentPassword ===
        parsed.data.newPassword
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Choose a different new password.',
        );
      }

      const newHash = await hashPassword(
        parsed.data.newPassword,
      );
      const transaction = db.client.startSession();

      try {
        const issued =
          await transaction.withTransaction(
            async () => {
              const changed = await db.users.updateOne(
                {
                  _id: user._id,
                  passwordHash: user.passwordHash,
                },
                {
                  $set: {
                    passwordHash: newHash,
                  },
                },
                { session: transaction },
              );

              if (changed.modifiedCount !== 1) {
                throw new AppError(
                  409,
                  'PASSWORD_CHANGED',
                  'Your password changed in another session. Sign in again.',
                );
              }

              await db.sessions.deleteMany(
                { userId: user._id },
                { session: transaction },
              );

              await db.client
                .db(db.users.dbName)
                .collection('mfaChallenges')
                .deleteMany(
                  { userId: user._id },
                  { session: transaction },
                );

              await db.client
                .db(db.users.dbName)
                .collection('mfaSecurityEvents')
                .insertOne(
                  {
                    _id: new ObjectId(),
                    userId: user._id,
                    action: 'password.changed',
                    createdAt: new Date(),
                  },
                  { session: transaction },
                );

              return sessions.create(
                user._id,
                transaction,
              );
            },
            {
              readPreference: 'primary',
              readConcern: {
                level: 'snapshot',
              },
              writeConcern: {
                w: 'majority',
              },
            },
          );

        if (!issued) {
          throw new Error(
            'Password change transaction did not complete.',
          );
        }

        setSessionCookie(
          res,
          config,
          issued.token,
          issued.expiresAt,
        );

        res.json({ changed: true });
      } finally {
        await transaction.endSession();
      }
    },
  );

  router.post(
    '/logout',
    trustedRequest,
    async (req, res) => {
      if (!logoutSchema.safeParse(req.body).success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Send an empty JSON object for logout.',
        );
      }

      await sessions.revoke(
        readSessionCookie(req, config),
      );

      clearSessionCookie(res, config);
      res.status(204).end();
    },
  );

  return router;
}