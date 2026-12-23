import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';
import { readConfig } from '../config.js';
import { requireAssessmentData } from '../assessment-data/migration.js';
import { ArtifactService } from '../mock-assessment/tools.js';
import { LocalAssessmentQueue, LocalAssessmentWorker } from './worker.js';
import { jobs } from './service.js';
const root = new URL('../../../../', import.meta.url);
const env = fileURLToPath(new URL('.env', root));
if (existsSync(env)) process.loadEnvFile(env);
const config = readConfig(process.env);
if (!/^[a-f0-9]{64}$/i.test(process.env.PARAKH_RUNNER_ENCRYPTION_KEY ?? ''))
  throw new Error('PARAKH_RUNNER_ENCRYPTION_KEY must be 32 bytes of hex');
const redis = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
if (!['redis:', 'rediss:'].includes(redis.protocol)) throw new Error('Invalid Redis URL');
const connection = { host: redis.hostname, port: Number(redis.port || 6379), db: Number(redis.pathname.slice(1) || 0),
  username: decodeURIComponent(redis.username) || 'default', password: decodeURIComponent(redis.password),
  ...(redis.protocol === 'rediss:' ? { tls: {} } : {}) };
const client = new MongoClient(config.mongodbUri), db = client.db(config.databaseName);
try {
  await requireAssessmentData(db);
  await jobs(db).createIndex({ state: 1, availableAt: 1 });
  await jobs(db).createIndex({ state: 1, leaseUntil: 1 });
  await db.collection('localRunnerTickets').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('localRunnerRegistrations').createIndex({ orgId: 1, runnerId: 1 }, { unique: true });
  const queue = new LocalAssessmentQueue(db, connection);
  const worker = new LocalAssessmentWorker(db,
    new ArtifactService(process.env.LOCAL_ARTIFACT_DIR ?? fileURLToPath(new URL('.private/local-artifacts/', root)))).listen(connection);
  worker.on('error', () => console.error('Local worker connection error'));
  let stopping = false;
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stopping = true; });
  try {
    while (!stopping) {
      try { await queue.dispatch(); } catch { console.error('Local dispatch unavailable. Retrying.'); }
      await delay(500);
    }
  } finally { await worker.close(); await queue.close(); }
} finally { await client.close(); }
