import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiExtension, ApiForbiddenResponse, ApiHeader, ApiUnauthorizedResponse } from '@nestjs/swagger';

import type { Scope } from './auth.config';

export const REQUIRED_SCOPES = 'healthydata:auth:scopes';
export const ACCEPTS_MUTATION_TOKEN = 'healthydata:auth:mutation-token';
/** OpenAPI extension that lists an operation's scopes; `configureHttpApp` names them in the description. */
export const REQUIRED_SCOPES_EXTENSION = 'x-required-scopes';

/**
 * The scopes a client needs for a route. Every route is either `@Public()` or names its scopes; the
 * guard refuses a route that does neither.
 */
export function RequireScopes(...scopes: [Scope, ...Scope[]]): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(REQUIRED_SCOPES, scopes),
    ApiBearerAuth(),
    ApiExtension(REQUIRED_SCOPES_EXTENSION, scopes),
    ApiHeader({
      name: 'x-on-behalf-of',
      required: false,
      description: 'Optional opaque identifier of the end user the client acts for, at most 256 printable characters (else 400). Logged in the audit line and set as hd.on_behalf_of in PostgreSQL; HD does not interpret it.',
    }),
    ApiUnauthorizedResponse({ description: 'Missing, unknown or wrong client credentials.' }),
    ApiForbiddenResponse({ description: 'The client lacks a required scope; the message names it.' }),
  );
}

/**
 * Deprecated: lets the `x-triple-mutation-token` header grant `triples:transaction` and
 * `shapes:write` on this route while `TRIPLE_MUTATION_TOKEN` is set.
 */
export const AcceptsMutationToken = (): MethodDecorator & ClassDecorator => SetMetadata(ACCEPTS_MUTATION_TOKEN, true);
