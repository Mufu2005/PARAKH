import { ConfigurationError } from './config.js';

export interface AuthConfig {
  webOrigin: string;
  secureCookies: boolean;
}

export function readAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const environment = env.NODE_ENV ?? 'development';

  if (!['development', 'test', 'production'].includes(environment)) {
    throw new ConfigurationError('NODE_ENV is invalid.');
  }

  const secureCookies = environment === 'production';
  const webOrigin =
    env.WEB_ORIGIN ?? (secureCookies ? '' : 'http://127.0.0.1:5173');

  let url: URL;

  try {
    url = new URL(webOrigin);
  } catch {
    throw new ConfigurationError('WEB_ORIGIN must be a valid origin.');
  }

  // Require an exact origin without credentials, path or query.
  if (
    url.origin !== webOrigin ||
    url.username ||
    url.password ||
    !['http:', 'https:'].includes(url.protocol)
  ) {
    throw new ConfigurationError(
      'WEB_ORIGIN must be an HTTP(S) origin without a path.',
    );
  }

  if (secureCookies && url.protocol !== 'https:') {
    throw new ConfigurationError('Production WEB_ORIGIN must use HTTPS.');
  }

  return { webOrigin, secureCookies };
}
