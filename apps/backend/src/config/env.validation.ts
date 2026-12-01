export interface EnvironmentVariables {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  DATABASE_URL: string;
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASSWORD?: string;
  API_PREFIX: string;
  API_VERSION: string;
}

function requiredString(
  config: Record<string, unknown>,
  key: string,
): string {
  const value = config[key];

  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Environment variable ${key} must be a non-empty string`);
  }

  return value.trim();
}

function portNumber(
  config: Record<string, unknown>,
  key: string,
  defaultValue: number,
): number {
  const rawValue = config[key] ?? String(defaultValue);
  const value = Number(rawValue);

  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Environment variable ${key} must be an integer between 1 and 65535`);
  }

  return value;
}

export function validateEnvironment(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const nodeEnv = config.NODE_ENV ?? 'development';

  if (
    nodeEnv !== 'development' &&
    nodeEnv !== 'test' &&
    nodeEnv !== 'production'
  ) {
    throw new Error('NODE_ENV must be development, test, or production');
  }

  const databaseUrl = requiredString(config, 'DATABASE_URL');

  let parsedDatabaseUrl: URL;

  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid MySQL connection URL');
  }

  if (
    parsedDatabaseUrl.protocol !== 'mysql:' ||
    !parsedDatabaseUrl.hostname ||
    !parsedDatabaseUrl.pathname ||
    parsedDatabaseUrl.pathname === '/'
  ) {
    throw new Error('DATABASE_URL must be a valid MySQL connection URL');
  }

  const redisPassword = config.REDIS_PASSWORD;

  if (
    redisPassword !== undefined &&
    typeof redisPassword !== 'string'
  ) {
    throw new Error('REDIS_PASSWORD must be a string');
  }

  return {
    NODE_ENV: nodeEnv,
    PORT: portNumber(config, 'PORT', 3000),
    DATABASE_URL: databaseUrl,
    REDIS_HOST: requiredString(config, 'REDIS_HOST'),
    REDIS_PORT: portNumber(config, 'REDIS_PORT', 6379),
    REDIS_PASSWORD: redisPassword,
    API_PREFIX: requiredString(config, 'API_PREFIX'),
    API_VERSION: requiredString(config, 'API_VERSION'),
  };
}
