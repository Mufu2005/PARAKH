import { createHash, randomBytes } from 'node:crypto';
import { ObjectId, type ClientSession } from 'mongodb';

import type { Database } from './database.js';
import type { Session, User } from './models.js';

// Sessions expire eight hours after creation.
// Authentication checks this directly instead of waiting for TTL cleanup.
export const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;

// Generate a cryptographically random token.
// The raw token will later be sent only through an HttpOnly cookie.
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

// Accept only the format generated above.
// This limits input before performing a database lookup.
export function isSessionToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

// SHA-256 is suitable here because session tokens are random,
// high-entropy values. Passwords continue to use scrypt.
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// A pure helper makes expiry rules easy to test.
export function isSessionExpired(expiresAt: Date, now = new Date()): boolean {
  const expiry = expiresAt.getTime();

  // Invalid dates must never produce an authenticated session.
  return !Number.isFinite(expiry) || expiry <= now.getTime();
}

export function createSessionService(db: Database) {
  return {
    // An optional MongoDB transaction allows registration to create
    // the user, organization, membership and session atomically.
    async create(
      userId: ObjectId,
      transaction?: ClientSession,
    ): Promise<{ token: string; expiresAt: Date }> {
      const token = generateSessionToken();
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + SESSION_DURATION_MS);

      const session: Session = {
        _id: new ObjectId(),
        userId,
        tokenHash: hashSessionToken(token),
        createdAt,
        expiresAt,
      };

      await db.sessions.insertOne(
        session,
        transaction ? { session: transaction } : {},
      );

      // Only the caller setting the cookie needs the raw token.
      // Do not log this result or return it as an API JSON body.
      return { token, expiresAt };
    },

    async authenticate(token: unknown): Promise<User | null> {
      if (!isSessionToken(token)) {
        return null;
      }

      const session = await db.sessions.findOne({
        tokenHash: hashSessionToken(token),
      });

      if (!session || isSessionExpired(session.expiresAt)) {
        return null;
      }

      // Deleted users must not remain authenticated.
      // This internal User contains passwordHash:
      // API routes must explicitly select safe response fields.
      return db.users.findOne({ _id: session.userId });
    },

    async revoke(token: unknown, transaction?: ClientSession): Promise<void> {
      if (!isSessionToken(token)) {
        return;
      }

      // Deleting a nonexistent session is harmless, making logout
      // safe to repeat.
      await db.sessions.deleteOne(
        { tokenHash: hashSessionToken(token) },
        transaction ? { session: transaction } : {},
      );
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
