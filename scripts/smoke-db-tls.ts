// Database half of the TLS smoke test (phase 1b.1 of the authentication plan). It runs inside HD's
// host group, the only place PostgreSQL can be reached from, with HD's own configuration and TLS
// mapping (parseEnv, pgSslOptions):
//
//   docker compose exec -T api npx tsx scripts/smoke-db-tls.ts
//
// `npm run smoke:tls` runs it through HD_DB_CHECK_COMMAND. Checks against the stack's PostgreSQL:
// HD's settings connect with verify-full and the client certificate, and PostgreSQL sees TLS and
// the certificate's subject; the same connection without the certificate is refused (pg_hba method
// cert); the server certificate is verified (without the stack's root, and by IP address without
// DB_SSL_SERVERNAME, the handshake fails; by IP address with DB_SSL_SERVERNAME=<DB_HOST> it
// succeeds); a connection without TLS is refused.
import { lookup } from 'node:dns/promises';
import type { ConnectionOptions } from 'node:tls';

import { Client, type ClientConfig } from 'pg';

import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { type AppConfig, parseEnv } from '../src/validation/env.schema';

interface SessionRow {
  user: string;
  ssl: boolean;
  version: string | null;
  clientDn: string | null;
}

type Attempt = { ok: true; row: SessionRow } | { ok: false; error: string };

const config = parseEnv(process.env);
let failures = 0;

function check(condition: boolean, message: string): void {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
  if (!condition) failures += 1;
}

async function attempt(overrides: Partial<ClientConfig> & { settings?: Partial<AppConfig> }): Promise<Attempt> {
  const { settings, ...connection } = overrides;
  const client = new Client({
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    connectionTimeoutMillis: 10_000,
    ssl: pgSslOptions({ ...config, ...settings }),
    ...connection,
  });
  // A refused connection also reports on the client; the promise below carries the error.
  client.on('error', () => undefined);

  try {
    await client.connect();
    const result = await client.query<SessionRow>(
      'SELECT current_user AS "user", s.ssl, s.version, s.client_dn AS "clientDn" FROM pg_stat_ssl s WHERE s.pid = pg_backend_pid()',
    );
    return { ok: true, row: result.rows[0]! };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await client.end().catch(() => undefined);
  }
}

function describe(result: Attempt): string {
  return result.ok ? `connected as ${result.row.user}` : result.error;
}

async function main(): Promise<void> {
  console.log(`PostgreSQL at ${config.DB_HOST}:${config.DB_PORT}, database ${config.DB_NAME}, role ${config.DB_USER}`);
  check(config.DB_SSL_MODE === 'verify-full', `HD is configured with DB_SSL_MODE=${config.DB_SSL_MODE}`);
  check(config.DB_SSL_CERT !== '' && config.DB_PASSWORD === '', `HD presents a client certificate (${config.DB_SSL_CERT}) and has no password`);

  const own = await attempt({});
  check(own.ok && own.row.ssl && own.row.user === config.DB_USER, `HD's settings connect over TLS as ${config.DB_USER} (${own.ok ? own.row.version : own.error})`);
  check(own.ok && (own.row.clientDn ?? '').includes(`CN=${config.DB_USER}`), `PostgreSQL sees the client certificate ${own.ok ? own.row.clientDn : '-'}`);

  const withoutCertificate = await attempt({ settings: { DB_SSL_CERT: '', DB_SSL_KEY: '' } });
  check(!withoutCertificate.ok && withoutCertificate.error.includes('certificate'), `without the client certificate PostgreSQL refuses the role (${describe(withoutCertificate)})`);

  const options = pgSslOptions(config) as ConnectionOptions;
  const { ca: _ca, ...withoutRoot } = options;
  const untrusted = await attempt({ ssl: withoutRoot });
  check(!untrusted.ok, `without the stack's root the server certificate is not trusted (${describe(untrusted)})`);

  // As if DB_HOST held the address: the certificate names no IP address.
  const { address } = await lookup(config.DB_HOST);
  const byAddress = await attempt({ host: address, settings: { DB_HOST: address } });
  check(!byAddress.ok && byAddress.error.includes(`IP: ${address} is not in the cert's list`), `DB_HOST=${address} does not match the certificate (${describe(byAddress)})`);
  const byAddressWithName = await attempt({ host: address, settings: { DB_HOST: address, DB_SSL_SERVERNAME: config.DB_HOST } });
  check(byAddressWithName.ok, `DB_HOST=${address} with DB_SSL_SERVERNAME=${config.DB_HOST} matches the certificate (${describe(byAddressWithName)})`);

  const plain = await attempt({ ssl: false });
  check(!plain.ok && plain.error.includes('no encryption'), `a connection without TLS is refused (${describe(plain)})`);

  if (failures > 0) {
    throw new Error(`${failures} database check(s) failed`);
  }
  console.log('all database checks passed');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
