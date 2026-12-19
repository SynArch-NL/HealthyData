import { HttpStatus } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { createHttpAdapter } from '../src/http-adapter';
import { parseEnv } from '../src/validation/env.schema';

describe('HTTP body limit configuration', () => {
  it('defaults to an eight MiB generic request body limit', () => {
    const config = parseEnv({
      DB_HOST: 'localhost',
      DB_NAME: 'onedb',
      DB_USER: 'onedb',
      DB_SSL_MODE: 'disable',
      NODE_ENV: 'test',
      TLS_MODE: 'off',
      AUTH_DISABLED: 'true',
    });

    expect(config.HTTP_BODY_LIMIT_BYTES).toBe(8 * 1024 * 1024);
  });

  it('accepts a batch-sized body above Fastify defaults when configured', async () => {
    const adapter = createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 8 * 1024 * 1024 });
    const fastify = adapter.getInstance();
    fastify.post('/payload', async (request) => ({
      bytes: Buffer.byteLength(JSON.stringify(request.body)),
    }));
    await fastify.ready();

    try {
      const response = await fastify.inject({
        method: 'POST',
        url: '/payload',
        payload: { items: 'x'.repeat(1_100_000) },
      });

      expect(response.statusCode).toBe(HttpStatus.OK);
    } finally {
      await fastify.close();
    }
  });

  it('answers a request-size error that is not an HttpException with its own status, not a 500', () => {
    const response = {
      statusCode: 0,
      payload: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      send(payload: unknown) {
        this.payload = payload;
      },
    };
    const request = { method: 'POST', url: '/triples/batch' };
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    };

    new AllExceptionsFilter().catch(
      { statusCode: HttpStatus.PAYLOAD_TOO_LARGE, message: 'Request body is too large' },
      host as never,
    );

    expect(response.statusCode).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(response.payload).toMatchObject({
      statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
      message: 'Request body is too large.',
      path: '/triples/batch',
    });
  });
});
