// Defines the configuration needed by the API.
export interface ApiConfig {
  host: string;
  port: number;
  mongodbUri: string;
  databaseName: string;
}

// A separate error type lets us safely report configuration problems.
export class ConfigurationError extends Error {}

// Read and validate environment variables.
// Error messages never include the database connection string.
export function readConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const host = env.API_HOST?.trim() || '127.0.0.1';
  const port = Number(env.API_PORT ?? 3001);
  const mongodbUri = env.MONGODB_URI?.trim();
  const databaseName = env.MONGODB_DATABASE?.trim() || 'parakh';

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigurationError(
      'API_PORT must be an integer between 1 and 65535.',
    );
  }

  if (!mongodbUri || !/^mongodb(?:\+srv)?:\/\//.test(mongodbUri)) {
    throw new ConfigurationError(
      'MONGODB_URI must contain a MongoDB connection URI.',
    );
  }

  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(databaseName)) {
    throw new ConfigurationError(
      'MONGODB_DATABASE must contain only letters, numbers, underscores, or hyphens.',
    );
  }

  return {
    host,
    port,
    mongodbUri,
    databaseName,
  };
}
