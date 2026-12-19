import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';

import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { parseEnv } from '../src/validation/env.schema';

async function main(): Promise<void> {
  const config = parseEnv(process.env);
  // The fixtures are example data, for development and tests (ADR 0010); they are written straight
  // into the tables, past SHACL validation. Without NODE_ENV HD runs as production (ADR 0011).
  if (config.NODE_ENV === 'production') {
    throw new Error(
      'npm run seed needs NODE_ENV=development or test (without NODE_ENV HD runs as production): the generic fixtures are example data for development and tests',
    );
  }
  const client = await connectWithRetry(config);

  try {
    await assertOneDbCoreSchema(client);

    const fixturesDirectory = join(process.cwd(), 'sql', 'fixtures');
    const fixtureFiles = (await readdir(fixturesDirectory))
      .filter((fileName) => fileName.endsWith('.sql'))
      .sort((left, right) => left.localeCompare(right));

    for (const fixtureFile of fixtureFiles) {
      const sql = await readFile(join(fixturesDirectory, fixtureFile), 'utf8');

      process.stdout.write(`Applying fixture ${fixtureFile}\n`);
      await client.query(sql);
    }

    process.stdout.write(`Seeded ${fixtureFiles.length} generic fixture script(s)\n`);
  } finally {
    await client.end();
  }
}

async function connectWithRetry(config: ReturnType<typeof parseEnv>): Promise<Client> {
  const maxAttempts = 15;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const client = new Client({
      host: config.DB_HOST,
      port: config.DB_PORT,
      database: config.DB_NAME,
      user: config.DB_USER,
      password: config.DB_PASSWORD,
      // The API's own TLS settings, client certificate included (DB_SSL_MODE and friends).
      ssl: pgSslOptions(config),
    });

    try {
      await client.connect();
      return client;
    } catch (error: unknown) {
      await client.end().catch(() => undefined);

      if (attempt === maxAttempts) {
        throw error;
      }

      process.stdout.write(`Waiting for PostgreSQL (${attempt}/${maxAttempts})\n`);
      await delay(2_000);
    }
  }

  throw new Error('PostgreSQL connection retry loop exited unexpectedly');
}

async function assertOneDbCoreSchema(client: Client): Promise<void> {
  const requiredTables = ['dataTypes', 'valueList', 'Triples'];
  const existingTablesResult = await client.query<{ tableName: string }>(
    `SELECT table_name AS "tableName"
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [requiredTables],
  );

  const existingTables = new Set(existingTablesResult.rows.map((row) => row.tableName));
  const missingTables = requiredTables.filter((tableName) => !existingTables.has(tableName));

  if (missingTables.length > 0) {
    throw new Error(
      `OneDB schema is not initialized; missing required tables: ${missingTables.join(', ')}`,
    );
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);

  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
