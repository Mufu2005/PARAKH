import express, { type Router } from 'express';
import type { HealthResponse } from '@parakh/contracts';

import { AppError, errorHandler, requestContext } from './errors.js';

export function createApp(
  checkReadiness: () => Promise<boolean> = async () => false,
  authRouter?: Router,
  organizationRouter?: Router,
  billingRouter?: Router,
  billingWebhook?: Router,
) {
  const app = express();

  app.disable('x-powered-by');
  app.use(requestContext());

  // Preserve original webhook bytes for signature verification.
  if (billingWebhook) {
    app.use('/v1/billing/webhooks', billingWebhook);
  }

  app.use(
    express.json({
      limit: '16kb',
      strict: true,
      inflate: false,
    }),
  );

  app.get('/health', (_req, res) => {
    const health: HealthResponse = {
      schemaVersion: '1.0',
      service: 'api',
      status: 'ok',
      capabilities: [],
    };

    res.json(health);
  });

  app.get('/ready', async (_req, res) => {
    let ready: boolean;

    try {
      ready = await checkReadiness();
    } catch {
      ready = false;
    }

    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'unavailable',
    });
  });

  if (authRouter) {
    app.use('/v1/auth', authRouter);
  }

  if (organizationRouter) {
    app.use('/v1/organizations', organizationRouter);
  }

  if (billingRouter) {
    app.use('/v1/billing', billingRouter);
  }

  app.use((_req, _res, next) => {
    next(
      new AppError(404, 'NOT_FOUND', 'The requested endpoint was not found.'),
    );
  });

  app.use(errorHandler());

  return app;
}
