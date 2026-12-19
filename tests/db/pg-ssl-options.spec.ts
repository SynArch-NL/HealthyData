import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { ConnectionOptions, PeerCertificate } from 'node:tls';

import {
  loadPgSslMaterial,
  type PgSslSettings,
  pgSslDigest,
  pgSslOptions,
  pgSslWatchedFiles,
  pgVerifiedName,
} from '../../src/infrastructure/db/pg-ssl-options';
import { configurationWarnings, parseEnv } from '../../src/validation/env.schema';

const dir = mkdtempSync(join(tmpdir(), 'hd-pg-ssl-'));

/** A self-signed certificate and its key, generated for the test. */
function generate(name: string): { cert: string; key: string } {
  const cert = join(dir, `${name}.crt`);
  const key = join(dir, `${name}.key`);
  execFileSync(
    'openssl',
    [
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
      '1',
      '-subj',
      `/CN=${name}`,
    ],
    { stdio: 'ignore' },
  );
  return { cert, key };
}

const root = generate('root');
const client = generate('onedb');
const other = generate('other');

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A configuration that is valid in production and gives no warning, apart from the DB_SSL_* values.
const base = {
  DB_HOST: 'postgres.hd-dev.test',
  DB_NAME: 'onedb',
  DB_USER: 'onedb',
  TLS_CERT_FILE: '/certs/tls.crt',
  TLS_KEY_FILE: '/certs/tls.key',
  AUTH_CLIENTS: JSON.stringify([
    { id: 'ehr-api', scopes: ['triples:read'], secretHashes: ['a'.repeat(64)] },
  ]),
};
const env = (overrides: Record<string, string> = {}) => ({ ...base, ...overrides });
const settings = (overrides: Partial<PgSslSettings>): PgSslSettings => ({
  DB_HOST: 'postgres.hd-dev.test',
  DB_SSL_MODE: 'verify-full',
  DB_SSL_CA: root.cert,
  DB_SSL_CERT: '',
  DB_SSL_KEY: '',
  DB_SSL_SERVERNAME: '',
  ...overrides,
});
const verifies = expect.any(Function);

describe('DB_SSL_MODE', () => {
  it('defaults to verify-full, which needs DB_SSL_CA', () => {
    expect(parseEnv(env({ DB_SSL_CA: '/certs/root_ca.crt' })).DB_SSL_MODE).toBe('verify-full');
    expect(() => parseEnv(env())).toThrow(
      'Invalid environment configuration: DB_SSL_CA: required when DB_SSL_MODE is verify-full',
    );
    expect(() => parseEnv(env({ DB_SSL_MODE: 'verify-full' }))).toThrow(
      'DB_SSL_CA: required when DB_SSL_MODE is verify-full',
    );
  });

  it('takes DB_SSL_MODE when set', () => {
    const development = { NODE_ENV: 'development' };
    expect(parseEnv(env({ ...development, DB_SSL_MODE: 'disable' })).DB_SSL_MODE).toBe('disable');
    expect(parseEnv(env({ ...development, DB_SSL_MODE: 'require' })).DB_SSL_MODE).toBe('require');
    // An empty value, as in a copied .env.example, counts as unset.
    expect(parseEnv(env({ DB_SSL_MODE: '', DB_SSL_CA: root.cert })).DB_SSL_MODE).toBe(
      'verify-full',
    );
    expect(() => parseEnv(env({ DB_SSL_MODE: 'prefer' }))).toThrow('DB_SSL_MODE');
  });

  // Without NODE_ENV, or with an empty one, HD runs as production (ADR 0011).
  it.each([
    ['NODE_ENV=production', { NODE_ENV: 'production' }],
    ['no NODE_ENV', {}],
    ['an empty NODE_ENV', { NODE_ENV: '' }],
  ])('refuses disable and require with %s', (_name, production: Record<string, string>) => {
    expect(() => parseEnv(env({ ...production, DB_SSL_MODE: 'disable' }))).toThrow(
      'Invalid environment configuration: DB_SSL_MODE: DB_SSL_MODE=disable needs NODE_ENV=development or test (without NODE_ENV HD runs as production); use verify-full',
    );
    expect(() => parseEnv(env({ ...production, DB_SSL_MODE: 'require' }))).toThrow(
      'DB_SSL_MODE: DB_SSL_MODE=require needs NODE_ENV=development or test',
    );
    expect(parseEnv(env({ ...production, DB_SSL_CA: root.cert })).DB_SSL_MODE).toBe('verify-full');
  });

  it('refuses a DB_SSL in every environment now that it is removed, and ignores an empty one', () => {
    const refusal =
      'DB_SSL: removed: set DB_SSL_MODE instead (DB_SSL=true was DB_SSL_MODE=require, DB_SSL=false was DB_SSL_MODE=disable; the default is verify-full, with DB_SSL_CA), and unset DB_SSL';
    for (const NODE_ENV of ['development', 'test', 'production']) {
      for (const value of ['true', 'false', 'yes']) {
        expect(() => parseEnv(env({ NODE_ENV, DB_SSL: value, DB_SSL_CA: root.cert }))).toThrow(
          `Invalid environment configuration: ${refusal}`,
        );
        // Also next to DB_SSL_MODE, which used to make DB_SSL a warning only.
        expect(() =>
          parseEnv(
            env({ NODE_ENV, DB_SSL: value, DB_SSL_MODE: 'verify-full', DB_SSL_CA: root.cert }),
          ),
        ).toThrow(`Invalid environment configuration: ${refusal}`);
      }
    }
    // Next to other issues: one message with all of them.
    expect(() => parseEnv(env({ DB_SSL: 'true' }))).toThrow(
      /^Invalid environment configuration: DB_SSL_CA: required .+; DB_SSL: removed: /,
    );
    // Copies of an older .env.example may carry an empty DB_SSL=.
    const config = parseEnv(env({ DB_SSL: '', DB_SSL_CA: root.cert }));
    expect(config).not.toHaveProperty('DB_SSL');
    expect(config.DB_SSL_MODE).toBe('verify-full');
    expect(configurationWarnings(config)).toEqual([]);
  });

  it('needs DB_SSL_CERT and DB_SSL_KEY together, as file paths, and a DNS name as DB_SSL_SERVERNAME', () => {
    const verify = { DB_SSL_CA: root.cert };
    expect(
      parseEnv(
        env({ ...verify, DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key, DB_PASSWORD: 'kept' }),
      ),
    ).toMatchObject({
      DB_SSL_CERT: client.cert,
      DB_SSL_KEY: client.key,
      DB_PASSWORD: 'kept',
    });
    expect(() => parseEnv(env({ ...verify, DB_SSL_CERT: client.cert }))).toThrow(
      'DB_SSL_KEY: required when DB_SSL_CERT is set',
    );
    expect(() => parseEnv(env({ ...verify, DB_SSL_KEY: client.key }))).toThrow(
      'DB_SSL_CERT: required when DB_SSL_KEY is set',
    );
    expect(() =>
      parseEnv(
        env({ ...verify, DB_SSL_CERT: readFileSync(client.cert, 'utf8'), DB_SSL_KEY: client.key }),
      ),
    ).toThrow('DB_SSL_CERT: must be a file path, not PEM content');
    expect(() => parseEnv(env({ ...verify, DB_SSL_SERVERNAME: '10.0.0.5' }))).toThrow(
      'DB_SSL_SERVERNAME: must be a DNS name',
    );
    expect(
      parseEnv(env({ ...verify, DB_HOST: '10.0.0.5', DB_SSL_SERVERNAME: 'postgres.hd-dev.test' }))
        .DB_SSL_SERVERNAME,
    ).toBe('postgres.hd-dev.test');
  });

  it('warns about the modes without verification and a servername that has no effect', () => {
    expect(configurationWarnings(parseEnv(env({ DB_SSL_CA: root.cert })))).toEqual([]);
    expect(
      configurationWarnings(parseEnv(env({ NODE_ENV: 'development', DB_SSL_MODE: 'require' }))),
    ).toEqual([
      expect.stringContaining(
        "DB_SSL_MODE=require: the connection to PostgreSQL is encrypted, but HD does not verify the server's certificate",
      ),
    ]);
    expect(
      configurationWarnings(
        parseEnv(
          env({
            NODE_ENV: 'development',
            DB_SSL_MODE: 'disable',
            DB_SSL_CERT: client.cert,
            DB_SSL_KEY: client.key,
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('DB_SSL_MODE=disable: HD connects to PostgreSQL without TLS'),
      'DB_SSL_CERT and DB_SSL_KEY are not used with DB_SSL_MODE=disable.',
    ]);
    expect(
      configurationWarnings(
        parseEnv(env({ DB_SSL_CA: root.cert, DB_SSL_SERVERNAME: 'postgres.example.test' })),
      ),
    ).toEqual([expect.stringContaining('DB_SSL_SERVERNAME has no effect')]);
    expect(
      configurationWarnings(
        parseEnv(
          env({
            DB_HOST: '10.0.0.5',
            DB_SSL_CA: root.cert,
            DB_SSL_SERVERNAME: 'postgres.example.test',
          }),
        ),
      ),
    ).toEqual([]);
  });
});

describe('pgSslOptions', () => {
  it('maps disable to no TLS and reads no file', () => {
    const disabled = settings({
      DB_SSL_MODE: 'disable',
      DB_SSL_CA: join(dir, 'missing.crt'),
      DB_SSL_CERT: join(dir, 'missing.crt'),
      DB_SSL_KEY: join(dir, 'missing.key'),
    });
    expect(pgSslOptions(disabled)).toBe(false);
    expect(pgSslWatchedFiles(disabled)).toEqual([]);
  });

  it('maps require to TLS without verification, with the client certificate when set', () => {
    expect(pgSslOptions(settings({ DB_SSL_MODE: 'require', DB_SSL_CA: '' }))).toEqual({
      rejectUnauthorized: false,
    });
    expect(
      pgSslOptions(
        settings({ DB_SSL_MODE: 'require', DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key }),
      ),
    ).toEqual({
      rejectUnauthorized: false,
      cert: readFileSync(client.cert),
      key: readFileSync(client.key),
    });
  });

  it('maps verify-full to verification against DB_SSL_CA, given as a path or as PEM content', () => {
    const ca = readFileSync(root.cert);
    expect(pgSslOptions(settings({}))).toEqual({
      rejectUnauthorized: true,
      ca,
      checkServerIdentity: verifies,
    });
    expect(pgSslOptions(settings({ DB_SSL_CA: ca.toString('utf8') }))).toEqual({
      rejectUnauthorized: true,
      ca,
      checkServerIdentity: verifies,
    });
    // A one-line value with \n escapes, as a .env file may hold it.
    expect(
      pgSslOptions(settings({ DB_SSL_CA: ca.toString('utf8').trim().replace(/\n/g, '\\n') })),
    ).toEqual({
      rejectUnauthorized: true,
      ca: Buffer.from(ca.toString('utf8').trim()),
      checkServerIdentity: verifies,
    });
    expect(pgSslOptions(settings({ DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key }))).toEqual({
      rejectUnauthorized: true,
      ca,
      cert: readFileSync(client.cert),
      key: readFileSync(client.key),
      checkServerIdentity: verifies,
    });
  });

  it('checks the server certificate against DB_HOST, and against DB_SSL_SERVERNAME only for an IP host', () => {
    const certificate = {
      subject: { CN: 'postgres' },
      subjectaltname: 'DNS:postgres.hd-dev.test, DNS:postgres, IP Address:10.0.0.5',
    } as unknown as PeerCertificate;
    // HD's check ignores the name Node passes, which before node-postgres 8.23.1 was "localhost" for an IP host without DB_SSL_SERVERNAME.
    const check = (overrides: Partial<PgSslSettings>) =>
      (pgSslOptions(settings(overrides)) as ConnectionOptions).checkServerIdentity!(
        'localhost',
        certificate,
      );

    expect(check({})).toBeUndefined();
    expect(check({ DB_HOST: 'other.hd-dev.test' })).toBeInstanceOf(Error);
    expect(check({ DB_HOST: '10.0.0.5' })).toBeUndefined();
    expect(check({ DB_HOST: '10.0.0.6' })).toBeInstanceOf(Error);
    expect(
      check({ DB_HOST: '10.0.0.6', DB_SSL_SERVERNAME: 'postgres.hd-dev.test' }),
    ).toBeUndefined();
    expect(check({ DB_HOST: '10.0.0.6', DB_SSL_SERVERNAME: 'other.hd-dev.test' })).toBeInstanceOf(
      Error,
    );
    // For a DNS host the override has no effect, as in node-postgres.
    expect(
      check({ DB_HOST: 'other.hd-dev.test', DB_SSL_SERVERNAME: 'postgres.hd-dev.test' }),
    ).toBeInstanceOf(Error);
    expect(pgVerifiedName({ DB_HOST: '10.0.0.6', DB_SSL_SERVERNAME: 'postgres.hd-dev.test' })).toBe(
      'postgres.hd-dev.test',
    );
    expect(
      pgVerifiedName({ DB_HOST: 'other.hd-dev.test', DB_SSL_SERVERNAME: 'postgres.hd-dev.test' }),
    ).toBe('other.hd-dev.test');

    expect(
      pgSslOptions(settings({ DB_HOST: '10.0.0.6', DB_SSL_SERVERNAME: 'postgres.hd-dev.test' })),
    ).toMatchObject({ servername: 'postgres.hd-dev.test' });
    expect(pgSslOptions(settings({}))).not.toHaveProperty('servername');
  });

  it('watches the client certificate, its key and a CA file, not PEM content', () => {
    expect(
      pgSslWatchedFiles(settings({ DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key })),
    ).toEqual([root.cert, client.cert, client.key]);
    expect(
      pgSslWatchedFiles(
        settings({
          DB_SSL_CA: readFileSync(root.cert, 'utf8'),
          DB_SSL_CERT: client.cert,
          DB_SSL_KEY: client.key,
        }),
      ),
    ).toEqual([client.cert, client.key]);
    expect(
      pgSslWatchedFiles(
        settings({ DB_SSL_MODE: 'require', DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key }),
      ),
    ).toEqual([client.cert, client.key]);
  });
});

describe('loadPgSslMaterial', () => {
  it('reports the client certificate and a digest that changes with the files', () => {
    const material = loadPgSslMaterial(
      settings({ DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key }),
    );
    expect(material.clientCertificate).toMatchObject({ subject: 'CN=onedb' });
    expect(material.clientCertificate!.notAfter.getTime()).toBeGreaterThan(Date.now());
    expect(material.digest).toBe(
      pgSslDigest(settings({ DB_SSL_CERT: client.cert, DB_SSL_KEY: client.key })),
    );
    expect(
      loadPgSslMaterial(settings({ DB_SSL_CERT: other.cert, DB_SSL_KEY: other.key })).digest,
    ).not.toBe(material.digest);
    expect(loadPgSslMaterial(settings({})).clientCertificate).toBeNull();
  });

  it("refuses unreadable files, a key that is not the certificate's and a CA that is no certificate", () => {
    expect(() => loadPgSslMaterial(settings({ DB_SSL_CA: join(dir, 'missing.crt') }))).toThrow(
      'ENOENT',
    );
    expect(() =>
      loadPgSslMaterial(settings({ DB_SSL_CERT: client.cert, DB_SSL_KEY: other.key })),
    ).toThrow(`the key in ${other.key} does not belong to the certificate in ${client.cert}`);
    const garbage = join(dir, 'garbage.crt');
    writeFileSync(garbage, 'not a certificate');
    expect(() => loadPgSslMaterial(settings({ DB_SSL_CA: garbage }))).toThrow(
      `DB_SSL_CA (${garbage}) holds no readable PEM certificate`,
    );
    expect(() =>
      loadPgSslMaterial(settings({ DB_SSL_CERT: garbage, DB_SSL_KEY: client.key })),
    ).toThrow(`DB_SSL_CERT (${garbage}) holds no readable PEM certificate`);
    expect(pgSslDigest(settings({ DB_SSL_CA: join(dir, 'missing.crt') }))).toMatch(
      /^unreadable: .*ENOENT/,
    );
  });
});
