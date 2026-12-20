import { z } from 'zod';

/**
 * The scopes a client can hold (ADR 0001, decision 2). They name operations, not domain concepts.
 */
export const ALL_SCOPES = [
  'triples:read',
  'triples:write',
  'triples:transaction',
  'shapes:write',
  'validation:read',
  'validation:audit',
] as const;

export type Scope = (typeof ALL_SCOPES)[number];

/**
 * The scopes of the routes that write triples: their audit lines are writes, and a shape triple
 * they insert needs `shapes:write` as well.
 */
export const WRITE_SCOPES: ReadonlySet<Scope> = new Set(['triples:write', 'triples:transaction']);

/** The message of a 403 for a missing scope. */
export function scopeRequiredMessage(scope: Scope): string {
  return `${scope} scope required`;
}

/**
 * No `.`: it separates the client id from the secret in `Authorization: Bearer
 * <clientId>.<secret>`.
 */
export const CLIENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * The shortest secret `scripts/hash-client-secret.ts` hashes; a generated one has 43 characters.
 */
export const MIN_SECRET_LENGTH = 32;

/** Lowercase hex SHA-256 of the secret's UTF-8 bytes (`scripts/hash-client-secret.ts`). */
export const SECRET_HASH_PATTERN = /^[0-9a-f]{64}$/;

/**
 * The hash of the secret of `hd-dev`, the development client of HD's own Docker stack and of
 * `.env.example`. The secret is in the README, so production refuses a client with this hash.
 */
export const DEVELOPMENT_SECRET_HASH =
  '7ee077444aca6255ac677b35e6250171295befd5e3b2e6fbee120667b6c19a6c';

/**
 * Client id of a request that the x-triple-mutation-token header authenticated alone, as audit
 * lines named it until the token was removed (2026-10-22). HD no longer uses it, but keeps it
 * reserved so those lines cannot be confused with a configured client.
 */
const REMOVED_MUTATION_TOKEN_CLIENT_ID = 'triple-mutation-token';
/** Client id of a request without credentials under AUTH_DISABLED. */
export const ANONYMOUS_CLIENT_ID = 'anonymous';
/** Client id of HD's own work outside a request (`runAsSystem`). */
export const SYSTEM_CLIENT_ID = 'system';
/**
 * Ids that HD uses or has used itself; a configured client may not take one, or the audit trail
 * would be ambiguous.
 */
export const RESERVED_CLIENT_IDS: readonly string[] = [
  REMOVED_MUTATION_TOKEN_CLIENT_ID,
  ANONYMOUS_CLIENT_ID,
  SYSTEM_CLIENT_ID,
];

/**
 * One entry of `AUTH_CLIENTS`. A client authenticates with a bearer secret (`secretHashes`, one to
 * four, for rotation) or with a client certificate whose CN is `certificateSubject`
 * (TLS_CLIENT_CERT).
 */
export const authClientSchema = z
  .object({
    id: z
      .string()
      .regex(CLIENT_ID_PATTERN, 'must match ^[a-z0-9][a-z0-9-]{0,63}$')
      .refine((id) => !RESERVED_CLIENT_IDS.includes(id), {
        error: `is reserved (${RESERVED_CLIENT_IDS.join(', ')})`,
      }),
    scopes: z
      .array(z.enum(ALL_SCOPES, { error: `must be one of ${ALL_SCOPES.join(', ')}` }))
      .min(1, 'must name at least one scope')
      .transform((scopes) => [...new Set(scopes)]),
    secretHashes: z
      .array(
        z
          .string()
          .regex(SECRET_HASH_PATTERN, 'must be a lowercase hex SHA-256 hash (64 characters)'),
      )
      .min(1, 'must hold one to four hashes')
      .max(4, 'must hold one to four hashes')
      .optional(),
    certificateSubject: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .refine(
    (client) => client.secretHashes !== undefined || client.certificateSubject !== undefined,
    {
      error: 'needs secretHashes or certificateSubject',
    },
  );

export type AuthClient = z.output<typeof authClientSchema>;

export const authClientsSchema = z.array(authClientSchema).superRefine((clients, context) => {
  const ids = new Set<string>();
  const subjects = new Set<string>();

  clients.forEach((client, index) => {
    if (ids.has(client.id)) {
      context.addIssue({
        code: 'custom',
        path: [index, 'id'],
        message: `duplicate client id ${client.id}`,
      });
    }
    ids.add(client.id);

    if (client.certificateSubject !== undefined) {
      if (subjects.has(client.certificateSubject)) {
        context.addIssue({
          code: 'custom',
          path: [index, 'certificateSubject'],
          message: `duplicate certificateSubject ${client.certificateSubject}`,
        });
      }
      subjects.add(client.certificateSubject);
    }
  });
});

/** `AUTH_CLIENTS` as it arrives in the environment: a JSON array, by default empty. */
export const authClientsEnvSchema = z
  .string()
  .default('[]')
  .transform((raw, context) => {
    const text = raw.trim() === '' ? '[]' : raw;

    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'must be a JSON array of clients' });
      return z.NEVER;
    }
  })
  .pipe(authClientsSchema);
