// Disposable browser fixture. Never import this file from production code.
import { createServer } from 'vite';
import { ObjectId } from 'mongodb';
import { memoryDatabase } from '../../apps/api/test/support/platform-memory.js';
import { createApp } from '../../apps/api/src/app.js';
import { createAuthRouter } from '../../apps/api/src/auth.js';
import { createOrganizationRouter } from '../../apps/api/src/organizations.js';
import { hashSessionToken } from '../../apps/api/src/sessions.js';
const db = memoryDatabase();
const userId = new ObjectId('222222222222222222222222');
const orgId = new ObjectId('111111111111111111111111');
await db.users.insertOne({
  _id: userId,
  email: 'browser@example.test',
  name: 'Browser User',
  passwordHash: 'unused',
  createdAt: new Date(),
});
await db.organizations.insertOne({
  _id: orgId,
  name: 'Browser Organization',
  createdAt: new Date(),
});
await db.memberships.insertOne({
  _id: new ObjectId(),
  orgId,
  userId,
  role: 'owner',
  permissionVersion: 0,
  createdAt: new Date(),
});
await db.sessions.insertOne({
  _id: new ObjectId(),
  userId,
  tokenHash: hashSessionToken('A'.repeat(43)),
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 3600000),
});
const config = { webOrigin: 'http://127.0.0.1:5173', secureCookies: false };
const server = createApp(
  async () => true,
  createAuthRouter(db, config),
  createOrganizationRouter(db, config),
).listen(3001, '127.0.0.1');
const web = await createServer({ root: 'apps/web' });
await web.listen();
async function close() {
  await web.close();
  server.closeAllConnections();
  server.close();
}
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
