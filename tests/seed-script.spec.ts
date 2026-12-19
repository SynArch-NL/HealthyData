import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

/** The variables of the test's own environment among `names`, those it has. */
function pick(...names: string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

describe('scripts/seed.ts', () => {
  // Without NODE_ENV, or with an empty one, HD runs as production (ADR 0011).
  it.each([
    ['NODE_ENV=production', { NODE_ENV: 'production' }],
    ['no NODE_ENV', {}],
    ['an empty NODE_ENV', { NODE_ENV: '' }],
  ])('refuses %s before it connects to the database', (_name, mode: Record<string, string>) => {
    const result = spawnSync(
      process.execPath,
      // As npm run seed runs it, but without --env-file-if-exists: a developer's .env stays out.
      ['--import', 'tsx', 'scripts/seed.ts'],
      {
        encoding: 'utf8',
        timeout: 20_000,
        // Only these variables: the shell's stay out, except what Node needs for its temporary
        // folder on Windows. Production accepts the configuration; the files it names do not
        // exist, so a seed that went on past the refusal would fail on the database's CA instead
        // (ENOENT).
        env: {
          PATH: process.env.PATH ?? '',
          ...pick('SystemRoot', 'TEMP', 'TMP'),
          ...mode,
          TLS_MODE: 'required',
          TLS_CERT_FILE: '/nonexistent/tls.crt',
          TLS_KEY_FILE: '/nonexistent/tls.key',
          AUTH_CLIENTS: JSON.stringify([
            { id: 'seed-test', scopes: ['triples:read'], secretHashes: ['0'.repeat(64)] },
          ]),
          DB_HOST: '127.0.0.1',
          DB_PORT: '9',
          DB_NAME: 'onedb',
          DB_USER: 'onedb_api',
          DB_SSL_MODE: 'verify-full',
          DB_SSL_CA: '/nonexistent/root_ca.crt',
        },
      },
    );

    expect(result.stderr).toContain(
      'npm run seed needs NODE_ENV=development or test (without NODE_ENV HD runs as production): the generic fixtures are example data',
    );
    expect(result.stderr).not.toContain('ENOENT');
    expect(result.status).toBe(1);
  });
});
