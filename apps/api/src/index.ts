import { readBillingConfig } from './billing-config.js';
import { createBillingRouters } from './billing-routes.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readAuthConfig } from './auth-config.js';
import { createAuthRouter } from './auth.js';
import { createOrganizationRouter } from './organizations.js';

import { createApp } from './app.js';
import { ConfigurationError, readConfig } from './config.js';
import { createDatabase } from './database.js';

// Locate the root .env from either src/index.ts or dist/index.js.
let startupStage = 'loading environment';
const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));

async function start(): Promise<void> {
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  startupStage = 'API configuration';
  const config = readConfig(process.env);

  startupStage = 'authentication configuration';
  const authConfig = readAuthConfig(process.env);

  startupStage = 'billing configuration';
  const billingConfig = readBillingConfig(process.env);

  startupStage = 'MongoDB connection and indexes';
  const database = createDatabase(config.mongodbUri, config.databaseName);

  try {
    await database.connect();
  } catch (error) {
    await database.close();
    throw error;
  }

  startupStage = 'router construction';
  const billing = createBillingRouters(
    database,
    authConfig,
    billingConfig,
  );

  const app = createApp(
    () => database.isReady(),
    createAuthRouter(database, authConfig),
    createOrganizationRouter(database, authConfig),
    billing.router,
    billing.webhook,
  );

  startupStage = 'HTTP listener';
  const server = app.listen(config.port, config.host, () => {
    console.log(
      JSON.stringify({
        level: 'info',
        event: 'api_started',
        host: config.host,
        port: config.port,
      }),
    );
  });

  server.requestTimeout = 15000;
  server.headersTimeout = 10000;

  let shuttingDown = false;

  function shutdown(exitCode = 0): void {
    if (shuttingDown) return;

    shuttingDown = true;

    console.log(
      JSON.stringify({
        level: 'info',
        event: 'shutdown_started',
      }),
    );

    const deadline = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 10000);

    deadline.unref();

    server.close(() => {
      void database
        .close()
        .then(() => {
          clearTimeout(deadline);
          process.exitCode = exitCode;
        })
        .catch(() => {
          clearTimeout(deadline);
          process.exitCode = 1;
        });
    });

    server.closeIdleConnections();
  }

  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'http_listener_failed',
        message: 'Check whether API_HOST and API_PORT can be bound.',
        errorCode: error.code ?? 'UNKNOWN',
      }),
    );

    shutdown(1);
  });

  process.once('SIGINT', () => shutdown());
  process.once('SIGTERM', () => shutdown());
}

start().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'startup_failed',
      stage: startupStage,
      errorType: error instanceof Error ? error.name : 'Unknown',
      errorCode:
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (typeof error.code === 'string' ||
          typeof error.code === 'number')
          ? error.code
          : 'UNKNOWN',
      message:
        error instanceof ConfigurationError
          ? error.message
          : 'Startup failed. Check the reported stage and error code.',
    }),
  );

  process.exitCode = 1;
});