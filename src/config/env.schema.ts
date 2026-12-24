import { isIP } from 'node:net';

import { z } from 'zod';

import { authClientsEnvSchema, DEVELOPMENT_SECRET_HASH } from './auth.config';

const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

/**
 * A time limit in milliseconds: at least 1 and at most a day, within what a Node timer can hold.
 */
const timeLimit = z.coerce
  .number()
  .int()
  .min(1)
  .max(24 * 60 * 60 * 1000);

/**
 * How HD connects to PostgreSQL (`DB_SSL_MODE`); `src/infrastructure/db/pg-ssl-options.ts` maps
 * it to the `ssl` option of `pg`.
 */
export const DB_SSL_MODES = ['disable', 'require', 'verify-full'] as const;
export type DbSslMode = (typeof DB_SSL_MODES)[number];

/** `DB_SSL_CA` holds PEM content when it contains a PEM block, and names a file otherwise. */
export function isPemContent(value: string): boolean {
  return value.includes('-----BEGIN ');
}

/** An empty value, as in a copied `.env.example`, counts as unset. */
const unsetWhenEmpty = (value: unknown) => (value === '' ? undefined : value);

/**
 * The end of a refusal of a development switch. HD runs as in production unless `NODE_ENV` says
 * `development` or `test` (ADR 0011).
 */
const DEVELOPMENT_ONLY =
  'needs NODE_ENV=development or test (without NODE_ENV HD runs as production)';

const envSchema = z
  .object({
    // Unset or empty is production (ADR 0011): the development switches below need an explicit
    // development or test.
    NODE_ENV: z.preprocess(
      unsetWhenEmpty,
      z.enum(['development', 'test', 'production']).default('production'),
    ),
    HOST: z.string().trim().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
    DB_HOST: z.string().trim().min(1, 'DB_HOST is required'),
    DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
    DB_NAME: z.string().trim().min(1, 'DB_NAME is required'),
    DB_USER: z.string().trim().min(1, 'DB_USER is required'),
    // With a client certificate and pg_hba method `cert`, PostgreSQL ignores the password; with
    // `scram-sha-256` it uses it. Both may be configured during the switch.
    DB_PASSWORD: z.string().default(''),
    // TLS to PostgreSQL (src/infrastructure/db/pg-ssl-options.ts): disable, require or verify-full
    // (the default). disable and require need NODE_ENV=development or test.
    DB_SSL_MODE: z.preprocess(unsetWhenEmpty, z.enum(DB_SSL_MODES).default('verify-full')),
    // The root that verifies PostgreSQL's certificate: PEM content or a file path. Required for
    // verify-full.
    DB_SSL_CA: z.string().trim().default(''),
    // HD's client certificate and key (file paths, watched): a renewal moves new connections to a
    // new pool.
    DB_SSL_CERT: z.string().trim().default(''),
    DB_SSL_KEY: z.string().trim().default(''),
    // The name verified against the server certificate instead of DB_HOST; takes effect only when
    // DB_HOST is an IP address (pgVerifiedName).
    DB_SSL_SERVERNAME: z.string().trim().default(''),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(10000),
    // How long a request waits for a pooled connection, connecting included, before it answers 503
    // DatabaseUnavailable.
    DB_POOL_ACQUIRE_TIMEOUT_MS: timeLimit.default(10000),
    // How long a write or an audit waits for the validation lock, in the process and in PostgreSQL
    // together, before it answers 503 LockTimeout.
    DB_LOCK_TIMEOUT_MS: timeLimit.default(60000),
    // PostgreSQL's statement_timeout on HD's connections: a statement that runs longer is cancelled
    // and answers 503 StatementTimeout.
    DB_STATEMENT_TIMEOUT_MS: timeLimit.default(60000),
    HTTP_BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(64 * 1024 * 1024)
      .default(8 * 1024 * 1024),
    // How long a client may take to send a whole request, headers and body; Fastify's
    // requestTimeout.
    HTTP_REQUEST_TIMEOUT_MS: timeLimit.default(60000),
    // HTTPS listener (ADR 0001, decision 6). `off` is for `npm run dev` outside Docker and for the
    // test suites only, and needs NODE_ENV=development or test.
    TLS_MODE: z.enum(['required', 'off']).default('required'),
    // PEM files of the server certificate (leaf first, then the intermediates) and its key; watched
    // and reloaded without a restart (src/infrastructure/tls/tls-context.service.ts).
    TLS_CERT_FILE: z.string().trim().default(''),
    TLS_KEY_FILE: z.string().trim().default(''),
    TLS_MIN_VERSION: z.enum(['TLSv1.2', 'TLSv1.3']).default('TLSv1.2'),
    // Client certificates (mutual TLS, src/auth/client-authenticator.ts): off, optional (a verified
    // certificate authenticates its client, otherwise the bearer credential) or required (every
    // request outside /health and /docs needs one). The root they must chain to: a file path,
    // watched.
    TLS_CLIENT_CA_FILE: z.string().trim().default(''),
    TLS_CLIENT_CERT: z.enum(['off', 'optional', 'required']).default('off'),
    // The clients of HD with their scopes and hashed secrets (src/config/auth.config.ts).
    AUTH_CLIENTS: authClientsEnvSchema,
    // Accepts requests without credentials as an anonymous client holding every scope. Needs
    // NODE_ENV=development or test; for local development and tests only.
    AUTH_DISABLED: booleanFlag,
    // Writes the audit line for read routes too, not only for writes.
    AUDIT_LOG_READS: booleanFlag,
    // Maxima of POST /triples/subjects/search: the number of patterns (the statement has one EXISTS
    // per pattern, whose planning time grows faster than their number), and of objects over all
    // patterns.
    TRIPLE_SEARCH_MAX_PATTERNS: z.coerce.number().int().min(1).max(50).default(20),
    TRIPLE_SEARCH_MAX_OBJECTS: z.coerce.number().int().min(1).max(50000).default(10000),
    // Maxima of the arrays of a write (#151): the items of POST /triples/batch, those of a
    // best-effort batch, which validates each item on its own under the validation lock, and the
    // inserts and deletions of POST /triples/transaction. A request above one answers 400. The
    // defaults of the first and the last two are those of SHACL_MAX_DATA_TRIPLES: a client writes
    // or replaces a whole dataset in one request.
    TRIPLE_BATCH_MAX_ITEMS: z.coerce.number().int().min(1).max(1000000).default(250000),
    TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: z.coerce.number().int().min(1).max(10000).default(100),
    TRIPLE_TRANSACTION_MAX_INSERTS: z.coerce.number().int().min(1).max(1000000).default(250000),
    TRIPLE_TRANSACTION_MAX_DELETES: z.coerce.number().int().min(1).max(1000000).default(250000),
    // The largest offset of GET /triples: PostgreSQL reads the rows it skips, so a deeper page
    // follows nextCursor, which costs the same at any depth.
    TRIPLE_QUERY_MAX_OFFSET: z.coerce
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .default(100000),
    // The page of GET /triples/subjects/:id and of its predicate route: at most this many triples,
    // the rest by nextCursor.
    TRIPLE_SUBJECT_PAGE_SIZE: z.coerce.number().int().min(1).max(100000).default(10000),
    // The JSON shape of POST /validation/subjects/:id: at most this many properties, and this many
    // sh:in values over all of them. The worker gets the shape beside the stored data, and two
    // triples per sh:in value. The values take at most 12,000, which the default worker heap holds
    // with a margin of a quarter beside a store of the subject alone; stored triples come on top,
    // within SHACL_MAX_DATA_TRIPLES. They cost the most over 1,000 properties, each with path,
    // class, nodeKind, minCount and maxCount, with the shape's IRIs at 2,048 characters (#259):
    // 19,000 validated on the default heap, 19,500 did not, and 12,000 validated on 768 MiB.
    // scripts/measure-shape-in-values.ts measures it.
    VALIDATION_SHAPE_MAX_PROPERTIES: z.coerce.number().int().min(1).max(10000).default(1000),
    VALIDATION_SHAPE_MAX_IN_VALUES: z.coerce.number().int().min(1).max(12000).default(10000),
    SHACL_MUTATION_TIMEOUT_MS: z.coerce.number().int().min(1).default(30000),
    SHACL_AUDIT_TIMEOUT_MS: z.coerce.number().int().min(1).default(300000),
    SHACL_MAX_DATA_TRIPLES: z.coerce.number().int().min(1).default(250000),
    // The most edges that the steps of one validation's paths and targets follow, summed over its
    // shapes and focus nodes (#281): each step counts the edges it follows from every node it
    // starts from. Above it the validation ends with 503 ValidationWorkLimit, before its time
    // limit. The sum can grow with the square of the data, as for a shape whose targets lie on a
    // chain that its repetition path follows. A store of resources of 12 classes under 96 property
    // shapes followed about 0.9 edges per triple; the default allows about eight per triple at the
    // default triple limit, so a larger SHACL_MAX_DATA_TRIPLES can need a larger value.
    SHACL_MAX_PATH_EDGES: z.coerce.number().int().min(1).default(2000000),
    // The most visits of shapes in one validation (#102): each validation of a shape at a focus
    // node or a value node, summed over its shapes and focus nodes. Above it the validation ends
    // with 503 ValidationWorkLimit, before its time limit. The worker validates a shape wherever a
    // validation reaches it, but leaves out, and does not count, a visit at a node where it has
    // found that the shape conforms (#312). So the visits grow with the routes from the targets to
    // each shape that fails, that branches side by side reach, or that applies at a literal: they
    // double with each level of such shapes that reach the next level twice, and a shape that fails
    // at a node that many focus nodes share is validated there for each of them. Stores of 250,000
    // triples under three sets of shapes in use took 1.15 to 1.53 visits per triple; the default
    // allows four per triple at the default triple limit, so a larger SHACL_MAX_DATA_TRIPLES, or
    // nested shapes that fail over shared nodes, can need a larger value. Shapes whose visits
    // double, and keep no results, end at it within about 13 s.
    SHACL_MAX_SHAPE_VISITS: z.coerce.number().int().min(1).default(1000000),
    // The most results that one validation holds (#302), those nested in another's details
    // included, summed over its shapes and focus nodes; not the size of the report, which is
    // SHACL_MAX_REPORT_RESULTS. Above it the validation ends with 503 ValidationWorkLimit. Results
    // that the engine drops because their constraint holds (a member of sh:or while another
    // conforms) are given back; the worker holds the others until the report is made, 0.7 to
    // 1.5 KiB each. A store of 250,000 triples in which every resource violated five constraints
    // held 218,351 results; the default allows 1.8 times that, and ends a validation of a million
    // results over 50,100 triples within the default heap. It does not reserve the heap of the
    // data: beside 250,000 triples the default heap held 300,000 to 450,000 results, by the data.
    // A larger SHACL_MAX_DATA_TRIPLES can need a lower value, and a larger value a larger heap.
    SHACL_MAX_HELD_RESULTS: z.coerce.number().int().min(1).default(400000),
    // Results in one validation report, nested details included; a report with more is cut and
    // marked truncated, violations kept before warnings.
    SHACL_MAX_REPORT_RESULTS: z.coerce.number().int().min(1).max(100000).default(1000),
    // Heap of the SHACL validation worker. A full validation holds the whole dataset in memory, so
    // a larger SHACL_MAX_DATA_TRIPLES needs a larger heap (workerHeapHolds below). 1024 holds the
    // default triple limit with a margin.
    SHACL_WORKER_MAX_OLD_GENERATION_MB: z.coerce.number().int().min(64).max(65536).default(1024),
    // Validate a write against the focus nodes it can affect instead of the whole dataset
    // (src/validation/shacl/core-incremental.ts). Off by default.
    SHACL_INCREMENTAL_VALIDATION: booleanFlag,
  })
  .superRefine((env, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: 'custom', path: [path], message });
    const production = env.NODE_ENV === 'production';

    // A stack without clients fails in its log instead of answering 401 behind a green health
    // check.
    if (env.AUTH_CLIENTS.length === 0 && !env.AUTH_DISABLED) {
      refuse('AUTH_CLIENTS', 'at least one client is required unless AUTH_DISABLED=true');
    }
    // The development client's secret is in the README.
    if (
      production &&
      env.AUTH_CLIENTS.some((client) => client.secretHashes?.includes(DEVELOPMENT_SECRET_HASH))
    ) {
      refuse(
        'AUTH_CLIENTS',
        `the secret of the development client is public: it ${DEVELOPMENT_ONLY}`,
      );
    }
    if (env.AUTH_DISABLED && production) {
      refuse('AUTH_DISABLED', `AUTH_DISABLED=true ${DEVELOPMENT_ONLY}`);
    }
    if (env.TLS_MODE === 'off' && production) {
      refuse('TLS_MODE', `TLS_MODE=off ${DEVELOPMENT_ONLY}`);
    }
    if (env.TLS_MODE === 'required') {
      if (!env.TLS_CERT_FILE) refuse('TLS_CERT_FILE', 'required when TLS_MODE=required');
      if (!env.TLS_KEY_FILE) refuse('TLS_KEY_FILE', 'required when TLS_MODE=required');
    }
    if (env.TLS_CLIENT_CERT !== 'off') {
      if (env.TLS_MODE !== 'required')
        refuse('TLS_CLIENT_CERT', 'client certificates need TLS_MODE=required');
      if (!env.TLS_CLIENT_CA_FILE)
        refuse('TLS_CLIENT_CA_FILE', 'required when TLS_CLIENT_CERT is optional or required');
      if (isPemContent(env.TLS_CLIENT_CA_FILE)) {
        refuse(
          'TLS_CLIENT_CA_FILE',
          'must be a file path, not PEM content: HD watches the file for a replaced root',
        );
      }
    }
    // Under required a request without a certificate has no anonymous fallback to stand in for.
    if (env.AUTH_DISABLED && env.TLS_CLIENT_CERT === 'required') {
      refuse(
        'AUTH_DISABLED',
        'AUTH_DISABLED=true cannot be combined with TLS_CLIENT_CERT=required',
      );
    }

    if (production && env.DB_SSL_MODE !== 'verify-full') {
      refuse('DB_SSL_MODE', `DB_SSL_MODE=${env.DB_SSL_MODE} ${DEVELOPMENT_ONLY}; use verify-full`);
    }
    if (env.DB_SSL_MODE === 'verify-full' && !env.DB_SSL_CA) {
      refuse(
        'DB_SSL_CA',
        'required when DB_SSL_MODE is verify-full (the default): PEM content or the path of the root certificate',
      );
    }
    if (env.DB_SSL_CERT && !env.DB_SSL_KEY)
      refuse('DB_SSL_KEY', 'required when DB_SSL_CERT is set');
    if (env.DB_SSL_KEY && !env.DB_SSL_CERT)
      refuse('DB_SSL_CERT', 'required when DB_SSL_KEY is set');
    for (const name of ['DB_SSL_CERT', 'DB_SSL_KEY'] as const) {
      if (isPemContent(env[name]))
        refuse(name, 'must be a file path, not PEM content: HD watches the file for renewals');
    }
    if (env.DB_SSL_SERVERNAME && isIP(env.DB_SSL_SERVERNAME) !== 0) {
      refuse('DB_SSL_SERVERNAME', 'must be a DNS name, the name in the server certificate');
    }
  });

export type AppConfig = z.output<typeof envSchema>;

/**
 * Variables HD no longer reads, with the reason it refuses them. A non-empty value stops HD at
 * startup instead of being ignored: whoever set it expects it to do something. An empty value, as
 * in copies of an older `.env.example`, is accepted.
 */
const REMOVED_VARIABLES: Readonly<Record<string, string>> = {
  TRIPLE_MUTATION_TOKEN:
    'removed: the x-triple-mutation-token header no longer authenticates anything. Give the caller a client in AUTH_CLIENTS with the triples:transaction scope (and shapes:write to change shapes), and unset TRIPLE_MUTATION_TOKEN',
  DB_SSL:
    'removed: set DB_SSL_MODE instead (DB_SSL=true was DB_SSL_MODE=require, DB_SSL=false was DB_SSL_MODE=disable; the default is verify-full, with DB_SSL_CA), and unset DB_SSL',
};

export function parseEnv(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.safeParse(env);
  const removed = Object.entries(REMOVED_VARIABLES)
    .filter(([name]) => (env[name] ?? '') !== '')
    .map(([name, reason]) => `${name}: ${reason}`);

  if (parsed.success && removed.length === 0) {
    return parsed.data;
  }

  const details = [
    ...(parsed.success
      ? []
      : parsed.error.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)),
    ...removed,
  ].join('; ');

  throw new Error(`Invalid environment configuration: ${details}`);
}

/**
 * The triples a full validation can hold in a worker heap of `heapMb` MiB, with a margin of 25%.
 * Measured again for #283 (`docs/commits/2026-12-20-worker-dataset-sparse-indexes.md`): a full
 * validation of synthetic data took about 18 MiB plus 1.9 KiB per triple for resources of twelve
 * classes, and about 28 MiB plus 2.26 KiB for triples of one predicate that each have a subject of
 * their own. 2.26 KiB is about 450 triples per MiB above the base, 362 with the margin.
 */
export function workerHeapHolds(heapMb: number): number {
  return Math.max(0, Math.floor((heapMb - 64) * 362));
}

/** Settings that are allowed but deserve a line in the log at startup. */

export function configurationWarnings(config: AppConfig): string[] {
  const warnings: string[] = [];

  if (config.TLS_MODE === 'off') {
    warnings.push('TLS_MODE=off: HD listens on plain HTTP. For local development and tests only.');
  }
  if (config.AUTH_DISABLED) {
    warnings.push(
      'AUTH_DISABLED=true: requests without credentials are accepted as an anonymous client holding every scope. For local development and tests only.',
    );
  }
  const ids = (clients: readonly { id: string }[]) => clients.map((client) => client.id).join(', ');
  const withSubject = config.AUTH_CLIENTS.filter(
    (client) => client.certificateSubject !== undefined,
  );
  if (config.TLS_CLIENT_CERT === 'off' && withSubject.length > 0) {
    warnings.push(
      `TLS_CLIENT_CERT=off: the certificateSubject of ${ids(withSubject)} is not used; these clients authenticate with their bearer secret only.`,
    );
  }
  if (config.TLS_CLIENT_CERT === 'required') {
    const withoutSubject = config.AUTH_CLIENTS.filter(
      (client) => client.certificateSubject === undefined,
    );
    if (withoutSubject.length > 0) {
      warnings.push(
        `TLS_CLIENT_CERT=required: ${ids(withoutSubject)} cannot authenticate, having no certificateSubject; every request outside /health and /docs needs a client certificate.`,
      );
    }
    const withSecrets = withSubject.filter((client) => client.secretHashes !== undefined);
    if (withSecrets.length > 0) {
      warnings.push(
        `TLS_CLIENT_CERT=required: the secretHashes of ${ids(withSecrets)} are not used; remove them.`,
      );
    }
  }
  // Under required no secret authenticates; the warning about unused secretHashes below covers it.
  if (
    config.TLS_CLIENT_CERT !== 'required' &&
    config.AUTH_CLIENTS.some((client) => client.secretHashes?.includes(DEVELOPMENT_SECRET_HASH))
  ) {
    warnings.push(
      "AUTH_CLIENTS holds the hash of the development client's secret, which is public (README): anyone who reaches this HD can use it. Production refuses it.",
    );
  }
  if (config.DB_SSL_MODE === 'disable') {
    warnings.push(
      'DB_SSL_MODE=disable: HD connects to PostgreSQL without TLS. For local development and tests only; refused in production.',
    );
    if (config.DB_SSL_CERT) {
      warnings.push('DB_SSL_CERT and DB_SSL_KEY are not used with DB_SSL_MODE=disable.');
    }
  }
  if (config.DB_SSL_MODE === 'require') {
    warnings.push(
      "DB_SSL_MODE=require: the connection to PostgreSQL is encrypted, but HD does not verify the server's certificate. Refused in production; use verify-full with DB_SSL_CA.",
    );
  }
  const holds = workerHeapHolds(config.SHACL_WORKER_MAX_OLD_GENERATION_MB);
  if (config.SHACL_MAX_DATA_TRIPLES > holds) {
    // The largest heap the schema takes cannot hold more than workerHeapHolds(65536).
    const needed = Math.ceil(config.SHACL_MAX_DATA_TRIPLES / 362) + 64;
    const advice =
      needed <= 65536
        ? `Set SHACL_WORKER_MAX_OLD_GENERATION_MB to at least ${needed}, or lower SHACL_MAX_DATA_TRIPLES.`
        : 'Lower SHACL_MAX_DATA_TRIPLES.';
    warnings.push(
      `SHACL_MAX_DATA_TRIPLES=${config.SHACL_MAX_DATA_TRIPLES} is more than a worker heap of ${config.SHACL_WORKER_MAX_OLD_GENERATION_MB} MiB holds with a margin (about ${holds} triples): a full validation of a store that size can run out of the heap. ${advice}`,
    );
  }
  if (
    config.DB_SSL_SERVERNAME &&
    (config.DB_SSL_MODE !== 'verify-full' || isIP(config.DB_HOST) === 0)
  ) {
    warnings.push(
      `DB_SSL_SERVERNAME has no effect: it replaces the verified name only with DB_SSL_MODE=verify-full and an IP address as DB_HOST; node-postgres verifies a DNS name in DB_HOST (${config.DB_HOST}) itself.`,
    );
  }

  return warnings;
}
