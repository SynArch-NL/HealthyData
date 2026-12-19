import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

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
  it('refuses NODE_ENV=production before it connects to the database', () => {
    const result = spawnSync(
      process.execPath,
      [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/seed.ts'],
      {
        encoding: 'utf8',
        timeout: 20_000,
        // Only these variables: a developer's .env stays out (DOTENV_PATH), and so does the shell's,
        // except what Node needs for its temporary folder on Windows. Production accepts the
        // configuration; the files it names do not exist, so a seed that went on past the refusal
        // would fail on the database's CA instead (ENOENT).
        env: {
          PATH: process.env.PATH ?? '',
          ...pick('SystemRoot', 'TEMP', 'TMP'),
          DOTENV_PATH: '/dev/null',
          NODE_ENV: 'production',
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
      'npm run seed refuses NODE_ENV=production: the generic fixtures are example data',
    );
    expect(result.stderr).not.toContain('ENOENT');
    expect(result.status).toBe(1);
  });
});
