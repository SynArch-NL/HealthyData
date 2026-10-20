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
//
// Checks: the certificate chains to the root and matches the host name; plain HTTP is not served;
// /health is public and reports enforced authentication, required TLS and the served certificate's
// expiry; a request without, or with a wrong, credential gets the same 401 with
// WWW-Authenticate: Bearer; the credential gets 200; and, when asked, a renewed certificate is
// served to new connections while a connection opened before the renewal keeps working.
// The database checks of the plan (verify-full and client certificates) arrive with phase 1b.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { Agent, request } from 'node:https';
import type { TLSSocket } from 'node:tls';

const DEVELOPMENT_CREDENTIAL = 'hd-dev.development-only-secret-of-the-hd-dev-stack';
const url = new URL(process.env.HD_URL ?? 'https://localhost:3000');
const ca = readFileSync(process.env.HD_CA_FILE ?? '.pki/root_ca.crt');
const credential = process.env.HD_SMOKE_CREDENTIAL || DEVELOPMENT_CREDENTIAL;
const renewCommand = process.env.HD_RENEW_COMMAND ?? '';
const renewWaitMs = Number(process.env.HD_RENEW_WAIT_MS ?? 0);
const renewTimeoutMs = Number(process.env.HD_RENEW_TIMEOUT_MS ?? 60_000);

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

async function main(): Promise<void> {
  console.log(`HD at ${url.origin}`);

  const health = await call('/health');
  check(health.authorized, `the certificate chains to the root and matches ${url.hostname} (${health.protocol})`);
  const notAfter = new Date(health.validTo);
  check(notAfter.getTime() > Date.now(), `the certificate is valid until ${notAfter.toISOString()}`);
  check(await plainHttpIsRefused(), 'plain HTTP is not served');

  const status = JSON.parse(health.body) as { authentication?: { mode?: string }; tls?: { mode?: string; clientCertificates?: string; notAfter?: string } };
  check(health.status === 200, '/health answers 200 without credentials');
  check(status.authentication?.mode === 'enforced', `/health reports authentication.mode = ${status.authentication?.mode}`);
  check(status.tls?.mode === 'required', `/health reports tls.mode = ${status.tls?.mode}, clientCertificates = ${status.tls?.clientCertificates}`);
  check(status.tls?.notAfter === notAfter.toISOString(), `/health reports the served certificate's expiry (${status.tls?.notAfter})`);

  const anonymous = await call('/triples?limit=1');
  const [clientId] = credential.split('.');
  const wrong = await call('/triples?limit=1', { authorization: `Bearer ${clientId}.not-the-secret` });
  check(anonymous.status === 401 && anonymous.headers['www-authenticate'] === 'Bearer', 'GET /triples without credentials answers 401 with WWW-Authenticate: Bearer');
  check(wrong.status === 401 && withoutTimestamp(wrong.body) === withoutTimestamp(anonymous.body), 'a wrong secret gets the same 401');
  check((await call('/triples?limit=1', { authorization: `Bearer ${credential}` })).status === 200, `GET /triples with the credential of ${clientId} answers 200`);

  if (renewCommand || renewWaitMs > 0) {
    await checkRenewal();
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
