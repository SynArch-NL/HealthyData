import { isIP } from 'node:net';

import { z } from 'zod';

import { authClientsEnvSchema, DEVELOPMENT_SECRET_HASH } from '../auth/auth.config';
import { DB_SSL_MODES, isPemContent, legacyDbSslMode, resolveDbSslMode } from '../infrastructure/db/pg-ssl-options';

const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

/** An empty value, as in a copied `.env.example`, counts as unset. */
const unsetWhenEmpty = (value: unknown) => (value === '' ? undefined : value);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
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
    // (the default). disable and require are refused in production.
    DB_SSL_MODE: z.preprocess(unsetWhenEmpty, z.enum(DB_SSL_MODES).optional()),
    // Deprecated alias of DB_SSL_MODE (true: require, false: disable), read only when DB_SSL_MODE
    // is unset.
    DB_SSL: z.preprocess(unsetWhenEmpty, z.enum(['true', 'false']).optional()),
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
    HTTP_BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).max(64 * 1024 * 1024).default(8 * 1024 * 1024),
    // HTTPS listener (ADR 0001, decision 6). `off` is for `npm run dev` outside Docker and for the
    // test suites only, and is refused in production.
    TLS_MODE: z.enum(['required', 'off']).default('required'),
    // PEM files of the server certificate (leaf first, then the intermediates) and its key; watched
    // and reloaded without a restart (src/infrastructure/tls/tls-context.service.ts).
    TLS_CERT_FILE: z.string().trim().default(''),
    TLS_KEY_FILE: z.string().trim().default(''),
    TLS_MIN_VERSION: z.enum(['TLSv1.2', 'TLSv1.3']).default('TLSv1.2'),
    // Client certificates (mutual TLS): parsed now, enforced from phase 1b of the plan.
    TLS_CLIENT_CA_FILE: z.string().trim().default(''),
    TLS_CLIENT_CERT: z.enum(['off', 'optional', 'required']).default('off'),
    // The clients of HD with their scopes and hashed secrets (src/auth/auth.config.ts).
    AUTH_CLIENTS: authClientsEnvSchema,
    // Accepts requests without credentials as an anonymous client holding every scope. Refused in
    // production; for local development and tests only.
    AUTH_DISABLED: booleanFlag,
    // Writes the audit line for read routes too, not only for writes.
    AUDIT_LOG_READS: booleanFlag,
    SHACL_MUTATION_TIMEOUT_MS: z.coerce.number().int().min(1).default(30000),
    SHACL_AUDIT_TIMEOUT_MS: z.coerce.number().int().min(1).default(300000),
    SHACL_MAX_DATA_TRIPLES: z.coerce.number().int().min(1).default(250000),
    // Heap of the SHACL validation worker. A full validation holds the whole dataset in memory, so a
    // larger SHACL_MAX_DATA_TRIPLES needs a larger heap.
    SHACL_WORKER_MAX_OLD_GENERATION_MB: z.coerce.number().int().min(64).max(65536).default(512),
    // Validate a write against the focus nodes it can affect instead of the whole dataset
    // (src/validation/shacl/core-incremental.ts). Off by default.
    SHACL_INCREMENTAL_VALIDATION: booleanFlag,
  })
  .superRefine((env, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    const production = env.NODE_ENV === 'production';

    // A stack without clients fails in its log instead of answering 401 behind a green health check.
    if (env.AUTH_CLIENTS.length === 0 && !env.AUTH_DISABLED) {
      refuse('AUTH_CLIENTS', 'at least one client is required unless AUTH_DISABLED=true');
    }
    // The development client's secret is in the README.
    if (production && env.AUTH_CLIENTS.some((client) => client.secretHashes?.includes(DEVELOPMENT_SECRET_HASH))) {
      refuse('AUTH_CLIENTS', 'the secret of the development client is public and not allowed when NODE_ENV=production');
    }
    if (env.AUTH_DISABLED && production) {
      refuse('AUTH_DISABLED', 'AUTH_DISABLED=true is not allowed when NODE_ENV=production');
    }
    if (env.TLS_MODE === 'off' && production) {
      refuse('TLS_MODE', 'TLS_MODE=off is not allowed when NODE_ENV=production');
    }
    if (env.TLS_MODE === 'required') {
      if (!env.TLS_CERT_FILE) refuse('TLS_CERT_FILE', 'required when TLS_MODE=required');
      if (!env.TLS_KEY_FILE) refuse('TLS_KEY_FILE', 'required when TLS_MODE=required');
    }
    if (env.TLS_CLIENT_CERT !== 'off') {
      if (env.TLS_MODE !== 'required') refuse('TLS_CLIENT_CERT', 'client certificates need TLS_MODE=required');
      if (!env.TLS_CLIENT_CA_FILE) refuse('TLS_CLIENT_CA_FILE', 'required when TLS_CLIENT_CERT is optional or required');
    }

    const dbSslMode = resolveDbSslMode(env);
    if (production && dbSslMode !== 'verify-full') {
      if (env.DB_SSL_MODE) {
        refuse('DB_SSL_MODE', `DB_SSL_MODE=${dbSslMode} is not allowed when NODE_ENV=production; use verify-full`);
      } else {
        refuse('DB_SSL', `DB_SSL=${env.DB_SSL} means DB_SSL_MODE=${dbSslMode}, which is not allowed when NODE_ENV=production; set DB_SSL_MODE=verify-full`);
      }
    }
    if (dbSslMode === 'verify-full' && !env.DB_SSL_CA) {
      refuse('DB_SSL_CA', 'required when DB_SSL_MODE is verify-full (the default when neither DB_SSL_MODE nor DB_SSL is set): PEM content or the path of the root certificate');
    }
    if (env.DB_SSL_CERT && !env.DB_SSL_KEY) refuse('DB_SSL_KEY', 'required when DB_SSL_CERT is set');
    if (env.DB_SSL_KEY && !env.DB_SSL_CERT) refuse('DB_SSL_CERT', 'required when DB_SSL_KEY is set');
    for (const name of ['DB_SSL_CERT', 'DB_SSL_KEY'] as const) {
      if (isPemContent(env[name])) refuse(name, 'must be a file path, not PEM content: HD watches the file for renewals');
    }
    if (env.DB_SSL_SERVERNAME && isIP(env.DB_SSL_SERVERNAME) !== 0) {
      refuse('DB_SSL_SERVERNAME', 'must be a DNS name, the name in the server certificate');
    }
  })
  // From here on DB_SSL_MODE is the effective mode; DB_SSL stays for the deprecation warning.
  .transform((env) => ({ ...env, DB_SSL_MODE: resolveDbSslMode(env) }));

export type AppConfig = z.output<typeof envSchema>;

/**
 * Variables HD no longer reads, with the reason it refuses them. A non-empty value stops HD at
 * startup instead of being ignored: whoever set it expects it to do something. An empty value, as
 * in copies of an older `.env.example`, is accepted.
 */
const REMOVED_VARIABLES: Readonly<Record<string, string>> = {
  TRIPLE_MUTATION_TOKEN:
    'removed: the x-triple-mutation-token header no longer authenticates anything. Give the caller a client in AUTH_CLIENTS with the triples:transaction scope (and shapes:write to change shapes), and unset TRIPLE_MUTATION_TOKEN',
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
    ...(parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)),
    ...removed,
  ].join('; ');

  throw new Error(`Invalid environment configuration: ${details}`);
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
  if (config.TLS_CLIENT_CERT !== 'off') {
    warnings.push(
      `TLS_CLIENT_CERT=${config.TLS_CLIENT_CERT} is not enforced yet: client certificates are neither requested nor checked until mutual TLS (phase 1b) is implemented.`,
    );
  }
  if (config.AUTH_CLIENTS.some((client) => client.secretHashes?.includes(DEVELOPMENT_SECRET_HASH))) {
    warnings.push(
      "AUTH_CLIENTS holds the hash of the development client's secret, which is public (README): anyone who reaches this HD can use it. Production refuses it.",
    );
  }
  if (config.DB_SSL !== undefined) {
    const meaning = legacyDbSslMode(config.DB_SSL);
    warnings.push(
      meaning === config.DB_SSL_MODE
        ? `DB_SSL=${config.DB_SSL} is deprecated: it means DB_SSL_MODE=${meaning}. Set DB_SSL_MODE and remove DB_SSL.`
        : `DB_SSL=${config.DB_SSL} is deprecated and ignored: DB_SSL_MODE=${config.DB_SSL_MODE} decides. Remove DB_SSL.`,
    );
  }
  if (config.DB_SSL_MODE === 'disable') {
    warnings.push('DB_SSL_MODE=disable: HD connects to PostgreSQL without TLS. For local development and tests only; refused in production.');
    if (config.DB_SSL_CERT) {
      warnings.push('DB_SSL_CERT and DB_SSL_KEY are not used with DB_SSL_MODE=disable.');
    }
  }
  if (config.DB_SSL_MODE === 'require') {
    warnings.push(
      "DB_SSL_MODE=require: the connection to PostgreSQL is encrypted, but HD does not verify the server's certificate. Refused in production; use verify-full with DB_SSL_CA.",
    );
  }
  if (config.DB_SSL_SERVERNAME && (config.DB_SSL_MODE !== 'verify-full' || isIP(config.DB_HOST) === 0)) {
    warnings.push(
      `DB_SSL_SERVERNAME has no effect: it replaces the verified name only with DB_SSL_MODE=verify-full and an IP address as DB_HOST; node-postgres verifies a DNS name in DB_HOST (${config.DB_HOST}) itself.`,
    );
  }

  return warnings;
}
