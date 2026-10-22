import { z } from 'zod';

import { authClientsEnvSchema, DEVELOPMENT_SECRET_HASH } from '../auth/auth.config';

const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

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
    DB_PASSWORD: z.string().default(''),
    DB_SSL: booleanFlag,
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

  return warnings;
}
