import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { APP_CONFIG } from '../infrastructure/db/database.constants';
import type { AppConfig } from '../validation/env.schema';
import { ALL_SCOPES, type AuthClient, type Scope, scopeRequiredMessage } from './auth.config';
import { matchSecret, parseBearer, safeEqual } from './client-credentials';
import { IS_PUBLIC } from './public.decorator';
import {
  ANONYMOUS_CLIENT_ID,
  MUTATION_TOKEN_CLIENT_ID,
  type RequestClient,
  setRequestClient,
} from './request-context';
import { ACCEPTS_MUTATION_TOKEN, REQUIRED_SCOPES } from './require-scopes.decorator';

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
const MUTATION_TOKEN_SCOPES: readonly Scope[] = ['triples:transaction', 'shapes:write'];

type Refusal = 'missing' | 'malformed' | 'unknown-client' | 'wrong-secret';
type Authentication = { client: RequestClient } | { refusal: Refusal; clientId?: string };

/**
 * `x-on-behalf-of`: optional and opaque, at most 256 printable characters; anything else is a 400.
 * An empty header counts as absent.
 */
export function parseOnBehalfOf(value: string | string[] | undefined): string | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }

  if (typeof value !== 'string' || value.length > ON_BEHALF_OF_MAX_LENGTH || NOT_PRINTABLE.test(value)) {
    throw new BadRequestException(`${ON_BEHALF_OF_HEADER} must be at most ${ON_BEHALF_OF_MAX_LENGTH} printable characters`);
  }

  return value;
}

/**
 * Authenticates every request to a route that is not `@Public()` and checks the route's scopes
 * (ADR 0001). A bearer credential is checked when present; without one, the deprecated mutation
 * token (on the route that accepts it) or AUTH_DISABLED may stand in. Missing, malformed, unknown
 * and wrong credentials all answer the same 401; a valid credential without the scope answers 403
 * naming the scope. The client is recorded on the request for the request context and the audit
 * line.
 *
 * The guard is synchronous: it hashes the presented secret, nothing else.
 */
@Injectable()
export class ClientAuthGuard implements CanActivate {
  private readonly logger = new Logger('Audit');
  private readonly clients: ReadonlyMap<string, AuthClient>;
  private readonly anonymous: RequestClient = {
    id: ANONYMOUS_CLIENT_ID,
    scopes: new Set(ALL_SCOPES),
    credential: 'none',
  };

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {
    this.clients = new Map(config.AUTH_CLIENTS.map((client) => [client.id, client]));
  }

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets)) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const required = this.reflector.getAllAndOverride<Scope[] | undefined>(REQUIRED_SCOPES, targets);
    const acceptsMutationToken = this.reflector.getAllAndOverride<boolean | undefined>(ACCEPTS_MUTATION_TOKEN, targets) === true;

    const authentication = this.authenticate(request, acceptsMutationToken);
    if (!('client' in authentication)) {
      this.refuse(request, 401, { reason: authentication.refusal, ...(authentication.clientId ? { client: authentication.clientId } : {}) });
      reply.header('WWW-Authenticate', 'Bearer');
      throw new UnauthorizedException(AUTHENTICATION_REQUIRED_MESSAGE);
    }

    let onBehalfOf: string | undefined;
    try {
      onBehalfOf = parseOnBehalfOf(request.headers[ON_BEHALF_OF_HEADER]);
    } catch (error: unknown) {
      this.refuse(request, 400, { reason: 'invalid-on-behalf-of', client: authentication.client.id });
      throw error;
    }
    const client: RequestClient = { ...authentication.client, ...(onBehalfOf !== undefined ? { onBehalfOf } : {}) };

    // Fail closed: a route that names no scope is a mistake, not an open route.
    const missing = required ? required.find((scope) => !client.scopes.has(scope)) : undefined;
    if (!required || missing) {
      this.refuse(request, 403, { reason: missing ? `missing ${missing}` : 'route without scope', client: client.id, credential: client.credential, ...(onBehalfOf !== undefined ? { onBehalfOf } : {}) });
      throw new ForbiddenException(missing ? scopeRequiredMessage(missing) : 'No scope is defined for this route');
    }

    setRequestClient(request, client);
    return true;
  }

  private authenticate(request: FastifyRequest, acceptsMutationToken: boolean): Authentication {
    const authorization = request.headers.authorization;
    const tokenGrant = acceptsMutationToken && this.hasValidMutationToken(request);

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

  private hasValidMutationToken(request: FastifyRequest): boolean {
    const presented = request.headers[MUTATION_TOKEN_HEADER];

    return (
      this.config.TRIPLE_MUTATION_TOKEN !== '' &&
      typeof presented === 'string' &&
      presented !== '' &&
      safeEqual(presented, this.config.TRIPLE_MUTATION_TOKEN)
    );
  }

  private refuse(request: FastifyRequest, status: number, details: Record<string, string>): void {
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
}
