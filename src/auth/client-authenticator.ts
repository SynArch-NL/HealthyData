import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { IncomingHttpHeaders } from 'node:http';

import { APP_CONFIG } from '../infrastructure/db/database.constants';
import type { AppConfig } from '../validation/env.schema';
import { ALL_SCOPES, ANONYMOUS_CLIENT_ID, type AuthClient, MUTATION_TOKEN_CLIENT_ID, type Scope } from './auth.config';
import { matchSecret, parseBearer, safeEqual } from './client-credentials';
import { markAudited, type RequestClient } from './request-context';

/** The body of every 401, whatever the reason, so a caller cannot tell an unknown id from a wrong secret. */
export const AUTHENTICATION_REQUIRED_MESSAGE = 'Authentication required';
export const ON_BEHALF_OF_HEADER = 'x-on-behalf-of';
export const MUTATION_TOKEN_HEADER = 'x-triple-mutation-token';
const ON_BEHALF_OF_MAX_LENGTH = 256;
/**
 * Not printable: control characters (C0, DEL, C1), format characters (soft hyphen, bidirectional
 * overrides) and line or paragraph separators. They could break or disguise a log line or a
 * PostgreSQL setting.
 */
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** Node hands header values over as Latin-1, one character per byte. */
const BEYOND_LATIN1 = /[^\x00-\xff]/;
const MUTATION_TOKEN_SCOPES: readonly Scope[] = ['triples:transaction', 'shapes:write'];
const ON_BEHALF_OF_INVALID = `${ON_BEHALF_OF_HEADER} must be at most ${ON_BEHALF_OF_MAX_LENGTH} printable characters`;

export type Refusal = 'missing' | 'malformed' | 'unknown-client' | 'wrong-secret';
export type Authentication = { client: RequestClient } | { refusal: Refusal; clientId?: string };

/**
 * `x-on-behalf-of`: optional and opaque, at most 256 printable characters in UTF-8; anything else
 * is a 400. Node decodes header bytes as Latin-1, so the value is decoded again as UTF-8; bytes that
 * are no valid UTF-8 are refused, not replaced. An empty header counts as absent.
 */
export function parseOnBehalfOf(value: string | string[] | undefined): string | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  if (typeof value !== 'string' || BEYOND_LATIN1.test(value)) {
    throw new BadRequestException(ON_BEHALF_OF_INVALID);
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1'));
  } catch {
    throw new BadRequestException(ON_BEHALF_OF_INVALID);
  }
  if ([...decoded].length > ON_BEHALF_OF_MAX_LENGTH || NOT_PRINTABLE.test(decoded)) {
    throw new BadRequestException(ON_BEHALF_OF_INVALID);
  }

  return decoded;
}

/**
 * Who a request is (ADR 0001), from its headers: a bearer credential when present; without one,
 * the deprecated mutation token (where the route accepts it) or AUTH_DISABLED may stand in.
 * Shared by the pre-parsing hook, which refuses requests without valid credentials before their
 * body is read, and the guard, which also checks the route's scopes.
 */
@Injectable()
export class ClientAuthenticator {
  private readonly logger = new Logger('Audit');
  private readonly clients: ReadonlyMap<string, AuthClient>;
  private readonly anonymous: RequestClient = {
    id: ANONYMOUS_CLIENT_ID,
    scopes: new Set(ALL_SCOPES),
    credential: 'none',
  };

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.clients = new Map(config.AUTH_CLIENTS.map((client) => [client.id, client]));
  }

  authenticate(headers: IncomingHttpHeaders, acceptsMutationToken: boolean): Authentication {
    const authorization = headers.authorization;
    const tokenGrant = acceptsMutationToken && this.hasValidMutationToken(headers);

    if (authorization !== undefined && authorization !== '') {
      const credential = parseBearer(authorization);
      if (!credential) {
        return { refusal: 'malformed' };
      }

      const client = this.clients.get(credential.clientId);
      // Hashes and compares also for an unknown id, so the answer takes the same time.
      const matched = matchSecret(client?.secretHashes, credential.secret);
      if (!client) {
        return { refusal: 'unknown-client', clientId: credential.clientId };
      }
      if (!matched) {
        return { refusal: 'wrong-secret', clientId: client.id };
      }

      return {
        client: {
          id: client.id,
          scopes: new Set<Scope>([...client.scopes, ...(tokenGrant ? MUTATION_TOKEN_SCOPES : [])]),
          credential: 'bearer',
          ...(tokenGrant ? { mutationToken: true as const } : {}),
        },
      };
    }

    if (tokenGrant) {
      return {
        client: {
          id: MUTATION_TOKEN_CLIENT_ID,
          scopes: new Set(MUTATION_TOKEN_SCOPES),
          credential: 'mutation-token',
          mutationToken: true,
        },
      };
    }

    if (this.config.AUTH_DISABLED) {
      return { client: this.anonymous };
    }

    return { refusal: 'missing' };
  }

  /** One warning line with logger context `Audit` for a refused request. */
  logRefusal(request: FastifyRequest, status: number, details: Record<string, string>): void {
    markAudited(request);
    this.logger.warn(
      JSON.stringify({
        event: 'refused',
        status,
        ...details,
        method: request.method,
        route: request.routeOptions?.url ?? request.url,
      }),
    );
  }

  private hasValidMutationToken(headers: IncomingHttpHeaders): boolean {
    const presented = headers[MUTATION_TOKEN_HEADER];

    return (
      this.config.TRIPLE_MUTATION_TOKEN !== '' &&
      typeof presented === 'string' &&
      presented !== '' &&
      safeEqual(presented, this.config.TRIPLE_MUTATION_TOKEN)
    );
  }
}
