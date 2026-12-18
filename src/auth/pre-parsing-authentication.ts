import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { logRefusedRequest } from '../common/filters/all-exceptions.filter';
import { routerErrorPayload, setRouterErrorHandler } from '../http-adapter';
import { APP_CONFIG } from '../infrastructure/db/database.constants';
import type { AppConfig } from '../validation/env.schema';
import { rememberPeer } from './audit-line';
import { isMutating, writeAuditLine } from './audit.interceptor';
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  type Authentication,
  ClientAuthenticator,
  ON_BEHALF_OF_HEADER,
  parseOnBehalfOf,
  refusalDetails,
} from './client-authenticator';
import {
  getAuthenticatedBeforeParsing,
  setAuthenticatedBeforeParsing,
  wasAudited,
} from './request-context';
import { ROUTE_CONFIG_SCOPES } from './require-scopes.decorator';

/**
 * Route patterns that need no credentials: `/health` (`@Public()`) and the OpenAPI document and UI.
 */
export const PUBLIC_ROUTES: readonly string[] = ['/health'];
const PUBLIC_PREFIX = '/docs';

/** Whether a matched route is public. A request that matches no route (404) is not. */
export function isPublicRoute(routeUrl: string | undefined): boolean {
  return (
    routeUrl !== undefined &&
    (PUBLIC_ROUTES.includes(routeUrl) ||
      routeUrl === PUBLIC_PREFIX ||
      routeUrl.startsWith(`${PUBLIC_PREFIX}/`))
  );
}

/**
 * Refuses a request without valid credentials in Fastify's `onRequest` hook, before its body is
 * parsed: an anonymous caller cannot make HD parse a body up to HTTP_BODY_LIMIT_BYTES, and gets
 * the same 401 for broken JSON as for any other request. A valid client certificate or bearer
 * credential and AUTH_DISABLED pass; the guard checks the route's scopes. The answer is the body
 * the exception filter writes for the guard's 401.
 *
 * The hook keeps who it authenticated on the request. A request that Fastify answers before the
 * guard and the audit interceptor run (a body it cannot parse, 400; a body above
 * HTTP_BODY_LIMIT_BYTES, 413) gets its audit line from the `onResponse` hook, with that client;
 * a request that the interceptor or a refusal has already logged gets no second line.
 */
@Injectable()
export class PreParsingAuthentication implements OnModuleInit {
  constructor(
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    @Inject(ClientAuthenticator) private readonly authenticator: ClientAuthenticator,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    const fastify = this.adapterHost.httpAdapter?.getInstance<FastifyInstance>();
    if (!fastify || typeof fastify.addHook !== 'function') {
      return;
    }

    fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
      rememberPeer(request);
      if (isPublicRoute(request.routeOptions?.url)) {
        return;
      }

      const authentication = this.authenticate(request, reply);
      if ('client' in authentication) {
        // The guard checks x-on-behalf-of and answers 400; here a bad value is just left out.
        let onBehalfOf: string | undefined;
        try {
          onBehalfOf = parseOnBehalfOf(request.headers[ON_BEHALF_OF_HEADER]);
        } catch {
          onBehalfOf = undefined;
        }
        setAuthenticatedBeforeParsing(request, {
          ...authentication.client,
          ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
        });
        return;
      }

      this.refuse(request, reply, authentication);
      return reply;
    });

    // Fastify's router answers a path it cannot decode before this hook runs; such a request gets
    // the same 401 without credentials, and HD's error payload and log line with them.
    setRouterErrorHandler(fastify, (error, request, reply) => {
      const authentication = this.authenticate(request, reply);
      if (!('client' in authentication)) {
        this.refuse(request, reply, authentication);
        return;
      }
      const statusCode = error.statusCode ?? 400;
      logRefusedRequest(request, statusCode, error);
      void reply.code(statusCode).send(routerErrorPayload(error, request));
    });

    fastify.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
      const client = getAuthenticatedBeforeParsing(request);
      if (!client || wasAudited(request)) {
        return;
      }
      const scopes = (
        request.routeOptions?.config as unknown as Record<string, unknown> | undefined
      )?.[ROUTE_CONFIG_SCOPES] as string[] | undefined;
      if (!isMutating(scopes) && !(scopes && this.config.AUDIT_LOG_READS)) {
        return;
      }
      writeAuditLine(
        client,
        request,
        reply.statusCode,
        Math.round(reply.elapsedTime),
        {},
        isMutating(scopes),
      );
    });
  }

  /**
   * Authenticates a request before the guard, for the hook and for a request the router refused.
   * Closes a connection that outlived its client certificate, and writes the `certificate-ignored`
   * line for a client that authenticated otherwise: here too, not only in the guard, because
   * Fastify answers some requests before the guard runs. One line per connection, whichever logs
   * first.
   */
  private authenticate(request: FastifyRequest, reply: FastifyReply): Authentication {
    const authentication = this.authenticator.authenticate(request.headers, request.raw.socket);
    if (authentication.certificateExpired) {
      // The connection outlived its client certificate; the next one presents the renewed one.
      void reply.header('Connection', 'close');
    }
    if ('client' in authentication && authentication.ignoredCertificate) {
      this.authenticator.logIgnoredCertificate(
        request,
        authentication.client,
        authentication.ignoredCertificate,
      );
    }
    return authentication;
  }

  /** The 401 of a request without valid credentials, with its refusal line: the guard's answer. */
  private refuse(
    request: FastifyRequest,
    reply: FastifyReply,
    authentication: Extract<Authentication, { refusal: unknown }>,
  ): void {
    this.authenticator.logRefusal(request, 401, refusalDetails(authentication));
    void reply.code(401).header('WWW-Authenticate', 'Bearer').send({
      statusCode: 401,
      message: AUTHENTICATION_REQUIRED_MESSAGE,
      method: request.method,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}
