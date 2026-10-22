import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { ClientAuthGuard } from '../../src/auth/client-auth.guard';
import { ClientAuthenticator } from '../../src/auth/client-authenticator';
import { Public } from '../../src/auth/public.decorator';
import { currentRequestClient, RequestContextInterceptor } from '../../src/auth/request-context';
import { AcceptsMutationToken, RequireScopes } from '../../src/auth/require-scopes.decorator';
import { generateSecret, hashSecret } from '../../src/auth/client-credentials';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { APP_CONFIG } from '../../src/infrastructure/db/database.constants';
import { parseEnv } from '../../src/validation/env.schema';
import { authClientsJson, bearer, type TestClient } from './test-client.helper';

const reader: TestClient = { id: 'reader', secret: generateSecret(), scopes: ['triples:read'] };
const writer: TestClient = { id: 'writer', secret: generateSecret(), scopes: ['triples:read', 'triples:write'] };
const rotated: TestClient = { id: 'rotated', secret: generateSecret(), scopes: ['triples:read'] };
const nextSecret = generateSecret();

/** Echoes the request client as the code below the controller sees it. */
function echo() {
  const client = currentRequestClient();
  return client ? { id: client.id, credential: client.credential, scopes: [...client.scopes].sort(), onBehalfOf: client.onBehalfOf ?? null, mutationToken: client.mutationToken ?? false } : null;
}

@Controller()
class ProbeController {
  @Public() @Get('open') open() { return { client: echo() }; }
  // A real await before the client is read: concurrent requests interleave here.
  @RequireScopes('triples:read') @Get('read') async read() { await new Promise((resolve) => setTimeout(resolve, Math.random() * 20)); return { client: echo() }; }
  @RequireScopes('triples:write') @Post('write') @HttpCode(200) write() { return { client: echo() }; }
  @RequireScopes('triples:transaction') @AcceptsMutationToken() @Post('transaction') @HttpCode(200) transaction() { return { client: echo() }; }
  @RequireScopes('triples:transaction') @Post('no-token') @HttpCode(200) noToken() { return { client: echo() }; }
  @Get('unscoped') unscoped() { return { client: echo() }; }
}

describe('ClientAuthGuard', () => {
  let app: NestFastifyApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
    const config = parseEnv({
      DB_HOST: 'test', DB_NAME: 'test', DB_USER: 'test', TLS_MODE: 'off',
      AUTH_CLIENTS: JSON.stringify([
        ...JSON.parse(authClientsJson([reader, writer])),
        { id: rotated.id, scopes: rotated.scopes, secretHashes: [hashSecret(rotated.secret), hashSecret(nextSecret)] },
        { id: 'cert-only', scopes: ['triples:read'], certificateSubject: 'cert-only' },
      ]),
      ...env,
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        ClientAuthenticator,
        { provide: APP_GUARD, useClass: ClientAuthGuard },
        { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  const request = (method: 'GET' | 'POST', url: string, headers: Record<string, string> = {}) =>
    app!.inject({ method, url, headers });

  it('lets anyone reach a public route', async () => {
    await start();
    const response = await request('GET', '/open');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ client: null });
  });

  it('answers a missing, malformed, unknown or wrong credential with the same 401 and WWW-Authenticate: Bearer', async () => {
    await start();
    const cases: Record<string, string>[] = [
      {},
      { authorization: '' },
      { authorization: 'Basic cmVhZGVyOnJlYWRlci1zZWNyZXQ=' },
      { authorization: 'Bearer reader' },
      { authorization: bearer({ id: 'unknown', secret: reader.secret }) },
      { authorization: bearer({ id: 'reader', secret: 'wrong-secret' }) },
      { authorization: bearer({ id: 'cert-only', secret: 'anything' }) },
    ];

    for (const headers of cases) {
      const response = await request('GET', '/read', headers);
      expect(response.statusCode, JSON.stringify(headers)).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      const { timestamp, ...body } = response.json();
      expect(typeof timestamp).toBe('string');
      expect(body).toEqual({ statusCode: 401, message: 'Authentication required', method: 'GET', path: '/read' });
    }
  });

  it('answers a valid credential without the scope with 403 naming the scope', async () => {
    await start();
    const response = await request('POST', '/write', { authorization: bearer(reader) });
    expect(response.statusCode).toBe(403);
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(response.json()).toMatchObject({ statusCode: 403, message: 'triples:write scope required' });
  });

  it('passes a client with the scope and makes it the current request client', async () => {
    await start();
    expect((await request('GET', '/read', { authorization: bearer(reader) })).json()).toEqual({
      client: { id: 'reader', credential: 'bearer', scopes: ['triples:read'], onBehalfOf: null, mutationToken: false },
    });
    expect((await request('POST', '/write', { authorization: bearer(writer) })).statusCode).toBe(200);
  });

  it('accepts every secret of a rotation', async () => {
    await start();
    expect((await request('GET', '/read', { authorization: bearer(rotated) })).statusCode).toBe(200);
    expect((await request('GET', '/read', { authorization: bearer({ ...rotated, secret: nextSecret }) })).statusCode).toBe(200);
  });

  it('keeps clients of concurrent requests apart', async () => {
    await start();
    const responses = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      request('GET', '/read', { authorization: bearer(index % 2 ? reader : writer), 'x-on-behalf-of': `user-${index}` })));
    responses.forEach((response, index) => {
      expect(response.json().client).toMatchObject({ id: index % 2 ? 'reader' : 'writer', onBehalfOf: `user-${index}` });
    });
  });

  it('carries x-on-behalf-of decoded as UTF-8 and refuses one that is too long, not UTF-8 or not printable', async () => {
    await start();
    // As Node hands a header over: one Latin-1 character per byte of the UTF-8 the client sent.
    const wire = (value: string) => Buffer.from(value, 'utf8').toString('latin1');
    const actor = 'https://example.test/actor/42?name=Jäne Döe&x=€';
    expect((await request('GET', '/read', { authorization: bearer(reader), 'x-on-behalf-of': wire(actor) })).json().client.onBehalfOf).toBe(actor);
    expect((await request('GET', '/read', { authorization: bearer(reader), 'x-on-behalf-of': 'x'.repeat(256) })).statusCode).toBe(200);
    // 256 characters, 512 bytes.
    expect((await request('GET', '/read', { authorization: bearer(reader), 'x-on-behalf-of': wire('ä'.repeat(256)) })).statusCode).toBe(200);

    for (const value of ['x'.repeat(257), wire('ä'.repeat(257)), 'tab\there', 'bell\u0007', 'del\u007f', 'latin1 \u00e9 alone', wire('next line \u0085'),
      wire('soft\u00adhyphen'), wire('line\u2028break'), wire('bidi\u202eoverride')]) {
      const response = await request('GET', '/read', { authorization: bearer(reader), 'x-on-behalf-of': value });
      expect(response.statusCode, JSON.stringify(value)).toBe(400);
      expect(response.json().message).toBe('x-on-behalf-of must be at most 256 printable characters');
    }
    // Authentication comes first: without credentials the header is not looked at.
    expect((await request('GET', '/read', { 'x-on-behalf-of': 'x'.repeat(300) })).statusCode).toBe(401);
  });

  it('refuses a route that names no scope, even to a client with every scope', async () => {
    await start({ AUTH_DISABLED: 'true' });
    const response = await request('GET', '/unscoped');
    expect(response.statusCode).toBe(403);
    expect(response.json().message).toBe('No scope is defined for this route');
  });

  it('treats a request without credentials as an anonymous client with every scope under AUTH_DISABLED', async () => {
    await start({ AUTH_DISABLED: 'true' });
    const response = await request('POST', '/write');
    expect(response.statusCode).toBe(200);
    expect(response.json().client).toMatchObject({ id: 'anonymous', credential: 'none' });
    expect(response.json().client.scopes).toHaveLength(6);
    // Presented credentials are still checked.
    expect((await request('POST', '/write', { authorization: bearer(reader) })).statusCode).toBe(403);
    expect((await request('POST', '/write', { authorization: bearer({ ...reader, secret: 'wrong' }) })).statusCode).toBe(401);
  });

  describe('the deprecated x-triple-mutation-token', () => {
    it('alone grants triples:transaction and shapes:write on the route that accepts it', async () => {
      await start({ TRIPLE_MUTATION_TOKEN: 'legacy-token' });
      const response = await request('POST', '/transaction', { 'x-triple-mutation-token': 'legacy-token' });
      expect(response.statusCode).toBe(200);
      expect(response.json().client).toEqual({
        id: 'triple-mutation-token', credential: 'mutation-token', scopes: ['shapes:write', 'triples:transaction'], onBehalfOf: null, mutationToken: true,
      });
    });

    it('adds its scopes to a bearer client presented with it', async () => {
      await start({ TRIPLE_MUTATION_TOKEN: 'legacy-token' });
      const response = await request('POST', '/transaction', { authorization: bearer(reader), 'x-triple-mutation-token': 'legacy-token' });
      expect(response.statusCode).toBe(200);
      expect(response.json().client).toMatchObject({ id: 'reader', credential: 'bearer', scopes: ['shapes:write', 'triples:read', 'triples:transaction'], mutationToken: true });
    });

    it('grants nothing when wrong, unconfigured or on another route', async () => {
      await start({ TRIPLE_MUTATION_TOKEN: 'legacy-token' });
      expect((await request('POST', '/transaction', { 'x-triple-mutation-token': 'wrong' })).statusCode).toBe(401);
      expect((await request('POST', '/transaction', { 'x-triple-mutation-token': 'legacy-token-and-more' })).statusCode).toBe(401);
      expect((await request('POST', '/transaction', { authorization: bearer(reader), 'x-triple-mutation-token': 'wrong' })).statusCode).toBe(403);
      expect((await request('POST', '/no-token', { 'x-triple-mutation-token': 'legacy-token' })).statusCode).toBe(401);
      expect((await request('POST', '/write', { 'x-triple-mutation-token': 'legacy-token' })).statusCode).toBe(401);
      await app!.close();

      await start();
      expect((await request('POST', '/transaction', { 'x-triple-mutation-token': '' })).statusCode).toBe(401);
      expect((await request('POST', '/transaction', { 'x-triple-mutation-token': 'legacy-token' })).statusCode).toBe(401);
    });
  });
});

