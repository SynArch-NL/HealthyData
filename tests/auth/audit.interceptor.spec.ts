import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  InternalServerErrorException,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { auditLog } from '../../src/auth/audit-line';
import { AuditInterceptor, auditCounts } from '../../src/auth/audit.interceptor';
import { ClientAuthGuard } from '../../src/auth/client-auth.guard';
import { ClientAuthenticator, writeRefusalLine } from '../../src/auth/client-authenticator';
import { markCommitted, RequestContextInterceptor } from '../../src/common/request-context';
import { RequireScopes } from '../../src/auth/require-scopes.decorator';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { InvalidValueError } from '../../src/domain/invalid-value.error';
import { APP_CONFIG } from '../../src/config/config.constants';
import { createLogLevels } from '../../src/common/logging/log-levels';
import { parseEnv } from '../../src/config/env.schema';
import { authClientsJson, bearer, TEST_CLIENT } from './test-client.helper';

@Controller('probe')
class ProbeController {
  @RequireScopes('triples:read') @Get(':id') read() {
    return { items: [] };
  }
  @RequireScopes('triples:write') @Post() create() {
    return { tripleId: '7' };
  }
  @RequireScopes('triples:write') @Post('batch') batch() {
    return { mode: 'best-effort', total: 3, succeeded: 2, failed: 1, items: [] };
  }
  @RequireScopes('triples:transaction') @Post('transaction') @HttpCode(200) transaction() {
    return { dryRun: true, deletedCount: 1, insertedCount: 2, expectedStateHash: 'x' };
  }
  @RequireScopes('triples:write') @Post('fail') fail() {
    throw new BadRequestException('invalid');
  }
  // A value that the domain refuses, as a parser does in a controller.
  @RequireScopes('triples:write') @Post('refused-value') refusedValue() {
    throw new InvalidValueError('object.value must not be empty');
  }
  // A write that committed and then failed to answer, as a failed read-back does.
  @RequireScopes('triples:write') @Post('committed') committed() {
    markCommitted();
    throw new InternalServerErrorException('read-back failed');
  }
  // Refuses after the guard, as a route with a scope that depends on the request does.
  @RequireScopes('triples:read') @Get('refused/:id') refused(@Req() request: never) {
    writeRefusalLine(request, 403, { reason: 'missing validation:audit' });
    throw new ForbiddenException('validation:audit scope required');
  }
}

describe('AuditInterceptor', () => {
  let app: NestFastifyApplication | undefined;
  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
    app = undefined;
  });

  async function start(env: Record<string, string> = {}) {
    const config = parseEnv({
      DB_HOST: 'test',
      DB_NAME: 'test',
      DB_USER: 'test',
      DB_SSL_MODE: 'disable',
      NODE_ENV: 'test',
      TLS_MODE: 'off',
      AUTH_CLIENTS: authClientsJson(),
      ...env,
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        ClientAuthenticator,
        { provide: APP_GUARD, useClass: ClientAuthGuard },
        { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const audit = () =>
      lines.mock.calls
        .filter(
          (_, index) => (lines.mock.contexts[index] as { context?: string }).context === 'Audit',
        )
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    const send = (method: 'GET' | 'POST', url: string, headers: Record<string, string> = {}) =>
      app!.inject({ method, url, headers: { authorization: bearer(TEST_CLIENT), ...headers } });
    return { audit, send };
  }

  it('writes one line per write with client, end user, route, status, duration and counts', async () => {
    const { audit, send } = await start();
    await send('POST', '/probe', { 'x-on-behalf-of': 'https://example.test/actor/1' });
    await send('POST', '/probe/batch');
    await send('POST', '/probe/transaction');

    const [create, batch, transaction] = audit();
    expect(audit()).toHaveLength(3);
    expect(create).toEqual({
      event: 'request',
      client: 'hd-test',
      credential: 'bearer',
      onBehalfOf: 'https://example.test/actor/1',
      peer: '127.0.0.1',
      method: 'POST',
      route: '/probe',
      status: 201,
      durationMs: expect.any(Number),
      committed: false,
      inserted: 1,
    });
    expect(batch).toMatchObject({
      route: '/probe/batch',
      status: 201,
      batchSize: 3,
      inserted: 2,
      failed: 1,
    });
    expect(batch).not.toHaveProperty('onBehalfOf');
    expect(transaction).toMatchObject({
      route: '/probe/transaction',
      status: 200,
      inserted: 2,
      deleted: 1,
      dryRun: true,
    });
  });

  it('records the status of a failed write', async () => {
    const { audit, send } = await start();
    expect((await send('POST', '/probe/fail')).statusCode).toBe(400);
    expect(audit()).toEqual([expect.objectContaining({ route: '/probe/fail', status: 400 })]);
  });

  it('records the 400 of a value that the domain refuses, as the response has it', async () => {
    const { audit, send } = await start();
    expect((await send('POST', '/probe/refused-value')).statusCode).toBe(400);
    expect(audit()).toEqual([
      expect.objectContaining({ route: '/probe/refused-value', status: 400, committed: false }),
    ]);
  });

  it('tells a committed write from one that was not, whatever its status', async () => {
    const { audit, send } = await start();
    expect((await send('POST', '/probe/committed')).statusCode).toBe(500);
    expect((await send('POST', '/probe/fail')).statusCode).toBe(400);
    expect(audit()).toEqual([
      expect.objectContaining({ route: '/probe/committed', status: 500, committed: true }),
      expect.objectContaining({ route: '/probe/fail', status: 400, committed: false }),
    ]);
  });

  it.each(['warn', 'error'])(
    "writes the line with LOG_LEVEL=%s, which hides the application's log lines",
    async (level) => {
      const { send } = await start();
      app!.useLogger(createLogLevels(level));
      vi.restoreAllMocks();
      const written: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation(
        (chunk: string | Uint8Array) => (written.push(String(chunk)), true),
      );
      new Logger('Probe').log('an application line that this level hides');
      expect((await send('POST', '/probe')).statusCode).toBe(201);
      // A refusal is an audit line too, written as a warning.
      expect((await app!.inject({ method: 'POST', url: '/probe' })).statusCode).toBe(401);
      vi.restoreAllMocks();
      expect(
        written.some((line) => line.includes('[Audit]') && line.includes('"event":"request"')),
      ).toBe(true);
      expect(
        written.some(
          (line) =>
            line.includes('[Audit]') &&
            line.includes('"event":"refused"') &&
            line.includes('"peer":"127.0.0.1"'),
        ),
      ).toBe(true);
      expect(
        written.some((line) => line.includes('an application line that this level hides')),
      ).toBe(false);
    },
  );

  it('logs reads only with AUDIT_LOG_READS=true, by route pattern', async () => {
    const quiet = await start();
    await quiet.send('GET', '/probe/42?subjectValue=secret');
    expect(quiet.audit()).toEqual([]);
    await app!.close();

    const verbose = await start({ AUDIT_LOG_READS: 'true' });
    await verbose.send('GET', '/probe/42?subjectValue=secret');
    expect(verbose.audit()).toEqual([
      expect.objectContaining({ method: 'GET', route: '/probe/:id', status: 200 }),
    ]);
    expect(verbose.audit()[0]).not.toHaveProperty('inserted');
    // Only a write's line says whether it committed.
    expect(verbose.audit()[0]).not.toHaveProperty('committed');
  });

  it('writes no second line for a request that a handler refused and logged itself', async () => {
    const { audit, send } = await start({ AUDIT_LOG_READS: 'true' });
    const warnings = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);
    expect((await send('GET', '/probe/refused/1')).statusCode).toBe(403);
    expect(audit()).toEqual([]);
    const refusals = warnings.mock.calls
      .filter(
        (_, index) => (warnings.mock.contexts[index] as { context?: string }).context === 'Audit',
      )
      .map(([line]) => JSON.parse(String(line)));
    expect(refusals).toEqual([
      expect.objectContaining({
        event: 'refused',
        status: 403,
        reason: 'missing validation:audit',
        method: 'GET',
        route: '/probe/refused/:id',
      }),
    ]);
  });
});

describe('auditCounts', () => {
  it('reads nothing from other bodies', () => {
    expect(auditCounts(undefined)).toEqual({});
    expect(auditCounts('text')).toEqual({});
    expect(auditCounts({ items: [] })).toEqual({});
    expect(auditCounts({ dryRun: false, deletedCount: 0, insertedCount: 3 })).toEqual({
      inserted: 3,
      deleted: 0,
    });
  });
});
