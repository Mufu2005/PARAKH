import type { ErrorRequestHandler, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { PasswordBusyError } from './passwords.js';
import { writeLog, type LogWriter } from './logger.js';

// Use this class only for errors whose message is safe for users.
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

// Attach a server-generated ID and log when the response finishes.
export function requestContext(log: LogWriter = writeLog): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();

    // Do not trust a request ID supplied by the caller.
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('Cache-Control', 'no-store');

    res.once('finish', () => {
      log('info', 'request_completed', {
        requestId,
        method: req.method,
        statusCode: res.statusCode,
        durationMs: Math.round(performance.now() - started),
      });
    });

    next();
  };
}

// Safely read the type field supplied by Express's JSON parser.
function parserErrorType(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    typeof error.type === 'string'
  ) {
    return error.type;
  }

  return undefined;
}

// This must be registered after all application routes.
export function errorHandler(log: LogWriter = writeLog): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred. Please try again.';

    if (error instanceof AppError) {
      status = error.status;
      code = error.code;
      message = error.message;
    } else if (error instanceof PasswordBusyError) {
      status = 503;
      code = 'AUTH_BUSY';
      message = 'Authentication is busy. Please try again.';
      res.setHeader('Retry-After', '1');
    } else {
      switch (parserErrorType(error)) {
        case 'entity.parse.failed':
          status = 400;
          code = 'INVALID_JSON';
          message = 'The request body must contain valid JSON.';
          break;

        case 'entity.too.large':
          status = 413;
          code = 'BODY_TOO_LARGE';
          message = 'The request body exceeds the allowed size.';
          break;

        case 'charset.unsupported':
        case 'encoding.unsupported':
          status = 415;
          code = 'UNSUPPORTED_ENCODING';
          message = 'The request body encoding is not supported.';
          break;
      }
    }

    const requestId = res.locals.requestId as string;

    // Do not log the raw error: database errors may contain secrets.
    if (status >= 500) {
      log('error', 'request_failed', {
        requestId,
        statusCode: status,
        code,
      });
    }

    res.status(status).json({
      error: {
        code,
        message,
        requestId,
      },
    });
  };
}
