import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Controller, Get, Logger, Post } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { auditLog } from '../../src/auth/audit-line';
import { AuditInterceptor } from '../../src/auth/audit.interceptor';
import { ClientAuthGuard } from '../../src/auth/client-auth.guard';
import { ClientAuthenticator } from '../../src/auth/client-authenticator';
import { generateSecret, hashSecret } from '../../src/auth/client-credentials';
import { PreParsingAuthentication } from '../../src/auth/pre-parsing-authentication';
import { Public } from '../../src/auth/public.decorator';
import { currentRequestClient, RequestContextInterceptor } from '../../src/auth/request-context';
import { RequireScopes } from '../../src/auth/require-scopes.decorator';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { createHttpAdapter } from '../../src/http-adapter';
import { APP_CONFIG } from '../../src/infrastructure/db/database.constants';
import { TlsContextService } from '../../src/infrastructure/tls/tls-context.service';
import { parseEnv } from '../../src/validation/env.schema';

// Phase 1b.2: client certificates on HD's HTTPS listener, with a CA made by openssl for the test.
const dir = mkdtempSync(join(tmpdir(), 'hd-mtls-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function openssl(...args: string[]): void {
  // A native Windows openssl reads its arguments in the ANSI code page unless told to take UTF-8,
  // which the non-ASCII subject below needs; other platforms ignore the variable.
  execFileSync('openssl', args, {
    stdio: 'ignore',
    env: { ...process.env, OPENSSL_WIN32_UTF8: '1' },
  });
}

interface Issued {
  cert: string;
  key: string;
}

/** A root CA. */
function root(name: string): Issued {
  const cert = join(dir, `${name}.crt`);
  const key = join(dir, `${name}.key`);
  openssl(
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '2',
    '-subj',
    `/CN=${name}`,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  );
  return { cert, key };
}

/** A leaf signed by `ca`, with the extensions given (one per line, in openssl's config syntax). */
function leaf(ca: Issued, file: string, subject: string, extensions: string[]): Issued {
  const cert = join(dir, `${file}.crt`);
  const key = join(dir, `${file}.key`);
  const csr = join(dir, `${file}.csr`);
  const ext = join(dir, `${file}.ext`);
  writeFileSync(ext, `${extensions.join('\n')}\n`);
  openssl(
    'req',
    '-new',
    '-utf8',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    key,
    '-out',
    csr,
    '-subj',
    subject,
  );
  openssl(
    'x509',
    '-req',
    '-in',
    csr,
    '-CA',
    ca.cert,
    '-CAkey',
    ca.key,
    '-CAcreateserial',
    '-days',
    '1',
    '-out',
    cert,
    '-extfile',
    ext,
  );
  return { cert, key };
}

/** The SHA-256 fingerprint (lowercase hex without colons) and the expiry of a certificate, by openssl. */
function described(certificate: Issued): { fingerprint: string; notAfter: string } {
  const out = execFileSync(
    'openssl',
    ['x509', '-in', certificate.cert, '-noout', '-fingerprint', '-sha256', '-enddate'],
    { encoding: 'utf8' },
  );
  return {
    fingerprint: /Fingerprint=([0-9A-F:]+)/i.exec(out)![1]!.replaceAll(':', '').toLowerCase(),
    notAfter: new Date(/notAfter=(.+)/.exec(out)![1]!.trim()).toISOString(),
  };
}

const client = (ca: Issued, file: string, subject: string) =>
  leaf(ca, file, subject, [
    'basicConstraints=CA:FALSE',
    'keyUsage=critical,digitalSignature',
    'extendedKeyUsage=clientAuth',
  ]);

const stackRoot = root('stack-root');
const otherRoot = root('other-root');
const server = leaf(stackRoot, 'server', '/CN=healthydata.test', [
  'basicConstraints=CA:FALSE',
  'keyUsage=critical,digitalSignature',
  'extendedKeyUsage=serverAuth',
  'subjectAltName=DNS:localhost',
]);
const reader = client(stackRoot, 'reader', '/CN=reader');
const both = client(stackRoot, 'both', '/CN=both');
const stranger = client(stackRoot, 'stranger', '/CN=stranger');
const twoNames = client(stackRoot, 'two-names', '/CN=reader/CN=both');
// A CN that would disguise a log line: a right-to-left override and a line separator.
const DISGUISED_NAME = 'admin\u202e evil\u2028[Nest] forged';
const disguised = client(stackRoot, 'disguised', `/CN=${DISGUISED_NAME}`);
// The same CN from another root: what an unauthenticated caller can present.
const foreignDisguised = client(otherRoot, 'foreign-disguised', `/CN=${DISGUISED_NAME}`);
const foreignReader = client(otherRoot, 'foreign-reader', '/CN=reader');
// Chains to the stack's root, but may only authenticate a server.
const serverOnly = leaf(stackRoot, 'server-only', '/CN=reader', [
  'basicConstraints=CA:FALSE',
  'keyUsage=critical,digitalSignature',
  'extendedKeyUsage=serverAuth',
]);

const bothSecret = generateSecret();
const bearerSecret = generateSecret();
const clientsJson = JSON.stringify([
  { id: 'reader', scopes: ['triples:read'], certificateSubject: 'reader' },
  {
    id: 'both',
    scopes: ['triples:read', 'triples:write'],
    secretHashes: [hashSecret(bothSecret)],
    certificateSubject: 'both',
  },
  { id: 'bearer-only', scopes: ['triples:read'], secretHashes: [hashSecret(bearerSecret)] },
]);

@Controller()
class ProbeController {
  // /health is one of the pre-parsing hook's public routes.
  @Public() @Get('health') health() {
    return { ok: true };
  }
  @RequireScopes('triples:read') @Get('read') read() {
    const current = currentRequestClient();
    return { client: current?.id ?? null, credential: current?.credential ?? null };
  }
  @RequireScopes('triples:write') @Post('write') write() {
    return { tripleId: '1' };
  }
}

/** The CA file the listener reads, replaced the way a sidecar replaces it. */
const clientCaFile = join(dir, 'client-ca.crt');
function installClientCa(ca: Issued): void {
  writeFileSync(`${clientCaFile}.new`, readFileSync(ca.cert));
  renameSync(`${clientCaFile}.new`, clientCaFile);
}

let app: NestFastifyApplication | undefined;
let port = 0;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

async function start(
  mode: 'off' | 'optional' | 'required',
  env: Record<string, string> = {},
): Promise<NestFastifyApplication> {
  installClientCa(stackRoot);
  const config = parseEnv({
    DB_HOST: 'test',
    DB_NAME: 'test',
    DB_USER: 'test',
    NODE_ENV: 'test',
    DB_SSL_MODE: 'disable',
    TLS_MODE: 'required',
    TLS_CERT_FILE: server.cert,
    TLS_KEY_FILE: server.key,
    TLS_CLIENT_CERT: mode,
    ...(mode !== 'off' ? { TLS_CLIENT_CA_FILE: clientCaFile } : {}),
    AUTH_CLIENTS: clientsJson,
    ...env,
  });
  const moduleRef = await Test.createTestingModule({
    controllers: [ProbeController],
    providers: [
      { provide: APP_CONFIG, useValue: config },
      ClientAuthenticator,
      PreParsingAuthentication,
      TlsContextService,
      { provide: APP_GUARD, useClass: ClientAuthGuard },
      { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
      { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    ],
  }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter(config));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.get(TlsContextService).attach(app.getHttpServer());
  await app.listen(0, '127.0.0.1');
  port = (app.getHttpServer().address() as AddressInfo).port;
  return app;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  connection: string | undefined;
  wwwAuthenticate: string | undefined;
  /** Whether the request went over a connection that an earlier request opened. */
  reused: boolean;
}

interface CallOptions {
  certificate?: Issued;
  bearer?: string;
  agent?: Agent;
  /** A JSON body, sent with POST. */
  body?: string;
  headers?: Record<string, string>;
}

function call(path: string, options: CallOptions = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        servername: 'localhost',
        port,
        path,
        ca: readFileSync(stackRoot.cert),
        method: options.body !== undefined ? 'POST' : 'GET',
        ...(options.certificate
          ? {
              cert: readFileSync(options.certificate.cert),
              key: readFileSync(options.certificate.key),
            }
          : {}),
        headers: {
          ...(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...options.headers,
        },
        agent: options.agent ?? false,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
            connection: res.headers.connection,
            wwwAuthenticate: res.headers['www-authenticate'] as string | undefined,
            reused: req.reusedSocket,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

/** The refusal lines of the Audit logger, parsed. */
function refusals(): () => Record<string, unknown>[] {
  const log = auditWarnings();
  return () => log('refused');
}

/** The Audit warnings of an event, parsed; one spy per test. */
function auditWarnings(): (event: string) => Record<string, unknown>[] {
  const warn = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);
  return (event) =>
    warn.mock.calls
      .map((args) => JSON.parse(String(args[0])) as Record<string, unknown>)
      .filter((line) => line.event === event);
}

describe('client certificates on the HTTPS listener (TLS_CLIENT_CERT)', () => {
  it('optional: a certificate authenticates the client whose certificateSubject is its CN, without a bearer credential', async () => {
    await start('optional');
    expect(await call('/read', { certificate: reader })).toMatchObject({
      status: 200,
      body: { client: 'reader', credential: 'certificate' },
    });
    expect(await call('/read', { certificate: both })).toMatchObject({
      status: 200,
      body: { client: 'both', credential: 'certificate' },
    });
    // A bearer credential of the same client may accompany it; its secret is not what authenticates.
    expect(await call('/read', { certificate: both, bearer: `both.${bothSecret}` })).toMatchObject({
      status: 200,
      body: { client: 'both', credential: 'certificate' },
    });
    expect(await call('/read', { certificate: both, bearer: 'both.not-the-secret' })).toMatchObject(
      { status: 200, body: { client: 'both', credential: 'certificate' } },
    );
  });

  it('optional: without a certificate the bearer credential applies', async () => {
    await start('optional');
    expect(await call('/read', { bearer: `bearer-only.${bearerSecret}` })).toMatchObject({
      status: 200,
      body: { client: 'bearer-only', credential: 'bearer' },
    });
    expect(await call('/read', { bearer: `both.${bothSecret}` })).toMatchObject({
      status: 200,
      body: { client: 'both', credential: 'bearer' },
    });
    expect(await call('/read')).toMatchObject({
      status: 401,
      body: { message: 'Authentication required' },
      wwwAuthenticate: 'Bearer',
    });
    expect(await call('/health')).toMatchObject({ status: 200 });
  });

  it('optional: a certificate that does not verify is ignored, so only a bearer credential can authenticate', async () => {
    await start('optional');
    for (const certificate of [foreignReader, serverOnly]) {
      expect(await call('/read', { certificate })).toMatchObject({
        status: 401,
        body: { message: 'Authentication required' },
      });
      expect(
        await call('/read', { certificate, bearer: `bearer-only.${bearerSecret}` }),
      ).toMatchObject({ status: 200, body: { client: 'bearer-only', credential: 'bearer' } });
    }
  });

  it('optional: reports a certificate that the bearer credential stood in for, once per connection', async () => {
    await start('optional');
    const log = auditWarnings();
    const ignored = () => log('certificate-ignored');
    const refused = () => log('refused');
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      // Two requests on one connection: one line.
      expect(
        await call('/read', { certificate: foreignReader, bearer: `both.${bothSecret}`, agent }),
      ).toMatchObject({ status: 200, body: { client: 'both', credential: 'bearer' } });
      expect(
        await call('/read', { certificate: foreignReader, bearer: `both.${bothSecret}`, agent }),
      ).toMatchObject({ status: 200, reused: true });
      expect(ignored()).toEqual([
        {
          event: 'certificate-ignored',
          reason: 'certificate-not-verified',
          client: 'both',
          credential: 'bearer',
          certificate: {
            subject: 'reader',
            fingerprint: described(foreignReader).fingerprint,
            error: expect.any(String),
          },
          peer: '127.0.0.1',
          method: 'GET',
          route: '/read',
        },
      ]);
    } finally {
      agent.destroy();
    }

    // A new connection with the same certificate and the same client: a line of its own, so the
    // line is per connection, not per client or per certificate.
    expect(
      await call('/read', { certificate: foreignReader, bearer: `both.${bothSecret}` }),
    ).toMatchObject({ status: 200, reused: false });
    expect(ignored()).toHaveLength(2);
    expect(ignored()[1]).toEqual(ignored()[0]);

    // A new connection with a certificate for server authentication only: a line of its own.
    expect(
      await call('/read', { certificate: serverOnly, bearer: `bearer-only.${bearerSecret}` }),
    ).toMatchObject({ status: 200 });
    expect(ignored()).toHaveLength(3);
    expect(ignored()[2]).toMatchObject({
      reason: 'certificate-not-verified',
      client: 'bearer-only',
      certificate: { subject: 'reader' },
    });

    // A request that never reaches the guard (no such route) is reported by the pre-parsing hook.
    expect(
      await call('/no-such-route', { certificate: foreignReader, bearer: `both.${bothSecret}` }),
    ).toMatchObject({ status: 404 });
    expect(ignored()).toHaveLength(4);
    expect(ignored()[3]).toMatchObject({
      reason: 'certificate-not-verified',
      client: 'both',
      route: '/no-such-route',
    });

    // Without a certificate, or with one that authenticates, nothing is reported.
    expect(await call('/read', { bearer: `bearer-only.${bearerSecret}` })).toMatchObject({
      status: 200,
    });
    expect(await call('/read', { certificate: reader })).toMatchObject({
      status: 200,
      body: { credential: 'certificate' },
    });
    expect(ignored()).toHaveLength(4);

    // Without a bearer credential the refusal names the certificate that did not authenticate.
    expect(await call('/read', { certificate: foreignReader })).toMatchObject({ status: 401 });
    expect(refused()).toEqual([
      expect.objectContaining({
        reason: 'missing',
        ignoredCertificate: expect.objectContaining({
          reason: 'certificate-not-verified',
          subject: 'reader',
        }),
      }),
    ]);
  });

  it('refuses a verified certificate whose CN names no client, without falling back to a bearer credential', async () => {
    await start('optional');
    const logged = refusals();
    const anonymous = await call('/read');
    for (const certificate of [stranger, twoNames]) {
      const answer = await call('/read', { certificate, bearer: `bearer-only.${bearerSecret}` });
      expect(answer).toMatchObject({ status: 401, wwwAuthenticate: 'Bearer' });
      // The same body as any other 401.
      expect({ ...answer.body, timestamp: undefined }).toEqual({
        ...anonymous.body,
        timestamp: undefined,
      });
    }
    expect(logged()).toEqual([
      expect.objectContaining({ status: 401, reason: 'missing' }),
      expect.objectContaining({
        status: 401,
        reason: 'unknown-certificate',
        certificate: expect.objectContaining({
          subject: 'stranger',
          fingerprint: expect.any(String),
        }),
      }),
      expect.objectContaining({
        status: 401,
        reason: 'unknown-certificate',
        certificate: expect.not.objectContaining({ subject: expect.anything() }),
      }),
    ]);
  });

  it('names the certificate that authenticated a request in its audit line, and fingerprints in the form step prints them', async () => {
    await start('optional', { AUDIT_LOG_READS: 'true' });
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const requests = () =>
      lines.mock.calls
        .filter(
          (_, index) => (lines.mock.contexts[index] as { context?: string }).context === 'Audit',
        )
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    const refused = refusals();

    expect(await call('/read', { certificate: reader })).toMatchObject({ status: 200 });
    expect(await call('/read', { bearer: `bearer-only.${bearerSecret}` })).toMatchObject({
      status: 200,
    });
    const expected = described(reader);
    expect(expected.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(requests()).toEqual([
      expect.objectContaining({
        event: 'request',
        client: 'reader',
        credential: 'certificate',
        certificate: expected,
      }),
      expect.objectContaining({ event: 'request', client: 'bearer-only', credential: 'bearer' }),
    ]);
    expect(requests()[1]).not.toHaveProperty('certificate');

    // A refusal names the presented certificate in the same form.
    expect(await call('/read', { certificate: stranger })).toMatchObject({ status: 401 });
    expect(refused()).toEqual([
      expect.objectContaining({
        reason: 'unknown-certificate',
        certificate: { subject: 'stranger', fingerprint: described(stranger).fingerprint },
      }),
    ]);
  });

  it('names the authenticating certificate in the 403 and 400 refusal lines and in the line of a write Fastify answers itself', async () => {
    await start('optional');
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const requests = () =>
      lines.mock.calls
        .filter(
          (_, index) => (lines.mock.contexts[index] as { context?: string }).context === 'Audit',
        )
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    const refused = refusals();

    // A read-only client on a write route.
    expect(await call('/write', { certificate: reader, body: '{}' })).toMatchObject({
      status: 403,
    });
    // An x-on-behalf-of longer than 256 characters.
    expect(
      await call('/read', { certificate: reader, headers: { 'x-on-behalf-of': 'x'.repeat(300) } }),
    ).toMatchObject({ status: 400 });
    expect(refused()).toEqual([
      expect.objectContaining({
        status: 403,
        reason: 'missing triples:write',
        client: 'reader',
        credential: 'certificate',
        certificate: described(reader),
      }),
      expect.objectContaining({
        status: 400,
        reason: 'invalid-on-behalf-of',
        client: 'reader',
        credential: 'certificate',
        certificate: described(reader),
      }),
    ]);

    // A body Fastify cannot parse: answered before the guard, logged by the onResponse hook.
    expect(await call('/write', { certificate: both, body: '{' })).toMatchObject({ status: 400 });
    expect(requests()).toEqual([
      expect.objectContaining({
        event: 'request',
        client: 'both',
        credential: 'certificate',
        certificate: described(both),
        route: '/write',
        status: 400,
      }),
    ]);
  });

  it('escapes characters that would disguise an audit line, so the line parses to what the certificate says', async () => {
    await start('optional');
    const warn = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);
    expect(await call('/read', { certificate: disguised })).toMatchObject({ status: 401 });
    const raw = warn.mock.calls.map(([line]) => String(line));
    expect(raw).toHaveLength(1);
    expect(raw[0]).not.toMatch(/[\u202e\u2028]/u);
    expect(raw[0]).toContain('admin\\u202e evil\\u2028[Nest] forged');
    expect(JSON.parse(raw[0]!)).toMatchObject({
      reason: 'unknown-certificate',
      certificate: { subject: DISGUISED_NAME },
    });
  });

  it('escapes and bounds caller-chosen text in certificate-ignored and refused lines', async () => {
    await start('optional');
    const warn = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);
    const auditLines = () =>
      warn.mock.calls
        .filter(
          (_, index) => (warn.mock.contexts[index] as { context?: string }).context === 'Audit',
        )
        .map(([line]) => String(line));
    const longPath = `/${'a'.repeat(1000)}`;

    // A certificate of another root, whose CN the caller chose freely, next to a valid bearer credential.
    expect(
      await call('/read', { certificate: foreignDisguised, bearer: `both.${bothSecret}` }),
    ).toMatchObject({ status: 200 });
    // A path that matches no route, without credentials, and with them and an ignored certificate.
    expect(await call(longPath)).toMatchObject({ status: 401 });
    expect(
      await call(longPath, { certificate: foreignReader, bearer: `both.${bothSecret}` }),
    ).toMatchObject({ status: 404 });

    const raw = auditLines();
    expect(raw).toHaveLength(3);
    for (const line of raw) {
      expect(line).not.toMatch(/[\u202e\u2028]/u);
    }
    const bounded = `/${'a'.repeat(255)}…[truncated]`;
    expect(raw.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
      expect.objectContaining({
        event: 'certificate-ignored',
        certificate: expect.objectContaining({ subject: DISGUISED_NAME }),
      }),
      expect.objectContaining({ event: 'refused', reason: 'missing', route: bounded }),
      expect.objectContaining({ event: 'certificate-ignored', route: bounded }),
    ]);
  });

  it('refuses a bearer credential of another client next to a certificate', async () => {
    await start('optional');
    const logged = refusals();
    expect(
      await call('/read', { certificate: reader, bearer: `bearer-only.${bearerSecret}` }),
    ).toMatchObject({ status: 401 });
    expect(
      await call('/read', { certificate: reader, bearer: 'not a bearer value' }),
    ).toMatchObject({ status: 401 });
    expect(logged()).toEqual([
      expect.objectContaining({ reason: 'conflicting-credentials', client: 'reader' }),
      expect.objectContaining({ reason: 'conflicting-credentials', client: 'reader' }),
    ]);
  });

  it('required: a request without a verified certificate answers 401 whatever bearer credential it carries; public routes stay open', async () => {
    await start('required');
    const logged = refusals();
    expect(await call('/read', { certificate: reader })).toMatchObject({
      status: 200,
      body: { client: 'reader', credential: 'certificate' },
    });
    expect(await call('/read', { bearer: `bearer-only.${bearerSecret}` })).toMatchObject({
      status: 401,
      wwwAuthenticate: 'Bearer',
    });
    expect(await call('/read', { bearer: `both.${bothSecret}` })).toMatchObject({ status: 401 });
    expect(
      await call('/read', { certificate: foreignReader, bearer: `both.${bothSecret}` }),
    ).toMatchObject({ status: 401 });
    expect(await call('/read', { certificate: stranger })).toMatchObject({ status: 401 });
    expect(await call('/health')).toMatchObject({ status: 200 });
    expect(logged().map((line) => line.reason)).toEqual([
      'certificate-required',
      'certificate-required',
      'certificate-not-verified',
      'unknown-certificate',
    ]);
    expect(logged()[2]).toMatchObject({
      certificate: { subject: 'reader', error: expect.any(String) },
    });
  });

  it('off: no certificate is asked for, and a presented one counts for nothing', async () => {
    await start('off');
    expect(await call('/read', { certificate: reader })).toMatchObject({ status: 401 });
    expect(
      await call('/read', { certificate: reader, bearer: `both.${bothSecret}` }),
    ).toMatchObject({ status: 200, body: { client: 'both', credential: 'bearer' } });
  });

  it('optional with AUTH_DISABLED: the anonymous client standing in for an unverified certificate is reported too', async () => {
    await start('optional', { AUTH_DISABLED: 'true' });
    const log = auditWarnings();
    expect(await call('/read', { certificate: foreignReader })).toMatchObject({
      status: 200,
      body: { client: 'anonymous', credential: 'none' },
    });
    expect(log('certificate-ignored')).toEqual([
      expect.objectContaining({
        reason: 'certificate-not-verified',
        client: 'anonymous',
        credential: 'none',
      }),
    ]);
  });

  it('optional: serves a request on a connection whose certificate has expired with the bearer credential, reports it and closes the connection', async () => {
    await start('optional');
    const log = auditWarnings();
    const ignored = () => log('certificate-ignored');
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      expect(
        await call('/read', { certificate: both, bearer: `both.${bothSecret}`, agent }),
      ).toMatchObject({ status: 200, body: { credential: 'certificate' }, reused: false });
      // The certificates in this test are valid for a day; two days later the connection is still open.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 24 * 60 * 60 * 1000 });
      expect(
        await call('/read', { certificate: both, bearer: `both.${bothSecret}`, agent }),
      ).toMatchObject({
        status: 200,
        body: { client: 'both', credential: 'bearer' },
        connection: 'close',
        reused: true,
      });
      expect(ignored()).toEqual([
        expect.objectContaining({
          reason: 'certificate-expired',
          client: 'both',
          certificate: expect.objectContaining({ subject: 'both' }),
        }),
      ]);
    } finally {
      agent.destroy();
    }
  });

  it('closes a keep-alive connection whose certificate has expired since the handshake', async () => {
    await start('required');
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      expect(await call('/read', { certificate: reader, agent })).toMatchObject({
        status: 200,
        connection: 'keep-alive',
        reused: false,
      });

      // The certificates in this test are valid for a day; two days later the connection is still open.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 24 * 60 * 60 * 1000 });
      expect(await call('/read', { certificate: reader, agent })).toMatchObject({
        status: 401,
        connection: 'close',
        reused: true,
      });
    } finally {
      agent.destroy();
    }
  });

  it('reports the mode in /health and follows a replaced root of the client certificates', async () => {
    await start('optional');
    expect(app!.get(TlsContextService).status()).toMatchObject({
      mode: 'required',
      clientCertificates: 'optional',
    });
    expect(await call('/read', { certificate: foreignReader })).toMatchObject({ status: 401 });

    // The sidecar's root changes (a new CA): certificates of the new root verify, those of the old one no longer.
    installClientCa(otherRoot);
    expect(app!.get(TlsContextService).reload()).toBe(true);
    expect(await call('/read', { certificate: foreignReader })).toMatchObject({
      status: 200,
      body: { client: 'reader', credential: 'certificate' },
    });
    expect(await call('/read', { certificate: reader })).toMatchObject({ status: 401 });
  });
});
