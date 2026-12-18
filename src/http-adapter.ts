import { STATUS_CODES } from 'node:http';

import { Logger } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { stackForLog } from './common/log-text';
import { httpsServerOptions, type TlsSettings } from './infrastructure/tls/tls-context.service';
import type { AppConfig } from './validation/env.schema';

export type HttpAdapterConfig = Pick<AppConfig, 'HTTP_BODY_LIMIT_BYTES'> &
  Partial<Pick<AppConfig, 'HTTP_REQUEST_TIMEOUT_MS'>> &
  Partial<TlsSettings>;

/**
 * The Fastify adapter of the API. With `TLS_MODE=required` it listens on HTTPS with the configured
 * certificate; `TlsContextService.attach` keeps that certificate current afterwards.
 */
/** Longer than any request line Node accepts with its default header limit. */
export const MAX_ROUTE_PARAM_LENGTH = 16 * 1024;

/** Answers a request that Fastify's router refuses before any hook runs. */
export type RouterErrorHandler = (
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
) => void;

const routerErrorHandlers = new WeakMap<object, RouterErrorHandler>();
const routerErrorLogger = new Logger('HttpAdapter');

/**
 * Sets how the app answers a request that Fastify's router refuses before any hook or guard runs:
 * a path with an invalid percent-encoding (400) or a parameter above maxParamLength (414). The
 * authentication module sets it (PreParsingAuthentication), so such a request gets HD's 401, or
 * HD's error payload and log line, like any other request.
 */
export function setRouterErrorHandler(fastify: FastifyInstance, handler: RouterErrorHandler): void {
  routerErrorHandlers.set(fastify, handler);
}

/**
 * HD's error payload for a request the router refused, with the status text, never the caller's
 * text.
 */
export function routerErrorPayload(error: FastifyError, request: FastifyRequest) {
  const statusCode = error.statusCode ?? 400;
  return {
    statusCode,
    message: STATUS_CODES[statusCode] ?? 'Bad Request',
    method: request.method,
    path: request.url,
    timestamp: new Date().toISOString(),
  };
}

function answerRouterError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const handler = routerErrorHandlers.get(request.server);
  if (handler) {
    // Fastify calls this outside any try/catch: a throw here would end the process.
    try {
      handler(error, request, reply);
    } catch (failure: unknown) {
      routerErrorLogger.error(
        `Answering a request the router refused failed`,
        stackForLog(failure),
      );
      if (!reply.sent)
        void reply.code(500).send({
          ...routerErrorPayload(error, request),
          statusCode: 500,
          message: 'Internal server error',
        });
    }
    return;
  }
  // An app without the authentication module, as in some tests: HD's payload all the same.
  void reply.code(error.statusCode ?? 400).send(routerErrorPayload(error, request));
}

export function createHttpAdapter(config: HttpAdapterConfig): FastifyAdapter {
  const https =
    config.TLS_MODE === 'required'
      ? httpsServerOptions({
          TLS_MODE: config.TLS_MODE,
          TLS_CERT_FILE: config.TLS_CERT_FILE ?? '',
          TLS_KEY_FILE: config.TLS_KEY_FILE ?? '',
          TLS_MIN_VERSION: config.TLS_MIN_VERSION ?? 'TLSv1.2',
          TLS_CLIENT_CERT: config.TLS_CLIENT_CERT ?? 'off',
          TLS_CLIENT_CA_FILE: config.TLS_CLIENT_CA_FILE ?? '',
        })
      : undefined;

  const adapter = new FastifyAdapter({
    logger: false,
    bodyLimit: config.HTTP_BODY_LIMIT_BYTES,
    // Fastify 5's router refuses a route parameter above maxParamLength (default 100) with a 414;
    // frameworkErrors gives it HD's 401 or payload, but an authenticated request with a long
    // parameter would not reach its route. HD has no regex parameters, and Node already bounds the
    // request line (16 KiB with its default header limit).
    routerOptions: { maxParamLength: MAX_ROUTE_PARAM_LENGTH },
    frameworkErrors: answerRouterError,
    // Fastify turns Node's limit on receiving a request off (0) unless it is given one, and HD has
    // no proxy in front of it that would bound a client that sends slowly.
    ...(config.HTTP_REQUEST_TIMEOUT_MS ? { requestTimeout: config.HTTP_REQUEST_TIMEOUT_MS } : {}),
    ...(https ? { https } : {}),
  });
  if (config.HTTP_REQUEST_TIMEOUT_MS) {
    // Node bounds a whole request by the larger of headersTimeout (60 s by default) and
    // requestTimeout, so a shorter limit needs a headersTimeout that is no longer.
    const server = adapter.getInstance().server;
    server.headersTimeout = Math.min(server.headersTimeout, config.HTTP_REQUEST_TIMEOUT_MS);
  }
  return adapter;
}
