// Smoke test of the certificate sidecar (scripts/pki/issue-and-renew.sh) in this repository's running
// stack: its own renewal with the after-renew hook, and the two branches that end a run. Start the
// sidecars with short-lived certificates first; a renewal then follows within two and a half minutes
// (docs/operations/pki.md, "Testing renewal"):
//
//   CERT_DURATION=4m docker compose up -d --wait api postgres-cert
//   npm run smoke:renewal
//
// It runs `docker compose` in the current directory, so COMPOSE_PROJECT_NAME and the variables that
// docker-compose.yml requires apply.
//
// Environment:
//   HD_URL      base URL of HD (default https://localhost:3000)
//   HD_CA_FILE  the stack's root certificate (default .pki/root_ca.crt)
//
// Checks, without forcing a renewal (the smoke test of scripts/smoke-tls.ts does that, outside the
// daemon and so without the hook):
// - the daemons of postgres-cert, api-cert and api-db-cert replace their certificate before it expires;
//   the file keeps the owner and mode its reader needs; and the process uses the renewed certificate:
//   PostgreSQL serves it on a new connection, which takes the hook's SIGHUP, HD serves its own and
//   reports its database client certificate in /health. The hook's log line tells a renewal from a
//   certificate that a restarted sidecar issued;
// - a sidecar whose pinned fingerprint is not the CA's refuses to start;
// - a sidecar whose certificate has expired is unhealthy, exits, and issues a new one after its restart:
//   this replaces the certificate and the root of client-cert, so copy them out again afterwards.
//
// It stops before it changes anything when the certificates are not short-lived.
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import type { TLSSocket } from 'node:tls';

const url = new URL(process.env.HD_URL ?? 'https://localhost:3000');
const ca = readFileSync(process.env.HD_CA_FILE ?? '.pki/root_ca.crt');

/** How long a process may take to use a certificate that is on disk. */
const RELOAD_LIMIT_MS = 30_000;
/** The longest remaining lifetime this test waits for; the stack's usual certificates live 24 hours. */
const MAX_WAIT_MS = 15 * 60_000;
/** The sidecar checks its certificate every minute; the rest is for its restart and a new certificate. */
const EXPIRY_LIMIT_MS = 120_000;

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
  if (!condition) failures += 1;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Outcome {
  status: number | null;
  stdout: string;
  output: string;
}

function compose(...args: string[]): Outcome {
  const result = spawnSync('docker', ['compose', ...args], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    output: `${result.stdout}${result.stderr}`,
  };
}

/** Runs a shell command in a running service; a container that is restarting answers with a status other than 0. */
const inService = (service: string, command: string): Outcome =>
  compose('exec', '-T', service, 'sh', '-c', command);

interface CertificateFile {
  certificate: X509Certificate;
  /** `<uid>:<gid> <mode>` of the certificate and of the key. */
  access: string;
}

function readFile(service: string, name: string): CertificateFile {
  const result = inService(
    service,
    `stat -c '%u:%g %a' /certs/${name}.crt /certs/${name}.key && cat /certs/${name}.crt`,
  );
  const [certificateAccess, keyAccess, ...pem] = result.stdout.split('\n');
  if (result.status !== 0)
    throw new Error(`cannot read the certificate of ${service}: ${result.output}`);
  return {
    certificate: new X509Certificate(pem.join('\n')),
    access: `${certificateAccess}, ${keyAccess}`,
  };
}

interface Served {
  fingerprint: string;
  databaseClientNotAfter: string | undefined;
}

/** One new connection to HD: the certificate it serves, and what /health reports. */
async function askHd(): Promise<Served> {
  const { fingerprint, body } = await new Promise<{ fingerprint: string; body: string }>(
    (resolve, reject) => {
      const req = get(
        {
          hostname: url.hostname,
          port: url.port || 443,
          path: '/health',
          ca,
          agent: false,
          timeout: 15_000,
        },
        (res) => {
          const served = (res.socket as TLSSocket).getPeerCertificate().fingerprint256;
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            text += chunk;
          });
          res.on('end', () => resolve({ fingerprint: served, body: text }));
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout on /health')));
      req.on('error', reject);
    },
  );
  const health = JSON.parse(body) as {
    database?: { ssl?: { clientCertificateNotAfter?: string } };
  };
  return { fingerprint, databaseClientNotAfter: health.database?.ssl?.clientCertificateNotAfter };
}

// Runs in HD's host group, the only place that reaches PostgreSQL: PostgreSQL's request for TLS
// (SSLRequest), then a verified handshake, which needs no client certificate. Not HD's /health, which
// reports the certificate of the connection it keeps open.
const POSTGRES_HANDSHAKE = `
const { connect } = require('node:net'), tls = require('node:tls');
const socket = connect(Number(process.env.DB_PORT), process.env.DB_HOST, () => socket.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
socket.once('data', () => {
  const secure = tls.connect({ socket, servername: process.env.DB_HOST, ca: require('node:fs').readFileSync(process.env.DB_SSL_CA) }, () => {
    console.log(secure.getPeerCertificate().fingerprint256);
    secure.destroy();
  });
});`;

function askPostgres(): string {
  const result = compose('exec', '-T', 'api', 'node', '-e', POSTGRES_HANDSHAKE);
  return result.status === 0 ? result.stdout.trim() : result.output.trim();
}

interface Sidecar {
  service: string;
  /** CERT_NAME: the files are /certs/<name>.crt and .key. */
  name: string;
  /** Owner and mode of the certificate and the key, as the reading process needs them. */
  access: string;
  use: string;
  inUse: (certificate: X509Certificate) => Promise<boolean>;
}

const SIDECARS: Sidecar[] = [
  {
    service: 'postgres-cert',
    name: 'tls',
    access: '70:70 644, 70:70 600',
    use: 'PostgreSQL serves it to a new connection',
    inUse: async (certificate) => askPostgres() === certificate.fingerprint256,
  },
  {
    service: 'api-cert',
    name: 'tls',
    // The user of HD's image (CERT_OWNER).
    access: '1000:1000 644, 1000:1000 600',
    use: 'HD serves it to a new connection',
    inUse: async (certificate) => (await askHd()).fingerprint === certificate.fingerprint256,
  },
  {
    service: 'api-db-cert',
    name: 'db-client',
    // The user of HD's image (CERT_OWNER).
    access: '1000:1000 644, 1000:1000 600',
    use: 'HD presents it on new database connections, says /health',
    inUse: async (certificate) =>
      (await askHd()).databaseClientNotAfter === new Date(certificate.validTo).toISOString(),
  },
];

/**
 * Repeats the condition until it holds or the time is up. An error counts as "not yet": a file that is
 * being replaced, a container or HD's pool between two states. The last one is printed when the time is up.
 */
async function within(
  limitMs: number,
  condition: () => Promise<boolean> | boolean,
): Promise<boolean> {
  const deadline = Date.now() + limitMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return true;
      lastError = undefined;
    } catch (error: unknown) {
      lastError = error;
    }
    await pause(2000);
  }
  if (lastError)
    console.log(`     ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  return false;
}

/** The certificate a sidecar starts the test with, and when it was read. */
interface Start {
  sidecar: Sidecar;
  since: string;
  before: X509Certificate;
}

function start(sidecar: Sidecar): Start {
  const since = new Date().toISOString();
  const before = readFile(sidecar.service, sidecar.name).certificate;
  const expiry = new Date(before.validTo);
  console.log(
    `     ${sidecar.service}: ${before.subject.replace(/\n/g, ', ')} until ${expiry.toISOString()}`,
  );
  if (expiry.getTime() - Date.now() > MAX_WAIT_MS) {
    throw new Error(
      `the certificate of ${sidecar.service} lives longer than ${MAX_WAIT_MS / 60_000} minutes; start the sidecars with CERT_DURATION=4m first`,
    );
  }
  return { sidecar, since, before };
}

async function checkRenewal({
  sidecar: { service, name, access, use, inUse },
  since,
  before,
}: Start): Promise<void> {
  const expiry = Date.parse(before.validTo);
  let after = before;
  const renewed = await within(expiry - Date.now(), () => {
    after = readFile(service, name).certificate;
    return after.fingerprint256 !== before.fingerprint256;
  });
  check(
    renewed,
    `${service} has another certificate, ${Math.round((expiry - Date.now()) / 1000)} s before the first one expired`,
  );
  if (!renewed) return;
  // A sidecar whose daemon stopped restarts and issues a certificate too, without the hook.
  check(
    await within(RELOAD_LIMIT_MS, () =>
      compose('logs', '--no-color', '--since', since, service).stdout.includes(
        'renewed certificate for',
      ),
    ),
    `${service}: its daemon renewed it and ran the after-renew hook`,
  );

  check(await within(RELOAD_LIMIT_MS, () => inUse(after)), `${service}: ${use}`);
  const found = readFile(service, name).access;
  check(
    found === access,
    `${service}: certificate and key have owner and mode ${access}${found === access ? '' : `, not ${found}`}`,
  );
}

/**
 * A sidecar of its own, with its files in its own /tmp: nothing of the stack changes. One that ignored
 * the pin would run on, so `timeout` ends it, with a status other than the script's 1.
 */
function checkFingerprintMismatch(): void {
  const result = compose(
    'run',
    '--rm',
    '--no-deps',
    '-T',
    '-e',
    `CA_FINGERPRINT=${'0'.repeat(64)}`,
    '-e',
    'CERT_DIR=/tmp/certs',
    '--entrypoint',
    'timeout',
    'client-cert',
    '30',
    '/bin/sh',
    '/pki/issue-and-renew.sh',
  );
  check(
    result.status === 1 &&
      result.output.includes('but CA_FINGERPRINT pins') &&
      !result.output.includes('issued:'),
    `a sidecar with another CA's fingerprint pinned refuses to start (status ${result.status})`,
  );
}

/**
 * Replaces the certificate of client-cert, which nothing in the stack reads, with one that expired an
 * hour ago and is its own root, so that only the expiry is wrong with it.
 */
async function checkExpiry(): Promise<void> {
  const healthy = (): boolean =>
    inService('client-cert', 'sh /pki/issue-and-renew.sh health').status === 0;
  check(healthy(), 'client-cert is healthy with its own certificate');
  const planted = inService(
    'client-cert',
    [
      'cd /tmp',
      `not_before=$(date -u -d "@$(($(date +%s) - 7200))" +%Y-%m-%dT%H:%M:%SZ)`,
      `not_after=$(date -u -d "@$(($(date +%s) - 3600))" +%Y-%m-%dT%H:%M:%SZ)`,
      'step certificate create hd-dev expired.crt expired.key --profile self-signed --subtle --no-password --insecure --force --not-before "$not_before" --not-after "$not_after"',
      'cat expired.crt > /certs/root_ca.crt',
      'cat expired.crt > /certs/hd-dev.crt',
    ].join(' && '),
  );
  check(
    planted.status === 0,
    `client-cert has an expired certificate${planted.status === 0 ? '' : `: ${planted.output}`}`,
  );
  if (planted.status !== 0) return;
  check(!healthy(), 'client-cert is unhealthy with an expired certificate');

  const since = Date.now();
  const replaced = await within(EXPIRY_LIMIT_MS, healthy);
  check(
    replaced,
    `client-cert exited and issued a new certificate after its restart (${Math.round((Date.now() - since) / 1000)} s)`,
  );
}

async function main(): Promise<void> {
  console.log(`HD at ${url.origin}, with the sidecars of its stack`);
  const starts = SIDECARS.map(start);
  checkFingerprintMismatch();
  // The waits run side by side: each lasts minutes, and none disturbs another.
  await Promise.all([checkExpiry(), ...starts.map(checkRenewal)]);

  if (failures > 0) {
    throw new Error(`${failures} check(s) failed`);
  }
  console.log('all checks passed');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
