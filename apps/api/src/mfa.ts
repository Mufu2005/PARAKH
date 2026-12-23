import { createCipheriv, createDecipheriv, createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ObjectId, type ClientSession, type Collection } from 'mongodb';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Database } from './database.js';
import type { AuthConfig } from './auth-config.js';
import { readSessionCookie, requireTrustedRequest, setSessionCookie } from './auth-http.js';
import { createSessionService } from './sessions.js';
import { verifyPassword } from './passwords.js';
import { AppError } from './errors.js';

interface Credential {
  _id: ObjectId; encryptedSecret?: string; pendingSecret?: string; pendingExpiresAt?: Date;
  enabledAt?: Date; lastUsedStep: number; recoveryHashes: string[];
}
interface Challenge { _id: string; userId: ObjectId; expiresAt: Date; attempts: number }
interface SecurityEvent { _id: ObjectId; userId: ObjectId; action: string; createdAt: Date }
const key = () => {
  const hex = process.env.PARAKH_MFA_ENCRYPTION_KEY;
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new AppError(503, 'MFA_KEY_REQUIRED', 'Configure the 32-byte MFA encryption key.');
  return Buffer.from(hex, 'hex');
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const codeSchema = z.string().regex(/^\d{6}$/);
const recoverySchema = z.string().regex(/^[0-9a-f]{32}$/i);
const proof = z.union([codeSchema, recoverySchema]);
const body = z.object({ code: proof }).strict();
const passwordBody = z.object({ password: z.string().min(1).max(128) }).strict();
const disableBody = z.object({ password: passwordBody.shape.password, code: proof }).strict();
const challengeBody = z.object({ challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code: proof }).strict();
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes: Buffer) {
  let value = 0, bits = 0, output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { output += alphabet[(value >>> (bits -= 5)) & 31]; }
  }
  if (bits) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
function decodeBase32(input: string) {
  let value = 0, bits = 0; const out: number[] = [];
  for (const char of input) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error('Invalid stored TOTP secret');
    value = (value << 5) | digit; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits -= 8)) & 255); value &= (1 << bits) - 1; }
  }
  return Buffer.from(out);
}
export function totp(secret: string, step = Math.floor(Date.now() / 30000)): string {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[19]! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
}
export function matchingStep(secret: string, code: string, now = Date.now()): number | null {
  if (!codeSchema.safeParse(code).success) return null;
  const step = Math.floor(now / 30000);
  for (const candidate of [step - 1, step, step + 1]) {
    if (candidate < 0) continue;
    if (timingSafeEqual(Buffer.from(totp(secret, candidate)), Buffer.from(code))) return candidate;
  }
  return null;
}
function encrypt(secret: string): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}.${cipher.getAuthTag().toString('hex')}.${ciphertext.toString('hex')}`;
}
function decrypt(value: string) {
  const [iv, tag, data] = value.split('.');
  if (!iv || !tag || !data) throw new Error('Invalid encrypted MFA secret');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8');
}
const invalid = () => new AppError(401, 'INVALID_MFA_CODE', 'The verification code is incorrect or expired.');
export function mfaCollections(db: Database) {
  const database = db.client.db(db.users.dbName);
  return {
    credentials: database.collection<Credential>('mfaCredentials'),
    challenges: database.collection<Challenge>('mfaChallenges'),
    events: database.collection<SecurityEvent>('mfaSecurityEvents'),
  };
}
export async function ensureMfaIndexes(db: Database) {
  const { challenges, events } = mfaCollections(db);
  await Promise.all([
    challenges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    challenges.createIndex({ userId: 1 }),
    events.createIndex({ userId: 1, createdAt: -1 }),
  ]);
}
export async function hasMfa(db: Database, userId: ObjectId) {
  return Boolean(await mfaCollections(db).credentials.findOne({ _id: userId, enabledAt: { $exists: true } }));
}
export async function createMfaChallenge(db: Database, userId: ObjectId) {
  key(); // Fail closed if 2FA is enabled but the encryption key is unavailable.
  const raw = randomBytes(32).toString('base64url');
  const { challenges } = mfaCollections(db);
  await challenges.insertOne({ _id: hash(raw), userId, attempts: 0, expiresAt: new Date(Date.now() + 5 * 60_000) });
  return raw;
}
async function consumeProof(credentials: Collection<Credential>, row: Credential, value: string, session: ClientSession) {
  if (codeSchema.safeParse(value).success) {
    if (!row.encryptedSecret) return false;
    const step = matchingStep(decrypt(row.encryptedSecret), value);
    if (step === null || step <= row.lastUsedStep) return false;
    const result = await credentials.updateOne({ _id: row._id, enabledAt: { $exists: true }, lastUsedStep: { $lt: step } },
      { $set: { lastUsedStep: step } }, { session });
    return result.modifiedCount === 1;
  }
  const digest = hash(value.toLowerCase());
  const used = await credentials.updateOne({ _id: row._id, enabledAt: { $exists: true }, recoveryHashes: digest },
    { $pull: { recoveryHashes: digest } }, { session });
  return used.modifiedCount === 1;
}
const transactionOptions = { readPreference: 'primary' as const, readConcern: { level: 'snapshot' as const }, writeConcern: { w: 'majority' as const } };
export function createMfaRouter(db: Database, config: AuthConfig) {
  const router = Router(), trusted = requireTrustedRequest(config), sessions = createSessionService(db);
  const { credentials, challenges, events } = mfaCollections(db);
  const limit = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });
  const event = (userId: ObjectId, action: string, session?: ClientSession) =>
    events.insertOne({ _id: new ObjectId(), userId, action, createdAt: new Date() }, session ? { session } : {});
  async function signedIn(req: Request) {
    const user = await sessions.authenticate(readSessionCookie(req, config));
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    return user;
  }
  router.get('/mfa', async (req, res) => {
    const user = await signedIn(req);
    const row = await credentials.findOne({ _id: user._id });
    res.json({ enabled: Boolean(row?.enabledAt), recoveryCodesRemaining: row?.enabledAt ? row.recoveryHashes.length : 0 });
  });
  router.post('/mfa/setup', limit, trusted, async (req, res) => {
    const user = await signedIn(req), input = passwordBody.safeParse(req.body);
    if (!input.success) throw new AppError(400, 'VALIDATION_ERROR', 'Enter your current password.');
    if (!await verifyPassword(input.data.password, user.passwordHash)) throw new AppError(401, 'INVALID_CREDENTIALS', 'Password is incorrect.');
    key();
    if (await hasMfa(db, user._id)) throw new AppError(409, 'MFA_ENABLED', '2FA is already enabled.');
    const secret = base32(randomBytes(20));
    await credentials.updateOne({ _id: user._id, enabledAt: { $exists: false } },
      { $set: { pendingSecret: encrypt(secret), pendingExpiresAt: new Date(Date.now() + 10 * 60_000), lastUsedStep: -1, recoveryHashes: [] }, $setOnInsert: { _id: user._id } }, { upsert: true });
    await event(user._id, 'mfa.setup-started');
    const issuer = 'PARAKH', label = encodeURIComponent(`${issuer}:${user.email}`);
    res.json({ secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`, expiresInSeconds: 600 });
  });
  router.post('/mfa/enable', limit, trusted, async (req, res) => {
    const user = await signedIn(req), input = body.safeParse(req.body);
    if (!input.success || !codeSchema.safeParse(input.data.code).success) throw new AppError(400, 'VALIDATION_ERROR', 'Enter a six-digit authenticator code.');
    const row = await credentials.findOne({ _id: user._id, enabledAt: { $exists: false }, pendingExpiresAt: { $gt: new Date() } });
    if (!row?.pendingSecret) throw invalid();
    const pendingSecret = row.pendingSecret;
    const step = matchingStep(decrypt(pendingSecret), input.data.code);
    if (step === null) throw invalid();
    const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(16).toString('hex'));
    const tx = db.client.startSession();
    try {
      const issued = await tx.withTransaction(async () => {
        const updated = await credentials.updateOne({ _id: user._id, enabledAt: { $exists: false }, pendingSecret, pendingExpiresAt: { $gt: new Date() } },
          { $set: { encryptedSecret: pendingSecret, enabledAt: new Date(), lastUsedStep: step, recoveryHashes: recoveryCodes.map(hash) },
            $unset: { pendingSecret: '', pendingExpiresAt: '' } }, { session: tx });
        if (updated.modifiedCount !== 1) throw invalid();
        await db.sessions.deleteMany({ userId: user._id }, { session: tx });
        await event(user._id, 'mfa.enabled', tx);
        return sessions.create(user._id, tx);
      }, transactionOptions);
      if (!issued) throw new Error('MFA enable transaction did not complete');
      setSessionCookie(res, config, issued.token, issued.expiresAt);
      res.json({ recoveryCodes });
    } finally { await tx.endSession(); }
  });
  router.post('/mfa/verify', limit, trusted, async (req, res) => {
    const input = challengeBody.safeParse(req.body);
    if (!input.success) throw new AppError(400, 'VALIDATION_ERROR', 'Enter a valid code and challenge.');
    const tokenHash = hash(input.data.challenge);
    const challenge = await challenges.findOne({ _id: tokenHash, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } });
    if (!challenge) throw invalid();
    const row = await credentials.findOne({ _id: challenge.userId, enabledAt: { $exists: true } });
    if (!row) throw invalid();
    const tx = db.client.startSession();
    try {
      const issued = await tx.withTransaction(async () => {
        const proofValid = await consumeProof(credentials, row, input.data.code, tx);
        if (!proofValid) return null;
        const consumed = await challenges.deleteOne({ _id: tokenHash, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } }, { session: tx });
        if (!consumed.deletedCount) throw invalid();
        await event(challenge.userId, 'mfa.login-verified', tx);
        return sessions.create(challenge.userId, tx);
      }, transactionOptions);
      if (!issued) {
        await challenges.updateOne({ _id: tokenHash }, { $inc: { attempts: 1 } });
        throw invalid();
      }
      setSessionCookie(res, config, issued.token, issued.expiresAt);
      res.json({ verified: true });
    } finally { await tx.endSession(); }
  });
  router.post('/mfa/disable', limit, trusted, async (req, res) => {
    const user = await signedIn(req), input = disableBody.safeParse(req.body);
    if (!input.success) throw new AppError(400, 'VALIDATION_ERROR', 'Enter your password and verification code.');
    if (!await verifyPassword(input.data.password, user.passwordHash)) throw new AppError(401, 'INVALID_CREDENTIALS', 'Password is incorrect.');
    const tx = db.client.startSession();
    try {
      const issued = await tx.withTransaction(async () => {
        const row = await credentials.findOne({ _id: user._id, enabledAt: { $exists: true } }, { session: tx });
        if (!row || !await consumeProof(credentials, row, input.data.code, tx)) throw invalid();
        await credentials.deleteOne({ _id: user._id, enabledAt: { $exists: true } }, { session: tx });
        await challenges.deleteMany({ userId: user._id }, { session: tx });
        await db.sessions.deleteMany({ userId: user._id }, { session: tx });
        await event(user._id, 'mfa.disabled', tx);
        return sessions.create(user._id, tx);
      }, transactionOptions);
      if (!issued) throw new Error('MFA disable transaction did not complete');
      setSessionCookie(res, config, issued.token, issued.expiresAt);
      res.json({ enabled: false });
    } finally { await tx.endSession(); }
  });
  return router;
}
