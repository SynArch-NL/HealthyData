import { Inject, Injectable } from '@nestjs/common';

import { HealthStatus } from '../../domain/health/health-status';
import { APP_CONFIG } from '../../infrastructure/db/database.constants';
import { DatabaseService } from '../../infrastructure/db/database.service';
import { TlsContextService } from '../../infrastructure/tls/tls-context.service';
import type { AppConfig } from '../../validation/env.schema';

const SERVICE_NAME = 'onedb-epd-api';

@Injectable()
export class HealthService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(TlsContextService)
    private readonly tlsContext: TlsContextService,
    @Inject(APP_CONFIG)
    private readonly config: AppConfig,
  ) {}

  async getStatus(): Promise<HealthStatus> {
    const database = await this.databaseService.ping();

    return {
      status: 'ok',
      service: SERVICE_NAME,
      timestamp: new Date().toISOString(),
      database,
      authentication: { mode: this.config.AUTH_DISABLED ? 'disabled' : 'enforced' },
      tls: this.tlsContext.status(),
    };
  }
}
