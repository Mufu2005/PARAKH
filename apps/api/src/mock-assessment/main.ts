import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';
import { readConfig } from '../config.js';
import { requireAssessmentData } from '../assessment-data/migration.js';
import { AssessmentWorker, AssessmentQueue } from './worker.js';
import { ArtifactService } from './tools.js';
import { jobs } from './service.js';

const root = new URL('../../../../', import.meta.url);
const env = fileURLToPath(new URL('.env', root));

if (existsSync(env)) process.loadEnvFile(env);

const config = readConfig(process.env);
const redis = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');

if (!['redis:', 'rediss:'].includes(redis.protocol))
  throw new Error('Invalid Redis URL');

const connection = {
  host: redis.hostname,
  port: Number(redis.port || 6379),
  db: Number(redis.pathname.slice(1) || 0),
  username: decodeURIComponent(redis.username) || 'default',
  password: decodeURIComponent(redis.password),
  ...(redis.protocol === 'rediss:' ? { tls: {} } : {}),
};

const client = new MongoClient(config.mongodbUri);
const db = client.db(config.databaseName);

try {
  await requireAssessmentData(db);

  await jobs(db).createIndex({ state: 1, availableAt: 1 });
  await jobs(db).createIndex({ state: 1, leaseUntil: 1 });

  const queue = new AssessmentQueue(db, connection);

  const worker = new AssessmentWorker(
    db,
    new ArtifactService(
      process.env.MOCK_ARTIFACT_DIR ??
        fileURLToPath(new URL('.private/mock-artifacts/', root)),
    ),
  ).listen(connection);

  worker.on('error', () => console.error('Mock worker connection error'));

  let stopping = false;

  for (const sig of ['SIGTERM', 'SIGINT'])
    process.once(sig, () => {
      stopping = true;
    });

  try {
    while (!stopping) {
      try {
        await queue.dispatch();
      } catch {
        console.error('Mock dispatch unavailable. Retrying.');
      }

      await delay(500);
    }
  } finally {
    await worker.close();
    await queue.close();
  }
} finally {
  await client.close();
}