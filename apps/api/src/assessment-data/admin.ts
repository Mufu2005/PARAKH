import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { readConfig } from '../config.js';
import {
  installAssessmentData,
  privileges,
  requireAssessmentData,
} from './migration.js';
import { purgeExpiredRun } from './store.js';

const env = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);
const config = readConfig(process.env);
const client = new MongoClient(config.mongodbUri);
try {
  const db = client.db(config.databaseName);
  switch (process.argv[2]) {
    case 'migrate':
      await installAssessmentData(db);
      await requireAssessmentData(db);
      console.log('Assessment collections, validators and indexes verified.');
      break;
    case 'check':
      await requireAssessmentData(db);
      console.log('Assessment data schema ready.');
      break;
    case 'roles':
      for (const role of ['reader', 'writer', 'retention'] as const)
        console.log(
          JSON.stringify(
            {
              role: 'parakh-assessment-' + role,
              privileges: privileges(db.databaseName, role),
              roles: [],
            },
            null,
            2,
          ),
        );
      break;
    case 'retention':
      await requireAssessmentData(db);
      for await (const r of db
        .collection('assessmentRuns')
        .find({
          hold: false,
          purgeAfter: { $type: 'date', $lte: new Date() },
        })) {
        await purgeExpiredRun(
          db,
          {
            orgId: r.orgId.toHexString(),
            projectId: r.projectId.toHexString(),
            assessmentId: r.assessmentId.toHexString(),
            runId: r._id.toHexString(),
          },
          'retention-worker',
        );
      }
      break;
    default:
      throw new Error('Choose migrate, check, roles, or retention.');
  }
} finally {
  await client.close();
}
