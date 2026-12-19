import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { clientFields } from './audit.interceptor';
import { type Scope, scopeRequiredMessage } from '../config/auth.config';
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  ClientAuthenticator,
  ON_BEHALF_OF_HEADER,
  parseOnBehalfOf,
  refusalDetails,
} from './client-authenticator';
import { IS_PUBLIC } from './public.decorator';
import { type RequestClient, setRequestClient } from '../common/request-context';
import { REQUIRED_SCOPES } from './require-scopes.decorator';

export {
  AUTHENTICATION_REQUIRED_MESSAGE,
  ON_BEHALF_OF_HEADER,
  parseOnBehalfOf,
} from './client-authenticator';

/**
 * Authenticates every request to a route that is not `@Public()` (a client certificate or a bearer
 * credential, `ClientAuthenticator`) and checks the route's scopes (ADR 0001). Requests without
 * valid credentials have been refused already, before their body was
 * parsed (`PreParsingAuthentication`); the guard authenticates again with the same
 * `ClientAuthenticator`, so it does not depend on the hook, and answers the same 401. A valid
 * credential without the scope answers 403 naming the scope. The client is recorded on the
 * request for the request context and the audit line.
 *
 * The guard is synchronous: it hashes the presented secret, nothing else.
 */
@Injectable()
export class ClientAuthGuard implements CanActivate {
  constructor(
    @Inject(ClientAuthenticator) private readonly authenticator: ClientAuthenticator,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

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
    const required = this.reflector.getAllAndOverride<Scope[] | undefined>(
      REQUIRED_SCOPES,
      targets,
    );

    const authentication = this.authenticator.authenticate(request.headers, request.raw.socket);
    if (authentication.certificateExpired) {
      // The connection outlived its client certificate; the next one presents the renewed one.
      reply.header('Connection', 'close');
    }
    if (!('client' in authentication)) {
      this.authenticator.logRefusal(request, 401, refusalDetails(authentication));
      reply.header('WWW-Authenticate', 'Bearer');
      throw new UnauthorizedException(AUTHENTICATION_REQUIRED_MESSAGE);
    }

    if (authentication.ignoredCertificate) {
      this.authenticator.logIgnoredCertificate(
        request,
        authentication.client,
        authentication.ignoredCertificate,
      );
    }

    let onBehalfOf: string | undefined;
    try {
      onBehalfOf = parseOnBehalfOf(request.headers[ON_BEHALF_OF_HEADER]);
    } catch (error: unknown) {
      this.authenticator.logRefusal(request, 400, {
        reason: 'invalid-on-behalf-of',
        ...clientFields(authentication.client),
      });
      throw error;
    }
    const client: RequestClient = {
      ...authentication.client,
      ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
    };

    // Fail closed: a route that names no scope is a mistake, not an open route.
    const missing = required ? required.find((scope) => !client.scopes.has(scope)) : undefined;
    if (!required || missing) {
      this.authenticator.logRefusal(request, 403, {
        reason: missing ? `missing ${missing}` : 'route without scope',
        ...clientFields(client),
        ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
      });
      throw new ForbiddenException(
        missing ? scopeRequiredMessage(missing) : 'No scope is defined for this route',
      );
    }

    setRequestClient(request, client);
    return true;
  }
}
