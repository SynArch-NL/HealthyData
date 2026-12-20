// Smoke test of HD's HTTPS listener and client authentication against a running stack
// (docs/architecture/authentication-implementation-plan.md, "Test and CI").
//
//   HD_URL=https://localhost:3000 HD_CA_FILE=.pki/root_ca.crt npm run smoke:tls
//
// Environment:
//   HD_URL              base URL of HD (default https://localhost:3000)
//   HD_CA_FILE          the stack's root certificate (default .pki/root_ca.crt)
//   HD_SMOKE_CREDENTIAL <clientId>.<secret> of a client with triples:read; required. HD's stack gives
//                       hd-dev a secret only through HD_AUTH_CLIENTS: its HD runs under production,
//                       which refuses the public development secret
//   HD_RENEW_COMMAND    optional shell command that renews HD's certificate now, for example
//                       docker compose exec -T api-cert step ca renew --force /certs/tls.crt /certs/tls.key
//   HD_RENEW_WAIT_MS    without HD_RENEW_COMMAND: wait this long for the sidecar's own renewal
//                       (CERT_DURATION=10m renews after about 6 minutes); default 0, no renewal check
//   HD_RENEW_TIMEOUT_MS how long a forced renewal may take to be served (default 60000)
//   HD_DB_SSL_MODE      the DB_SSL_MODE /health must report (default verify-full, with both
//                       certificates' expiry); empty skips the database part of /health
//   HD_DB_CHECK_COMMAND optional shell command that runs scripts/smoke-db-tls.ts in HD's host group,
//                       for example docker compose run --rm --no-deps -T tools npx tsx scripts/smoke-db-tls.ts
//   HD_DB_RENEW_COMMAND optional shell command that renews HD's database client certificate now,
//                       for example
//                       docker compose exec -T api-db-cert step ca renew --force /certs/db-client.crt /certs/db-client.key
//   HD_CLIENT_CERT_FILE, HD_CLIENT_KEY_FILE
//                       a client certificate of the stack's CA and its key, whose CN is the
//                       certificateSubject of the client of HD_SMOKE_CREDENTIAL (HD's stack: hd-dev,
//                       copied out of client-cert); needed when HD asks for client certificates
//   HD_CLIENT_CERT_MODE the tls.clientCertificates /health must report: off, optional or required
//                       (default optional with HD_CLIENT_CERT_FILE, off without)
//   HD_CA_POLICY_REFUSAL_COMMAND
//                       optional shell commands, one per line, each asking the stack's CA for a
//                       certificate with a name outside its policy; each must be refused. step-ca
//                       checks the DNS SANs first, so a CN outside the list needs an allowed SAN
//   HD_WRITE_CHECK      true: also write, change and delete triples through every write route, as a
//                       client with triples:write, triples:transaction and shapes:write. Only for a
//                       stack whose data may change: the triples are deleted again, but the values they
//                       used stay in the value tables, as after every delete of HD
//
// Checks: the certificate chains to the root and matches the host name; plain HTTP is not served;
// /health is public and reports enforced authentication, required TLS and the served certificate's
// expiry, and the database connection's mode and certificates; a request without, or with a wrong,
// credential gets the same 401 with WWW-Authenticate: Bearer; the credential gets 200; when asked,
// a renewed certificate is served to new connections while a connection opened before the renewal
// keeps working; scripts/smoke-db-tls.ts passes against the stack's PostgreSQL (verify-full, pg_hba
// method cert); and a renewed database client certificate moves HD to a new pool while requests
// keep running, none of them failing. With client certificates: the certificate alone
// authenticates; under optional a bearer credential does too and a certificate of another CA is
// ignored, under required a bearer credential alone and a certificate of another CA get the 401.
// When asked, the CA refuses a name outside its policy. In every mode, the global ValidationPipe
// refuses a query field that TripleQueryDto does not declare, which shows that the stack's build
// carries the decorator metadata the pipe needs (docs/api/api-layer.md). When asked, HD's
// write paths run against the stack's PostgreSQL, where HD is onedb_api by its own login and grants:
// a validated batch with a shape, a best-effort batch, a single write, and a transaction with a delete
// and an insert, each also with a write that the shape refuses.
import { exec, execFileSync, execSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { Agent, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { promisify } from 'node:util';

const url = new URL(process.env.HD_URL ?? 'https://localhost:3000');
const ca = readFileSync(process.env.HD_CA_FILE ?? '.pki/root_ca.crt');
const credential = process.env.HD_SMOKE_CREDENTIAL ?? '';
if (!credential) {
  console.error(
    'HD_SMOKE_CREDENTIAL is required: <clientId>.<secret> of a client with triples:read (README, "Local Docker workflow")',
  );
  process.exit(1);
}
const renewCommand = process.env.HD_RENEW_COMMAND ?? '';
const renewWaitMs = Number(process.env.HD_RENEW_WAIT_MS ?? 0);
const renewTimeoutMs = Number(process.env.HD_RENEW_TIMEOUT_MS ?? 60_000);
const expectedDbSslMode = process.env.HD_DB_SSL_MODE ?? 'verify-full';
const dbCheckCommand = process.env.HD_DB_CHECK_COMMAND ?? '';
const dbRenewCommand = process.env.HD_DB_RENEW_COMMAND ?? '';
const policyRefusalCommands = (process.env.HD_CA_POLICY_REFUSAL_COMMAND ?? '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);
const writeCheck = process.env.HD_WRITE_CHECK === 'true';
const execAsync = promisify(exec);

interface ClientCertificate {
  cert: Buffer;
  key: Buffer;
}

const clientCertificate: ClientCertificate | undefined = process.env.HD_CLIENT_CERT_FILE
  ? {
      cert: readFileSync(process.env.HD_CLIENT_CERT_FILE),
      key: readFileSync(process.env.HD_CLIENT_KEY_FILE ?? ''),
    }
  : undefined;
const expectedClientCertMode =
  process.env.HD_CLIENT_CERT_MODE || (clientCertificate ? 'optional' : 'off');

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

/** A GET, or a POST of `body` as JSON. */
function call(
  path: string,
  headers: Record<string, string> = {},
  agent: Agent | false = false,
  certificate?: ClientCertificate,
  body?: object,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const tls = certificate ? { cert: certificate.cert, key: certificate.key } : {};
    const post = body
      ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' } }
      : { headers };
    const req = request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path,
        ca,
        ...tls,
        ...post,
        agent,
        timeout: 15_000,
      },
      (res) => {
        const socket = res.socket as TLSSocket;
        const certificate = socket.getPeerCertificate();
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            fingerprint: certificate.fingerprint256,
            validTo: certificate.valid_to,
            authorized: socket.authorized,
            protocol: socket.getProtocol(),
            reused: req.reusedSocket,
            localPort: socket.localPort,
          }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error(`timeout on ${path}`)));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

/** As the client under test: by its certificate when HD requires one, otherwise by its secret. */
function callAsClient(path: string, body?: object): Promise<Response> {
  return expectedClientCertMode === 'required' && clientCertificate
    ? call(path, {}, false, clientCertificate, body)
    : call(path, { authorization: `Bearer ${credential}` }, false, undefined, body);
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
    const req = httpGet(
      { hostname: url.hostname, port: url.port || 443, path: '/health', timeout: 5000 },
      (res) => {
        res.resume();
        resolve(false);
      },
    );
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
  console.log(
    `     serving ${before} until ${first.validTo}; keep-alive connection from local port ${first.localPort}`,
  );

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
  check(
    health.tls?.notAfter === new Date(fresh.validTo).toISOString(),
    `/health reports the renewed certificate's expiry (${health.tls?.notAfter})`,
  );
  const onOpen = await call('/health', {}, keepAlive);
  check(
    kept &&
      onOpen.status === 200 &&
      onOpen.reused &&
      onOpen.localPort === first.localPort &&
      onOpen.fingerprint === before,
    'the connection opened before the renewal keeps working with its session',
  );
  keepAlive.destroy();
}

function isFuture(value: string | null | undefined): boolean {
  return (
    typeof value === 'string' &&
    new Date(value).toISOString() === value &&
    Date.parse(value) > Date.now()
  );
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
        // The client certificate when HD asks for one, so the load runs under required too.
        const response =
          expectedClientCertMode !== 'off' && clientCertificate
            ? await call('/triples?limit=1', {}, agent, clientCertificate)
            : await call('/triples?limit=1', { authorization: `Bearer ${credential}` }, agent);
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
  const renewal = await execAsync(dbRenewCommand).then(
    () => '',
    (error: Error) => error.message,
  );
  check(
    renewal === '',
    `the database client certificate was renewed${renewal ? ` (${renewal})` : ''}`,
  );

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

  check(
    rotated && isFuture(after),
    `/health reports the renewed database client certificate, valid until ${after}`,
  );
  check(
    outcomes.failed.length === 0 && outcomes.ok > 0 && outcomes.afterRotation > 0,
    `${outcomes.ok} requests reading the database during the renewal, ${outcomes.afterRotation} after the new pool took over, ${outcomes.failed.length} failed${outcomes.failed.length ? `: ${outcomes.failed.slice(0, 3).join('; ')}` : ''}`,
  );
}

/** A self-signed certificate with the same CN as the client certificate: a certificate of another CA. */
function foreignCertificate(commonName: string): ClientCertificate {
  const dir = mkdtempSync(join(tmpdir(), 'hd-smoke-foreign-'));
  try {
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
        '-days',
        '1',
        '-keyout',
        join(dir, 'foreign.key'),
        '-out',
        join(dir, 'foreign.crt'),
        '-subj',
        `/CN=${commonName}`,
        '-addext',
        'extendedKeyUsage=clientAuth',
      ],
      { stdio: 'ignore' },
    );
    return {
      cert: readFileSync(join(dir, 'foreign.crt')),
      key: readFileSync(join(dir, 'foreign.key')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The global ValidationPipe refuses a query field that TripleQueryDto does not declare
 * (forbidNonWhitelisted). It finds that DTO through decorator metadata: a runner that emits none
 * lets the request through, and the request mapper, which reads only the fields it knows, answers 200.
 */
async function checkDtoValidation(): Promise<void> {
  const response = await callAsClient('/triples?limit=1&unknown=1');
  let message: unknown;
  try {
    message = (JSON.parse(response.body) as { message?: unknown }).message;
  } catch {
    message = response.body.slice(0, 200);
  }
  check(
    response.status === 400 && message === 'property unknown should not exist',
    `GET /triples with an unknown query field answers 400 from the ValidationPipe (${response.status}: ${String(message)})`,
  );
}

/**
 * HD's write paths, with terms of their own per run: a value of each kind that storage treats in its own
 * way, and a shape that allows one name, of lower-case letters. Each route also gets a write that the
 * shape refuses, so the 2xx answers are those of writes that HD validated. The shape's `sh:pattern`
 * makes the stack's build run the worker's pattern check, whose parser (`ret`) the tests only run as
 * SWC compiles it: if the build could not load the parser, the shape would be refused with a 400.
 */
async function checkWrites(): Promise<void> {
  const run = `urn:healthydata:smoke:${randomUUID()}`;
  const iri = (value: string) => ({ term: `<${value}>` });
  const triple = (subject: string, predicate: string, object: { term: string }) => ({
    subject: iri(subject),
    predicate: iri(predicate),
    object,
  });
  const name = (value: string) =>
    triple(`${run}:subject`, `${run}:name`, { term: JSON.stringify(value) });
  const value = (term: string) => triple(`${run}:subject`, `${run}:value`, { term });
  const SH = 'http://www.w3.org/ns/shacl#';
  const XSD = 'http://www.w3.org/2001/XMLSchema#';
  const shape = [
    triple(
      `${run}:shape`,
      'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
      iri(`${SH}NodeShape`),
    ),
    triple(`${run}:shape`, `${SH}targetNode`, iri(`${run}:subject`)),
    triple(`${run}:shape`, `${SH}property`, iri(`${run}:property`)),
    triple(`${run}:property`, `${SH}path`, iri(`${run}:name`)),
    triple(`${run}:property`, `${SH}maxCount`, { term: `"1"^^<${XSD}integer>` }),
    triple(`${run}:property`, `${SH}pattern`, { term: JSON.stringify('^[a-z]+$') }),
  ];
  const values = [
    `<${run}:other>`,
    '"tekst"@nl',
    `"https://example.org/"^^<${XSD}anyURI>`,
    `"1.5"^^<${XSD}decimal>`,
    `"2026-01-31T12:00:00Z"^^<${XSD}dateTime>`,
  ].map(value);

  const post = async (path: string, body: object) => {
    const response = await callAsClient(path, body);
    return {
      status: response.status,
      body: JSON.parse(response.body) as Record<string, unknown>,
      text: response.body.slice(0, 300),
    };
  };
  /** Refused by the stored shape, and not for another reason: the answer holds the report. */
  const violates = (response: { status: number; body: Record<string, unknown> }): boolean =>
    response.status === 400 &&
    Array.isArray(response.body.errors) &&
    response.body.errors.length > 0;
  const storedIds = async (): Promise<string[]> => {
    const ids: string[] = [];
    for (const subject of ['subject', 'shape', 'property']) {
      const response = await callAsClient(
        `/triples?limit=100&subjectType=uri&subjectValue=${encodeURIComponent(`${run}:${subject}`)}`,
      );
      if (response.status !== 200)
        throw new Error(`GET /triples answers ${response.status}: ${response.body.slice(0, 300)}`);
      ids.push(
        ...(JSON.parse(response.body) as { items: { tripleId: string }[] }).items.map(
          (item) => item.tripleId,
        ),
      );
    }
    return ids;
  };
  /** The dry run, then the commit with the hash it returned. */
  const transaction = async (change: { deleteTripleIds: string[]; insert: object[] }) => {
    const preview = await post('/triples/transaction', { ...change, dryRun: true });
    if (preview.status !== 200) return preview;
    return post('/triples/transaction', {
      ...change,
      dryRun: false,
      expectedStateHash: preview.body.expectedStateHash,
    });
  };

  try {
    const batch = await post('/triples/batch', {
      mode: 'all-or-nothing',
      items: [...shape, name('first'), ...values],
    });
    check(
      batch.status === 201 && batch.body.succeeded === shape.length + 1 + values.length,
      `POST /triples/batch stores a shape and data that conforms (${batch.status}${batch.status === 201 ? '' : `: ${batch.text}`})`,
    );
    const refusedBatch = await post('/triples/batch', {
      mode: 'all-or-nothing',
      items: [name('second'), value('"not stored"')],
    });
    check(
      violates(refusedBatch),
      `POST /triples/batch refuses data that violates the stored shape (${refusedBatch.status})`,
    );

    const bestEffort = await post('/triples/batch', {
      mode: 'best-effort',
      items: [name('second'), value('"best effort"')],
    });
    check(
      bestEffort.body.succeeded === 1 && bestEffort.body.failed === 1,
      `a best-effort batch stores the item that conforms and not the other (${bestEffort.status}${bestEffort.body.succeeded === 1 ? '' : `: ${bestEffort.text}`})`,
    );

    const single = await post('/triples', value('"single"'));
    check(
      single.status === 201,
      `POST /triples stores a triple (${single.status}${single.status === 201 ? '' : `: ${single.text}`})`,
    );
    const refused = await post('/triples', name('second'));
    check(
      violates(refused),
      `POST /triples refuses a triple that violates the stored shape (${refused.status})`,
    );

    const first = await callAsClient(
      `/triples?subjectType=uri&subjectValue=${encodeURIComponent(`${run}:subject`)}&predicateType=uri&predicateValue=${encodeURIComponent(`${run}:name`)}`,
    );
    const names = (JSON.parse(first.body) as { items?: { tripleId: string }[] }).items ?? [];
    const addOnly = await transaction({ deleteTripleIds: [], insert: [name('second')] });
    check(violates(addOnly), `POST /triples/transaction refuses a second name (${addOnly.status})`);
    const replaced = await transaction({
      deleteTripleIds: names.map((item) => item.tripleId),
      insert: [name('second')],
    });
    check(
      names.length === 1 &&
        replaced.status === 200 &&
        replaced.body.deletedCount === 1 &&
        replaced.body.insertedCount === 1,
      `POST /triples/transaction replaces the name, after a dry run (${replaced.status}${replaced.status === 200 ? '' : `: ${replaced.text}`})`,
    );
  } finally {
    const ids = await storedIds();
    const removed =
      ids.length > 0 ? await transaction({ deleteTripleIds: ids, insert: [] }) : undefined;
    const left = (await storedIds()).length;
    // The shape, the second name, the values of the batch, and those of the best-effort and the single write.
    const expected = shape.length + 1 + values.length + 2;
    check(
      ids.length === expected && removed?.status === 200 && left === 0,
      `POST /triples/transaction deletes the ${ids.length} triples of this check (expected ${expected}, ${left} left${removed && removed.status !== 200 ? `, ${removed.status}: ${removed.text}` : ''})`,
    );
  }
}

/** Client certificates (phase 1b.2), against the mode /health reports. */
async function checkClientCertificates(anonymousBody: string): Promise<void> {
  if (!clientCertificate) {
    check(
      false,
      `HD asks for client certificates (${expectedClientCertMode}); set HD_CLIENT_CERT_FILE and HD_CLIENT_KEY_FILE`,
    );
    return;
  }
  const subject = new X509Certificate(clientCertificate.cert).subject.replace(/\n/g, ', ');
  const commonName = /(?:^|, )CN=([^,]+)/.exec(subject)?.[1] ?? '';
  const bearer = { authorization: `Bearer ${credential}` };
  const foreign = foreignCertificate(commonName);

  check(
    (await call('/triples?limit=1', {}, false, clientCertificate)).status === 200,
    `GET /triples with the client certificate of ${commonName} alone answers 200`,
  );
  if (expectedClientCertMode === 'optional') {
    check(
      (await call('/triples?limit=1', bearer, false, clientCertificate)).status === 200,
      'the client certificate with the bearer credential of the same client answers 200',
    );
    check(
      (await call('/triples?limit=1', {}, false, foreign)).status === 401,
      'a certificate of another CA alone answers 401',
    );
    check(
      (await call('/triples?limit=1', bearer, false, foreign)).status === 200,
      'a certificate of another CA is ignored next to a bearer credential (200)',
    );
  } else {
    const bearerOnly = await call('/triples?limit=1', bearer);
    check(
      bearerOnly.status === 401 && withoutTimestamp(bearerOnly.body) === anonymousBody,
      'TLS_CLIENT_CERT=required: a bearer credential alone gets the same 401',
    );
    check(
      (await call('/triples?limit=1', bearer, false, foreign)).status === 401,
      'TLS_CLIENT_CERT=required: a certificate of another CA with a bearer credential answers 401',
    );
  }
  check((await call('/health')).status === 200, '/health answers 200 without a client certificate');
}

/** The stack's CA refuses a certificate with a name outside its policy. */
async function checkPolicyRefusal(policyRefusalCommand: string): Promise<void> {
  console.log(`     outside the CA's policy: ${policyRefusalCommand}`);
  const outcome = await execAsync(policyRefusalCommand).then(
    () => ({ refused: false, output: '' }),
    (error: Error & { stdout?: string; stderr?: string }) => ({
      refused: true,
      output: `${error.stdout ?? ''}${error.stderr ?? ''}`,
    }),
  );
  check(
    outcome.refused && /not allowed/.test(outcome.output),
    `the CA refuses a name outside its policy${
      outcome.output
        ? ` (${
            outcome.output
              .split('\n')
              .find((line) => /not allowed/.test(line))
              ?.trim() ?? outcome.output.trim().split('\n').pop()
          })`
        : ''
    }`,
  );
}

async function main(): Promise<void> {
  console.log(`HD at ${url.origin}`);

  const health = await call('/health');
  check(
    health.authorized,
    `the certificate chains to the root and matches ${url.hostname} (${health.protocol})`,
  );
  const notAfter = new Date(health.validTo);
  check(
    notAfter.getTime() > Date.now(),
    `the certificate is valid until ${notAfter.toISOString()}`,
  );
  check(await plainHttpIsRefused(), 'plain HTTP is not served');

  const status = JSON.parse(health.body) as {
    authentication?: { mode?: string };
    tls?: { mode?: string; clientCertificates?: string; notAfter?: string };
    database?: { ssl?: DatabaseSsl };
  };
  check(health.status === 200, '/health answers 200 without credentials');
  check(
    status.authentication?.mode === 'enforced',
    `/health reports authentication.mode = ${status.authentication?.mode}`,
  );
  check(status.tls?.mode === 'required', `/health reports tls.mode = ${status.tls?.mode}`);
  check(
    status.tls?.clientCertificates === expectedClientCertMode,
    `/health reports tls.clientCertificates = ${status.tls?.clientCertificates}`,
  );
  check(
    status.tls?.notAfter === notAfter.toISOString(),
    `/health reports the served certificate's expiry (${status.tls?.notAfter})`,
  );
  if (expectedDbSslMode) {
    const ssl = status.database?.ssl;
    check(ssl?.mode === expectedDbSslMode, `/health reports database.ssl.mode = ${ssl?.mode}`);
    check(
      isFuture(ssl?.serverCertificateNotAfter),
      `/health reports PostgreSQL's certificate valid until ${ssl?.serverCertificateNotAfter}`,
    );
    check(
      isFuture(ssl?.clientCertificateNotAfter),
      `/health reports HD's database client certificate valid until ${ssl?.clientCertificateNotAfter}`,
    );
  }

  const anonymous = await call('/triples?limit=1');
  const [clientId] = credential.split('.');
  const wrong = await call('/triples?limit=1', {
    authorization: `Bearer ${clientId}.not-the-secret`,
  });
  check(
    anonymous.status === 401 && anonymous.headers['www-authenticate'] === 'Bearer',
    'GET /triples without credentials answers 401 with WWW-Authenticate: Bearer',
  );
  check(
    wrong.status === 401 && withoutTimestamp(wrong.body) === withoutTimestamp(anonymous.body),
    'a wrong secret gets the same 401',
  );
  if (expectedClientCertMode !== 'required') {
    check(
      (await call('/triples?limit=1', { authorization: `Bearer ${credential}` })).status === 200,
      `GET /triples with the credential of ${clientId} answers 200`,
    );
  }
  if (expectedClientCertMode !== 'off') {
    await checkClientCertificates(withoutTimestamp(anonymous.body));
  }
  await checkDtoValidation();
  if (writeCheck) {
    await checkWrites();
  }
  for (const command of policyRefusalCommands) {
    await checkPolicyRefusal(command);
  }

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
    check(
      passed,
      'the database connection uses verify-full and the client certificate (scripts/smoke-db-tls.ts)',
    );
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
