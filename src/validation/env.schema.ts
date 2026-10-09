import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
  DB_HOST: z.string().trim().min(1, 'DB_HOST is required'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DB_NAME: z.string().trim().min(1, 'DB_NAME is required'),
  DB_USER: z.string().trim().min(1, 'DB_USER is required'),
  DB_PASSWORD: z.string().default(''),
  DB_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(10000),
  HTTP_BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).max(64 * 1024 * 1024).default(8 * 1024 * 1024),
  TRIPLE_MUTATION_TOKEN: z.string().default(''),
  SHACL_MUTATION_TIMEOUT_MS: z.coerce.number().int().min(1).default(30000),
  SHACL_AUDIT_TIMEOUT_MS: z.coerce.number().int().min(1).default(300000),
  SHACL_MAX_DATA_TRIPLES: z.coerce.number().int().min(1).default(250000),
  // Heap of the SHACL validation worker. A full validation holds the whole dataset in memory, so a
  // larger SHACL_MAX_DATA_TRIPLES needs a larger heap.
  SHACL_WORKER_MAX_OLD_GENERATION_MB: z.coerce.number().int().min(64).max(65536).default(512),
  // Validate a write against the focus nodes it can affect instead of the whole dataset
  // (src/validation/shacl/core-incremental.ts). Off by default.
  SHACL_INCREMENTAL_VALIDATION: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

export type AppConfig = z.output<typeof envSchema>;

export function parseEnv(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.safeParse(env);

  if (parsed.success) {
    return parsed.data;
  }

  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
    .join('; ');

  throw new Error(`Invalid environment configuration: ${details}`);
}
