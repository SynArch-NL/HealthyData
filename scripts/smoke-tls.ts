// Smoke test of HD's HTTPS listener and client authentication against a running stack
// (docs/architecture/authentication-implementation-plan.md, "Test and CI").
//
//   HD_URL=https://localhost:3000 HD_CA_FILE=.pki/root_ca.crt npm run smoke:tls
//
// Environment:
//   HD_URL              base URL of HD (default https://localhost:3000)
//   HD_CA_FILE          the stack's root certificate (default .pki/root_ca.crt)
//   HD_SMOKE_CREDENTIAL <clientId>.<secret> of a client with triples:read (default: the development
//                       client of HD's own stack, whose secret is public)
//   HD_RENEW_COMMAND    optional shell command that renews HD's certificate now, for example
//                       docker compose exec -T api-cert step ca renew --force /certs/tls.crt /certs/tls.key
//   HD_RENEW_WAIT_MS    without HD_RENEW_COMMAND: wait this long for the sidecar's own renewal
//                       (CERT_DURATION=10m renews after about 6.5 minutes); default 0, no renewal check
//   HD_RENEW_TIMEOUT_MS how long a forced renewal may take to be served (default 60000)
//   HD_DB_SSL_MODE      the DB_SSL_MODE /health must report (default verify-full, with both
//                       certificates' expiry); empty skips the database part of /health
//   HD_DB_CHECK_COMMAND optional shell command that runs scripts/smoke-db-tls.ts in HD's host group,
//                       for example docker compose exec -T api npx tsx scripts/smoke-db-tls.ts
//   HD_DB_RENEW_COMMAND optional shell command that renews HD's database client certificate now,
//                       for example
//                       docker compose exec -T api-db-cert step ca renew --force /certs/db-client.crt /certs/db-client.key
//
// Checks: the certificate chains to the root and matches the host name; plain HTTP is not served;
// /health is public and reports enforced authentication, required TLS and the served certificate's
// expiry, and the database connection's mode and certificates; a request without, or with a wrong,
// credential gets the same 401 with WWW-Authenticate: Bearer; the credential gets 200; when asked,
// a renewed certificate is served to new connections while a connection opened before the renewal
// keeps working; scripts/smoke-db-tls.ts passes against the stack's PostgreSQL (verify-full, pg_hba
// method cert); and a renewed database client certificate moves HD to a new pool while requests
// keep running, none of them failing.
import { exec, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { Agent, request } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { promisify } from 'node:util';

const DEVELOPMENT_CREDENTIAL = 'hd-dev.development-only-secret-of-the-hd-dev-stack';
const url = new URL(process.env.HD_URL ?? 'https://localhost:3000');
const ca = readFileSync(process.env.HD_CA_FILE ?? '.pki/root_ca.crt');
const credential = process.env.HD_SMOKE_CREDENTIAL || DEVELOPMENT_CREDENTIAL;
const renewCommand = process.env.HD_RENEW_COMMAND ?? '';
const renewWaitMs = Number(process.env.HD_RENEW_WAIT_MS ?? 0);
const renewTimeoutMs = Number(process.env.HD_RENEW_TIMEOUT_MS ?? 60_000);
const expectedDbSslMode = process.env.HD_DB_SSL_MODE ?? 'verify-full';
const dbCheckCommand = process.env.HD_DB_CHECK_COMMAND ?? '';
const dbRenewCommand = process.env.HD_DB_RENEW_COMMAND ?? '';
const execAsync = promisify(exec);

interface DatabaseSsl {
  mode?: string;
  serverCertificateNotAfter?: string | null;
  clientCertificateNotAfter?: string | null;
}

interface Response {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  fingerprint: string;
  validTo: string;
  authorized: boolean;
  protocol: string | null;
  reused: boolean;
  localPort: number | undefined;
}

function call(path: string, headers: Record<string, string> = {}, agent: Agent | false = false): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: url.hostname, port: url.port || 443, path, headers, ca, agent, timeout: 15_000 }, (res) => {
      const socket = res.socket as TLSSocket;
      const certificate = socket.getPeerCertificate();
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body,
        fingerprint: certificate.fingerprint256,
        validTo: certificate.valid_to,
        authorized: socket.authorized,
        protocol: socket.getProtocol(),
        reused: req.reusedSocket,
        localPort: socket.localPort,
      }));
    });
    req.on('timeout', () => req.destroy(new Error(`timeout on ${path}`)));
    req.on('error', reject);
    req.end();
  });
}

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
  if (!condition) failures += 1;
}

function withoutTimestamp(body: string): string {
  const { timestamp: _timestamp, ...rest } = JSON.parse(body) as Record<string, unknown>;
  return JSON.stringify(rest);
}

async function plainHttpIsRefused(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = httpGet({ hostname: url.hostname, port: url.port || 443, path: '/health', timeout: 5000 }, (res) => {
      res.resume();
      resolve(false);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(true));
  });
}

async function servedFingerprint(): Promise<string> {
  return (await call('/health')).fingerprint;
}

async function checkRenewal(): Promise<void> {
  // One socket, kept busy: Fastify closes a keep-alive connection after 72 idle seconds.
  const keepAlive = new Agent({ keepAlive: true, maxSockets: 1 });
  const first = await call('/health', {}, keepAlive);
  const before = first.fingerprint;
  console.log(`     serving ${before} until ${first.validTo}; keep-alive connection from local port ${first.localPort}`);

  if (renewCommand) {
    console.log(`     renewing: ${renewCommand}`);
    execSync(renewCommand, { stdio: 'inherit' });
  }

  const deadline = Date.now() + (renewCommand ? renewTimeoutMs : renewWaitMs);
  let after = before;
  let kept = true;
  while (after === before && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, renewCommand ? 1000 : 15_000));
    const onOpen = await call('/health', {}, keepAlive);
    kept &&= onOpen.status === 200 && onOpen.reused && onOpen.localPort === first.localPort;
    after = await servedFingerprint();
  }

  check(after !== before, `a new connection gets the renewed certificate (${after})`);
  const fresh = await call('/health');
  const health = JSON.parse(fresh.body) as { tls?: { notAfter?: string } };
  check(fresh.authorized && fresh.status === 200, 'the renewed certificate chains to the root');
  check(health.tls?.notAfter === new Date(fresh.validTo).toISOString(), `/health reports the renewed certificate's expiry (${health.tls?.notAfter})`);
  const onOpen = await call('/health', {}, keepAlive);
  check(kept && onOpen.status === 200 && onOpen.reused && onOpen.localPort === first.localPort && onOpen.fingerprint === before,
    'the connection opened before the renewal keeps working with its session');
  keepAlive.destroy();
}

function isFuture(value: string | null | undefined): boolean {
  return typeof value === 'string' && new Date(value).toISOString() === value && Date.parse(value) > Date.now();
}

async function databaseSsl(): Promise<DatabaseSsl | undefined> {
  const health = await call('/health');
  return (JSON.parse(health.body) as { database?: { ssl?: DatabaseSsl } }).database?.ssl;
}

/**
 * Renews HD's database client certificate while requests that read the database keep running, and
 * checks that /health then reports the renewed certificate (HD has moved to a new pool) and that
 * no request failed.
 */
async function checkDatabaseRenewal(): Promise<void> {
  const before = (await databaseSsl())?.clientCertificateNotAfter;
  console.log(`     database client certificate valid until ${before}`);

  const agent = new Agent({ keepAlive: true, maxSockets: 4 });
  const outcomes = { ok: 0, failed: [] as string[], afterRotation: 0 };
  let rotated = false;
  let running = true;
  const worker = async () => {
    while (running) {
      try {
        const response = await call('/triples?limit=1', { authorization: `Bearer ${credential}` }, agent);
        if (response.status === 200) {
          outcomes.ok += 1;
          if (rotated) outcomes.afterRotation += 1;
        } else {
          outcomes.failed.push(`${response.status} ${response.body.slice(0, 200)}`);
        }
      } catch (error: unknown) {
        outcomes.failed.push(error instanceof Error ? error.message : String(error));
      }
    }
  };
  const workers = Array.from({ length: 4 }, worker);

  await new Promise((resolve) => setTimeout(resolve, 1000));
  console.log(`     renewing: ${dbRenewCommand}`);
  const renewal = await execAsync(dbRenewCommand).then(() => '', (error: Error) => error.message);
  check(renewal === '', `the database client certificate was renewed${renewal ? ` (${renewal})` : ''}`);

  const deadline = Date.now() + renewTimeoutMs;
  let after = before;
  while (after === before && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    after = (await databaseSsl())?.clientCertificateNotAfter;
  }
  rotated = after !== before;
  // Requests on the new pool, while the old one ends.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  running = false;
  await Promise.all(workers);
  agent.destroy();

  check(rotated && isFuture(after), `/health reports the renewed database client certificate, valid until ${after}`);
  check(outcomes.failed.length === 0 && outcomes.ok > 0 && outcomes.afterRotation > 0,
    `${outcomes.ok} requests reading the database during the renewal, ${outcomes.afterRotation} after the new pool took over, ${outcomes.failed.length} failed${outcomes.failed.length ? `: ${outcomes.failed.slice(0, 3).join('; ')}` : ''}`);
}

async function main(): Promise<void> {
  console.log(`HD at ${url.origin}`);

  const health = await call('/health');
  check(health.authorized, `the certificate chains to the root and matches ${url.hostname} (${health.protocol})`);
  const notAfter = new Date(health.validTo);
  check(notAfter.getTime() > Date.now(), `the certificate is valid until ${notAfter.toISOString()}`);
  check(await plainHttpIsRefused(), 'plain HTTP is not served');

  const status = JSON.parse(health.body) as {
    authentication?: { mode?: string };
    tls?: { mode?: string; clientCertificates?: string; notAfter?: string };
    database?: { ssl?: DatabaseSsl };
  };
  check(health.status === 200, '/health answers 200 without credentials');
  check(status.authentication?.mode === 'enforced', `/health reports authentication.mode = ${status.authentication?.mode}`);
  check(status.tls?.mode === 'required', `/health reports tls.mode = ${status.tls?.mode}, clientCertificates = ${status.tls?.clientCertificates}`);
  check(status.tls?.notAfter === notAfter.toISOString(), `/health reports the served certificate's expiry (${status.tls?.notAfter})`);
  if (expectedDbSslMode) {
    const ssl = status.database?.ssl;
    check(ssl?.mode === expectedDbSslMode, `/health reports database.ssl.mode = ${ssl?.mode}`);
    check(isFuture(ssl?.serverCertificateNotAfter), `/health reports PostgreSQL's certificate valid until ${ssl?.serverCertificateNotAfter}`);
    check(isFuture(ssl?.clientCertificateNotAfter), `/health reports HD's database client certificate valid until ${ssl?.clientCertificateNotAfter}`);
  }

  const anonymous = await call('/triples?limit=1');
  const [clientId] = credential.split('.');
  const wrong = await call('/triples?limit=1', { authorization: `Bearer ${clientId}.not-the-secret` });
  check(anonymous.status === 401 && anonymous.headers['www-authenticate'] === 'Bearer', 'GET /triples without credentials answers 401 with WWW-Authenticate: Bearer');
  check(wrong.status === 401 && withoutTimestamp(wrong.body) === withoutTimestamp(anonymous.body), 'a wrong secret gets the same 401');
  check((await call('/triples?limit=1', { authorization: `Bearer ${credential}` })).status === 200, `GET /triples with the credential of ${clientId} answers 200`);

  if (renewCommand || renewWaitMs > 0) {
    await checkRenewal();
  }

  if (dbCheckCommand) {
    console.log(`     database checks: ${dbCheckCommand}`);
    let passed = true;
    try {
      execSync(dbCheckCommand, { stdio: 'inherit' });
    } catch {
      passed = false;
    }
    check(passed, 'the database connection uses verify-full and the client certificate (scripts/smoke-db-tls.ts)');
  }

  if (dbRenewCommand) {
    await checkDatabaseRenewal();
  }

  if (failures > 0) {
    throw new Error(`${failures} check(s) failed`);
  }
  console.log('all checks passed');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
