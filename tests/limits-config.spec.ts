import { describe, expect, it } from 'vitest';

import { createHttpAdapter } from '../src/http-adapter';
import { parseEnv } from '../src/validation/env.schema';

const base = { DB_HOST: 'localhost', DB_NAME: 'onedb', DB_USER: 'onedb', DB_SSL_MODE: 'disable', TLS_MODE: 'off', AUTH_DISABLED: 'true' };
const LIMITS = ['DB_POOL_ACQUIRE_TIMEOUT_MS', 'DB_LOCK_TIMEOUT_MS', 'DB_STATEMENT_TIMEOUT_MS', 'HTTP_REQUEST_TIMEOUT_MS'] as const;

describe('The limits on waiting', () => {
  it('have defaults', () => {
    const config = parseEnv(base);
    expect(Object.fromEntries(LIMITS.map((name) => [name, config[name]]))).toEqual({
      DB_POOL_ACQUIRE_TIMEOUT_MS: 10_000,
      DB_LOCK_TIMEOUT_MS: 60_000,
      DB_STATEMENT_TIMEOUT_MS: 60_000,
      HTTP_REQUEST_TIMEOUT_MS: 60_000,
    });
  });

  it.each(LIMITS)('refuse %s of 0, which would turn the limit off, and more than a day', (name) => {
    expect(() => parseEnv({ ...base, [name]: '0' })).toThrow(name);
    expect(() => parseEnv({ ...base, [name]: String(24 * 60 * 60 * 1000 + 1) })).toThrow(name);
    expect(parseEnv({ ...base, [name]: '250' })[name]).toBe(250);
  });

  it('give Fastify its limit on receiving a request, which it turns off by default', async () => {
    const fastify = createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 1024, HTTP_REQUEST_TIMEOUT_MS: 1234 }).getInstance();
    await fastify.ready();
    try {
      expect(fastify.server.requestTimeout).toBe(1234);
    } finally {
      await fastify.close();
    }
  });
});
