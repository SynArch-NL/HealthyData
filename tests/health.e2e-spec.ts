import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { configureTestAuthEnv } from './auth/test-client.helper';

describe('GET /health', () => {
  let app: NestFastifyApplication;

  const databaseService = {
    ping: vi.fn(),
  };

  beforeEach(async () => {
    process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
    process.env.DB_NAME = process.env.DB_NAME ?? 'onedb';
    process.env.DB_USER = process.env.DB_USER ?? 'onedb';
    configureTestAuthEnv();

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot()],
    })
      .overrideProvider(DatabaseService)
      .useValue(databaseService)
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalFilters(new AllExceptionsFilter());

    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
    vi.resetAllMocks();
  });

  it('returns application and database status without credentials', async () => {
    databaseService.ping.mockResolvedValue({
      status: 'ok',
      latencyMs: 4,
      ssl: {
        mode: 'verify-full',
        serverCertificateNotAfter: '2026-10-24T06:00:00.000Z',
        clientCertificateNotAfter: '2026-10-24T05:00:00.000Z',
      },
    });

    const response = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(response.statusCode).toBe(200);
    // Only what HealthResponseDto declares (#130).
    expect(response.json()).toEqual({
      status: 'ok',
      service: 'onedb-epd-api',
      timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      database: {
        status: 'ok',
        latencyMs: 4,
        ssl: {
          mode: 'verify-full',
          serverCertificateNotAfter: '2026-10-24T06:00:00.000Z',
          clientCertificateNotAfter: '2026-10-24T05:00:00.000Z',
        },
      },
      authentication: { mode: 'enforced' },
      tls: { mode: 'off', clientCertificates: 'off', notAfter: null },
    });
  });

  it('returns 503 when the database is unavailable', async () => {
    databaseService.ping.mockRejectedValue(
      new ServiceUnavailableException('Database is unavailable'),
    );

    const response = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(response.statusCode).toBe(503);
    // Only what ErrorResponseDto declares.
    expect(response.json()).toEqual({
      statusCode: 503,
      message: 'Database is unavailable',
      method: 'GET',
      path: '/health',
      timestamp: expect.any(String),
    });
  });
});
