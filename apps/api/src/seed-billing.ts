import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigurationError, readConfig } from './config.js';
import { readBillingConfig } from './billing-config.js';
import { createDatabase } from './database.js';
import { planSchema, seedPlans, validated } from './billing-service.js';
import { AppError } from './errors.js';

// Works from either apps/api/src or apps/api/dist.
const root = fileURLToPath(new URL('../../../', import.meta.url));

async function main(): Promise<void> {
  const envPath = resolve(root, '.env');

  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  // Validate Atlas configuration and sandbox settings.
  const config = readConfig(process.env);
  readBillingConfig(process.env);

  // An optional command-line argument can select another plan file.
  // Relative paths are resolved from PROJECT.
  const planFile = resolve(
    root,
    process.argv[2] ?? 'config/billing-plans.demo.json',
  );

  let input: unknown;

  try {
    const contents = await readFile(planFile, 'utf8');

    // Accommodate a UTF-8 BOM if an editor added one.
    input = JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch {
    throw new ConfigurationError(
      'Unable to read the plan file. Check that ' +
        'config/billing-plans.demo.json exists and contains valid JSON.',
    );
  }

  if (!Array.isArray(input)) {
    throw new ConfigurationError(
      'The billing plan file must contain a JSON array.',
    );
  }

  if (input.length === 0) {
    throw new ConfigurationError(
      'The billing plan file must contain at least one plan.',
    );
  }

  // Validate every record before connecting or writing.
  const plans = input.map((record) => validated(planSchema, record));

  // Catch accidental duplicate versions inside the input file.
  const seen = new Set<string>();

  for (const plan of plans) {
    const key = `${plan.code}:${plan.version}`;

    if (seen.has(key)) {
      throw new ConfigurationError(
        'The plan file contains a duplicate code/version pair.',
      );
    }

    seen.add(key);
  }

  const database = createDatabase(config.mongodbUri, config.databaseName);

  try {
    await database.connect();

    // Existing versions are preserved.
    // Running this script again does not overwrite their prices.
    await seedPlans(database, plans);

    console.log(
      'Demo plan seeding completed. Existing versions were preserved.',
    );

    for (const plan of plans) {
      console.log(`${plan.name} v${plan.version}: available in the database.`);
    }

    console.log(
      'These are proposed FYP sandbox records, not validated market prices.',
    );
  } finally {
    await database.close();
  }
}

main().catch((error: unknown) => {
  // Do not print raw database errors or connection credentials.
  const message =
    error instanceof ConfigurationError || error instanceof AppError
      ? error.message
      : 'Billing seeding failed. Check Atlas connectivity, ' +
        'database permissions and your environment settings.';

  console.error(message);
  process.exitCode = 1;
});
