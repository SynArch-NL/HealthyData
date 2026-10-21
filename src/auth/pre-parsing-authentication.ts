import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { AUTHENTICATION_REQUIRED_MESSAGE, ClientAuthenticator } from './client-authenticator';

/** Route patterns that need no credentials: `/health` (`@Public()`) and the OpenAPI document and UI. */
export const PUBLIC_ROUTES: readonly string[] = ['/health'];
const PUBLIC_PREFIX = '/docs';

/** Whether a matched route is public. A request that matches no route (404) is not. */
export function isPublicRoute(routeUrl: string | undefined): boolean {
  return routeUrl !== undefined && (PUBLIC_ROUTES.includes(routeUrl) || routeUrl === PUBLIC_PREFIX || routeUrl.startsWith(`${PUBLIC_PREFIX}/`));
}

/**
 * Refuses a request without valid credentials in Fastify's `onRequest` hook, before its body is
 * parsed: an anonymous caller cannot make HD parse a body up to HTTP_BODY_LIMIT_BYTES, and gets
 * the same 401 for broken JSON as for any other request. A valid bearer credential, the deprecated
 * mutation token (whose route the guard then checks) and AUTH_DISABLED pass; the guard checks the
 * route's scopes. The answer is the body the exception filter writes for the guard's 401.
 */
@Injectable()
export class PreParsingAuthentication implements OnModuleInit {
  constructor(
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    @Inject(ClientAuthenticator) private readonly authenticator: ClientAuthenticator,
  ) {}

  onModuleInit(): void {
    const fastify = this.adapterHost.httpAdapter?.getInstance<FastifyInstance>();
    if (!fastify || typeof fastify.addHook !== 'function') {
      return;
    }

    fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
      if (isPublicRoute(request.routeOptions?.url)) {
        return;
      }

      const authentication = this.authenticator.authenticate(request.headers, true);
      if ('client' in authentication) {
        return;
      }

      this.authenticator.logRefusal(request, 401, { reason: authentication.refusal, ...(authentication.clientId ? { client: authentication.clientId } : {}) });
      void reply
        .code(401)
        .header('WWW-Authenticate', 'Bearer')
        .send({ statusCode: 401, message: AUTHENTICATION_REQUIRED_MESSAGE, method: request.method, path: request.url, timestamp: new Date().toISOString() });
      return reply;
    });
  }
}
