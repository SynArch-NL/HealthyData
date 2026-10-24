import { FastifyAdapter } from '@nestjs/platform-fastify';

import { httpsServerOptions, type TlsSettings } from './infrastructure/tls/tls-context.service';
import type { AppConfig } from './validation/env.schema';

export type HttpAdapterConfig = Pick<AppConfig, 'HTTP_BODY_LIMIT_BYTES'> & Partial<TlsSettings>;

/**
 * The Fastify adapter of the API. With `TLS_MODE=required` it listens on HTTPS with the configured
 * certificate; `TlsContextService.attach` keeps that certificate current afterwards.
 */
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

  return new FastifyAdapter({
    logger: false,
    bodyLimit: config.HTTP_BODY_LIMIT_BYTES,
    ...(https ? { https } : {}),
  });
}
