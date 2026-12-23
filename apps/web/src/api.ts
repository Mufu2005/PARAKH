export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  version?: number;
}

export async function api<T>(
  path: string,
  options: ApiOptions = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.version !== undefined)
    headers['If-Match'] = String(options.version);

  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-Parakh-Request'] = '1';
  }

  const request: RequestInit = {
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  };

  if (options.signal) {
    request.signal = options.signal;
  }

  if (method !== 'GET') {
    request.body = JSON.stringify(options.body ?? {});
  }

  // HttpOnly cookies are attached by the browser automatically.
  // Do not attempt to read them or set the Origin header in JavaScript.
  const response = await fetch(`/v1${path}`, request);

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  const data: unknown = contentType.includes('application/json')
    ? await response.json()
    : null;

  if (!response.ok) {
    let message = 'The request failed. Please try again.';

    if (
      typeof data === 'object' &&
      data !== null &&
      'error' in data &&
      typeof data.error === 'object' &&
      data.error !== null &&
      'message' in data.error &&
      typeof data.error.message === 'string'
    ) {
      message = data.error.message;
    }

    throw new ApiError(response.status, message);
  }

  if (data === null) {
    throw new Error('The server returned an unexpected response.');
  }

  return data as T;
}

// Do not display raw network/driver errors or log submitted credentials.
export function errorMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Unable to reach the service. Check your connection and try again.';
}
