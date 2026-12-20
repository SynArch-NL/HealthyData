import { type AppConfig, parseEnv } from '../src/config/env.schema';

/**
 * The smallest environment that `parseEnv` takes, for a unit test that builds HD's configuration
 * itself: a database that the test never reaches, without TLS to it, plain HTTP and no
 * authentication. Without `NODE_ENV=test` HD runs as production and refuses the other switches
 * (ADR 0011).
 */
export const TEST_ENV = {
  DB_HOST: 'test',
  DB_NAME: 'test',
  DB_USER: 'test',
  DB_SSL_MODE: 'disable',
  NODE_ENV: 'test',
  TLS_MODE: 'off',
  AUTH_DISABLED: 'true',
} as const;

/** HD's configuration from `TEST_ENV` and the settings given, which replace its values. */
export function testConfig(env: Record<string, string> = {}): AppConfig {
  return parseEnv({ ...TEST_ENV, ...env });
}
