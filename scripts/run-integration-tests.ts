import 'dotenv/config';

import { spawn } from 'node:child_process';

const vitestCli = require.resolve('vitest/vitest.mjs');
const env = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV ?? 'test',
  DB_HOST: process.env.DB_HOST ?? '127.0.0.1',
  DB_PORT: process.env.DB_PORT ?? '5432',
  DB_NAME: process.env.DB_NAME ?? 'onedb_schema_test_codex',
  DB_USER: process.env.DB_USER ?? 'onedb',
  DB_PASSWORD: process.env.DB_PASSWORD ?? 'change-me',
  // Without TLS unless the environment chooses: DB_SSL_MODE, or the deprecated DB_SSL. Inside HD's
  // Docker stack the api container sets DB_SSL_MODE=verify-full with its client certificate.
  ...(process.env.DB_SSL_MODE || process.env.DB_SSL ? {} : { DB_SSL_MODE: 'disable' }),
};

const child = spawn(process.execPath, [vitestCli, 'run', 'tests'], {
  stdio: 'inherit',
  env,
});

child.on('error', (error: Error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});

child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
