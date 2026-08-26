import { FastifyAdapter } from '@nestjs/platform-fastify';

import type { AppConfig } from './validation/env.schema';

export function createHttpAdapter(config: Pick<AppConfig, 'HTTP_BODY_LIMIT_BYTES'>): FastifyAdapter {
  return new FastifyAdapter({
    logger: false,
    bodyLimit: config.HTTP_BODY_LIMIT_BYTES,
  });
}
