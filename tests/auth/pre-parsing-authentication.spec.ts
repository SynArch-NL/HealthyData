import { Body, Controller, Get, HttpCode, Logger, Param, Post, Req } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { auditLog } from '../../src/auth/audit-line';
import { AuditInterceptor } from '../../src/auth/audit.interceptor';
import { ClientAuthGuard } from '../../src/auth/client-auth.guard';
import { ClientAuthenticator } from '../../src/auth/client-authenticator';
import {
  PreParsingAuthentication,
  PUBLIC_ROUTES,
  isPublicRoute,
} from '../../src/auth/pre-parsing-authentication';
import { Public } from '../../src/auth/public.decorator';
import { currentRequestClient, RequestContextInterceptor } from '../../src/auth/request-context';
import { RequireScopes } from '../../src/auth/require-scopes.decorator';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { createHttpAdapter } from '../../src/http-adapter';
import { APP_CONFIG } from '../../src/infrastructure/db/database.constants';
import { parseEnv } from '../../src/validation/env.schema';
import { generateSecret } from '../../src/auth/client-credentials';
import { authClientsJson, bearer, TEST_CLIENT, type TestClient } from './test-client.helper';

@Controller()
class ProbeController {
  @Public() @Get('health') health() {
    return { ok: true };
  }
  @RequireScopes('triples:read') @Get('read') read() {
    return { onBehalfOf: currentRequestClient()?.onBehalfOf ?? null };
  }
  @RequireScopes('triples:read') @Get('read/:id') readOne(@Param('id') id: string) {
    return { length: id.length };
  }
  @RequireScopes('triples:write') @Post('write') @HttpCode(200) write(@Body() body: unknown) {
    return { body };
  }
  @RequireScopes('triples:transaction') @Post('transaction') @HttpCode(200) transaction(
    @Body() body: unknown,
  ) {
    return { body };
  }
  // Answers only after its caller has hung up, as a slow write whose caller gave up.
  @RequireScopes('triples:write') @Post('after-hang-up') @HttpCode(200) async afterHangUp(
    @Req() request: {
      raw: { socket: { destroyed: boolean; once: (event: string, listener: () => void) => void } };
    },
  ) {
    if (!request.raw.socket.destroyed)
      await new Promise<void>((resolve) => request.raw.socket.once('close', resolve));
    return { done: true };
  }
}

describe('authentication before the body is parsed', () => {
  let app: NestFastifyApplication | undefined;
  let parsed = 0;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(
    env: Record<string, string> = {},
    { preParsing = true, adapter = new FastifyAdapter() } = {},
  ): Promise<NestFastifyApplication> {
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
        ...(preParsing ? [PreParsingAuthentication] : []),
        { provide: APP_GUARD, useClass: ClientAuthGuard },
        { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(adapter);
    app.useGlobalFilters(new AllExceptionsFilter());
    parsed = 0;
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('preParsing', async () => {
        parsed += 1;
      });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  const send = (
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string> = {},
    payload?: string,
  ) =>
    app!.inject({
      method,
      url,
      headers: {
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      ...(payload !== undefined ? { payload } : {}),
    });
  const withoutTimestamp = (body: string) => {
    const { timestamp, ...rest } = JSON.parse(body) as Record<string, unknown>;
    expect(typeof timestamp).toBe('string');
    return rest;
  };

  it('lets an authenticated request with a route parameter longer than 100 characters reach its route', async () => {
    // Fastify 5's router refuses a parameter above maxParamLength (default 100) with a 414, which
    // frameworkErrors answers with HD's 401 or payload; HD's adapter raises the limit, so an
    // authenticated request reaches its route.
    await start({}, { adapter: createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 1024 }) });
    const id = 'a'.repeat(4096);
    const anonymous = await send('GET', `/read/${id}`);
    expect(anonymous.statusCode).toBe(401);
    expect(withoutTimestamp(anonymous.body)).toMatchObject({
      statusCode: 401,
      message: 'Authentication required',
    });
    const authenticated = await send('GET', `/read/${id}`, { authorization: bearer(TEST_CLIENT) });
    expect([authenticated.statusCode, authenticated.json()]).toEqual([200, { length: 4096 }]);
  });

  it("answers a path the router cannot decode as any other request: the 401, or HD's payload and a log line", async () => {
    // Fastify's router refuses an invalid percent-encoding before any hook; frameworkErrors hands it to HD.
    await start({}, { adapter: createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 1024 }) });
    const warnings = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const lines = (context: string) =>
      warnings.mock.calls
        .filter(
          (_, index) => (warnings.mock.contexts[index] as { context?: string }).context === context,
        )
        .map(([line]) => String(line));
    // The refusal is an audit line, on the audit channel.
    const audit = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);

    const anonymous = await send('GET', '/read/%zz');
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers['www-authenticate']).toBe('Bearer');
    expect(withoutTimestamp(anonymous.body)).toEqual({
      statusCode: 401,
      message: 'Authentication required',
      method: 'GET',
      path: '/read/%zz',
    });
    expect(audit.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      expect.objectContaining({
        event: 'refused',
        status: 401,
        reason: 'missing',
        peer: '127.0.0.1',
      }),
    ]);

    const authenticated = await send('GET', '/read/%zz', { authorization: bearer(TEST_CLIENT) });
    expect(authenticated.statusCode).toBe(400);
    // The status text, not Fastify's message, which quotes the caller's path.
    expect(withoutTimestamp(authenticated.body)).toEqual({
      statusCode: 400,
      message: 'Bad Request',
      method: 'GET',
      path: '/read/%zz',
    });
    expect(lines('AllExceptionsFilter')).toEqual([
      'Refused request 400 on GET /read/%zz: FST_ERR_BAD_URL',
    ]);
    vi.restoreAllMocks();
  });

  it('answers broken JSON without credentials with the 401, without parsing it', async () => {
    await start();
    for (const headers of [
      {},
      { authorization: 'Bearer hd-test.wrong' },
      { authorization: 'Bearer nobody.secret' },
      { authorization: 'Basic x' },
    ]) {
      const response = await send('POST', '/write', headers, '{broken');
      expect(response.statusCode, JSON.stringify(headers)).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(withoutTimestamp(response.body)).toEqual({
        statusCode: 401,
        message: 'Authentication required',
        method: 'POST',
        path: '/write',
      });
    }
    expect(parsed).toBe(0);

    const authenticated = await send(
      'POST',
      '/write',
      { authorization: bearer(TEST_CLIENT) },
      '{broken',
    );
    expect(authenticated.statusCode).toBe(400);
    expect(parsed).toBe(1);
  });

  it("gives the same 401 body as the guard's", async () => {
    // Without the hook, the guard answers.
    await start({}, { preParsing: false });
    const fromGuard = await send('GET', '/read');
    await app!.close();

    await start();
    const fromHook = await send('GET', '/read');
    for (const response of [fromGuard, fromHook]) {
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    }
    expect(withoutTimestamp(fromHook.body)).toEqual(withoutTimestamp(fromGuard.body));
  });

  it('keeps public routes open and unknown routes closed', async () => {
    await start();
    expect((await send('GET', '/health')).statusCode).toBe(200);
    expect((await send('GET', '/nowhere')).statusCode).toBe(401);
    expect((await send('GET', '/nowhere', { authorization: bearer(TEST_CLIENT) })).statusCode).toBe(
      404,
    );
    expect(
      isPublicRoute('/health') &&
        isPublicRoute('/docs') &&
        isPublicRoute('/docs/openapi.json') &&
        isPublicRoute('/docs/static/*'),
    ).toBe(true);
    expect(
      isPublicRoute(undefined) || isPublicRoute('/documents') || isPublicRoute('/triples'),
    ).toBe(false);
    expect(PUBLIC_ROUTES).toEqual(['/health']);
  });

  it('refuses the removed x-triple-mutation-token alone without parsing the body, and lets AUTH_DISABLED through', async () => {
    await start();
    for (const payload of ['{broken', '{}']) {
      const response = await send(
        'POST',
        '/transaction',
        { 'x-triple-mutation-token': 'x'.repeat(40) },
        payload,
      );
      expect(response.statusCode, payload).toBe(401);
      expect(withoutTimestamp(response.body)).toEqual({
        statusCode: 401,
        message: 'Authentication required',
        method: 'POST',
        path: '/transaction',
      });
    }
    expect(parsed).toBe(0);
    await app!.close();

    await start({ AUTH_DISABLED: 'true' });
    expect((await send('POST', '/write', {}, '{broken')).statusCode).toBe(400);
    expect(
      (await send('POST', '/write', { authorization: 'Bearer hd-test.wrong' }, '{}')).statusCode,
    ).toBe(401);
  });

  it('decodes x-on-behalf-of as UTF-8 over a real socket', async () => {
    await start();
    await app!.listen(0, '127.0.0.1');
    const { port } = app!.getHttpServer().address() as AddressInfo;
    const get = (onBehalfOf: Buffer) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        // Node's client writes a header string as Latin-1, one byte per character: the bytes go out as given.
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: '/read',
            headers: {
              authorization: bearer(TEST_CLIENT),
              'x-on-behalf-of': onBehalfOf.toString('latin1'),
            },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
              body += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on('error', reject);
        req.end();
      });

    const actor = 'urn:user:Jäne Døe €';
    expect(await get(Buffer.from(actor, 'utf8'))).toEqual({
      status: 200,
      body: JSON.stringify({ onBehalfOf: actor }),
    });
    // Latin-1 é is no UTF-8; U+0085 (C2 85) is a C1 control.
    for (const bytes of [
      Buffer.from([0x4a, 0xe9]),
      Buffer.from('next\u0085line', 'utf8'),
      Buffer.from('ä'.repeat(257), 'utf8'),
    ]) {
      const response = await get(bytes);
      expect(response.status, bytes.toString('hex')).toBe(400);
      expect(JSON.parse(response.body).message).toBe(
        'x-on-behalf-of must be at most 256 printable characters',
      );
    }
  });
});

describe('the audit line of a write that fails before the guard', () => {
  let app: NestFastifyApplication | undefined;
  const reader: TestClient = { id: 'reader', secret: generateSecret(), scopes: ['triples:read'] };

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
      AUTH_CLIENTS: authClientsJson([TEST_CLIENT, reader]),
      ...env,
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        ClientAuthenticator,
        PreParsingAuthentication,
        { provide: APP_GUARD, useClass: ClientAuthGuard },
        { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    }).compile();
    // The smallest body limit HD allows, so a 413 is cheap to provoke.
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 1024 }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const info = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);
    const lines = (spy: typeof info) =>
      spy.mock.calls
        .filter(
          (_, index) => (spy.mock.contexts[index] as { context?: string }).context === 'Audit',
        )
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    return { requests: () => lines(info), refusals: () => lines(warn as unknown as typeof info) };
  }

  const post = (url: string, headers: Record<string, string>, payload: string) =>
    app!.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json', ...headers },
      payload,
    });

  it('writes exactly one line for a body Fastify cannot parse (400), with the client and end user', async () => {
    const { requests } = await start();
    expect(
      (
        await post(
          '/write',
          { authorization: bearer(TEST_CLIENT), 'x-on-behalf-of': 'urn:user:7' },
          '{broken',
        )
      ).statusCode,
    ).toBe(400);
    expect(requests()).toEqual([
      {
        event: 'request',
        client: 'hd-test',
        credential: 'bearer',
        onBehalfOf: 'urn:user:7',
        peer: '127.0.0.1',
        method: 'POST',
        route: '/write',
        status: 400,
        durationMs: expect.any(Number),
        committed: false,
      },
    ]);
  });

  it('writes exactly one line for a body above the limit (413)', async () => {
    const { requests } = await start();
    const response = await post(
      '/write',
      { authorization: bearer(TEST_CLIENT) },
      JSON.stringify({ data: 'x'.repeat(2000) }),
    );
    expect(response.statusCode).toBe(413);
    expect(requests()).toEqual([
      expect.objectContaining({
        event: 'request',
        client: 'hd-test',
        route: '/write',
        status: 413,
      }),
    ]);
  });

  it('writes exactly one line for a normal write, and none twice for a refusal', async () => {
    const { requests, refusals } = await start();
    expect(
      (await post('/write', { authorization: bearer(TEST_CLIENT) }, '{"a":1}')).statusCode,
    ).toBe(200);
    expect(requests()).toEqual([
      expect.objectContaining({ client: 'hd-test', route: '/write', status: 200 }),
    ]);

    // Refused by the guard: the refusal is the request's line.
    expect((await post('/write', { authorization: bearer(reader) }, '{"a":1}')).statusCode).toBe(
      403,
    );
    // Refused by the hook: no client, no request line.
    expect((await post('/write', {}, '{broken')).statusCode).toBe(401);
    expect(requests()).toHaveLength(1);
    expect(refusals().map((line) => line.status)).toEqual([403, 401]);
  });

  it('names the peer of a caller that hung up before its line was written', async () => {
    const { requests } = await start();
    await app!.listen(0, '127.0.0.1');
    const port = (app!.getHttpServer().address() as AddressInfo).port;
    await new Promise<void>((resolve) => {
      const request = httpRequest({
        agent: false,
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/after-hang-up',
        headers: { authorization: bearer(TEST_CLIENT), 'content-type': 'application/json' },
      });
      request.on('error', () => resolve());
      request.end('{}');
      setTimeout(() => request.destroy(), 100);
    });
    for (let attempt = 0; attempt < 100 && requests().length === 0; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests()).toEqual([
      expect.objectContaining({ route: '/after-hang-up', peer: '127.0.0.1' }),
    ]);
  });

  it('writes no request line for a route that does not exist', async () => {
    const { requests } = await start();
    expect((await post('/nowhere', { authorization: bearer(TEST_CLIENT) }, '{}')).statusCode).toBe(
      404,
    );
    expect(requests()).toEqual([]);
  });
});
