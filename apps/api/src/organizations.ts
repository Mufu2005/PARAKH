import { createPlatformRouter } from './platform.js';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createMembershipRouter } from './membership-routes.js';
import { createLocalAssessmentRouter } from './local-assessment/routes.js';

import type { AuthConfig } from './auth-config.js';
import { readSessionCookie } from './auth-http.js';
import {
  authorizeOrganization,
  type OrganizationPermission,
} from './authorization.js';
import type { Database } from './database.js';
import { AppError } from './errors.js';
import { createSessionService } from './sessions.js';

export function createOrganizationRouter(
  db: Database,
  config: AuthConfig,
): Router {
  const router = Router();
  const sessions = createSessionService(db);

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

  // Authenticate first, then check current organization membership.
  // Never take the acting user's ID or role from the request body.
  async function requireAccess(
    req: Request,
    permission: OrganizationPermission,
  ) {
    const user = await sessions.authenticate(readSessionCookie(req, config));

    if (!user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }

    return authorizeOrganization(
      user._id,
      req.params.orgId,
      permission,
      (filter) => db.memberships.findOne(filter),
    );
  }

  router.use(createPlatformRouter(db, config));
  router.use(createLocalAssessmentRouter(db, config));

  router.get('/:orgId', async (req, res) => {
    const { orgId, membership } = await requireAccess(req, 'organization:read');

    const organization = await db.organizations.findOne({
      _id: orgId,
    });

    if (!organization) {
      throw new AppError(
        404,
        'ORGANIZATION_NOT_FOUND',
        'Organization not found.',
      );
    }

    res.json({
      organization: {
        id: organization._id.toHexString(),
        name: organization.name,
        role: membership.role,
      },
    });
  });

  router.get('/:orgId/members', async (req, res) => {
    const { orgId } = await requireAccess(req, 'members:read');

    const organization = await db.organizations.findOne({
      _id: orgId,
    });

    if (!organization) {
      throw new AppError(
        404,
        'ORGANIZATION_NOT_FOUND',
        'Organization not found.',
      );
    }

    // Fetch one extra record to detect whether the list is truncated.
    // Pagination can be added when the initial platform needs it.
    const found = await db.memberships
      .find({ orgId })
      .sort({ _id: 1 })
      .limit(101)
      .toArray();

    const memberships = found.slice(0, 100);

    const users = await db.users
      .find(
        {
          _id: {
            $in: memberships.map((member) => member.userId),
          },
        },
        {
          // Do not even retrieve password hashes for this response.
          projection: { _id: 1, name: 1, email: 1 },
        },
      )
      .toArray();

    const usersById = new Map(
      users.map((user) => [user._id.toHexString(), user]),
    );

    res.json({
      members: memberships.map((member) => {
        const user = usersById.get(member.userId.toHexString());

        return {
          userId: member.userId.toHexString(),
          name: user?.name ?? 'Unavailable user',
          email: user?.email ?? null,
          role: member.role,
        };
      }),
      truncated: found.length > 100,
    });
  });
  router.use(createMembershipRouter(db, config));
  return router;
}