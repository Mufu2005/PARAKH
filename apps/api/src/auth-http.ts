import { parseCookie } from 'cookie';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';

import type { AuthConfig } from './auth-config.js';
import { AppError } from './errors.js';
import { isSessionToken } from './sessions.js';

export function sessionCookieName(config: AuthConfig): string {
  return config.secureCookies ? '__Host-parakh_session' : 'parakh_session';
}

function cookieOptions(config: AuthConfig): CookieOptions {
  return {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'strict',
    path: '/',
  };
}

// Read only our cookie and reject malformed token values.
// Never log the Cookie header or return it in an API response.
export function readSessionCookie(
  req: Request,
  config: AuthConfig,
): string | undefined {
  const cookies = parseCookie(req.headers.cookie ?? '');
  const token = cookies[sessionCookieName(config)];

  return isSessionToken(token) ? token : undefined;
}

export function setSessionCookie(
  res: Response,
  config: AuthConfig,
  token: string,
  expiresAt: Date,
): void {
  res.cookie(sessionCookieName(config), token, {
    ...cookieOptions(config),
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: Response, config: AuthConfig): void {
  // The name and path must match the original cookie.
  res.clearCookie(sessionCookieName(config), cookieOptions(config));
}

// Apply to login, logout and future state-changing endpoints.
export function requireTrustedRequest(config: AuthConfig): RequestHandler {
  return (req, _res, next) => {
    if (
      req.get('origin') !== config.webOrigin ||
      req.get('x-parakh-request') !== '1'
    ) {
      next(
        new AppError(
          403,
          'REQUEST_REJECTED',
          'The request origin or security header is not allowed.',
        ),
      );
      return;
    }

    if (!req.is('application/json')) {
      next(
        new AppError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Send the request as application/json.',
        ),
      );
      return;
    }

    next();
  };
}
