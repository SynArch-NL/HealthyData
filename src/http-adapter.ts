import { FastifyAdapter } from '@nestjs/platform-fastify';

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
    // Fastify 5 answers a route parameter above maxParamLength (default 100) with its own 414 in the
    // router, before any hook, so the authentication hook would not run. HD has no regex parameters,
    // and Node already bounds the request line (16 KiB with its default header limit).
    routerOptions: { maxParamLength: MAX_ROUTE_PARAM_LENGTH },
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
