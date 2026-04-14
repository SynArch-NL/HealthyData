import { Inject, Injectable } from '@nestjs/common';

import { HealthStatus } from '../../domain/health/health-status';
import { DatabaseService } from '../../infrastructure/db/database.service';

const SERVICE_NAME = 'onedb-epd-api';

@Injectable()
export class HealthService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
  ) {}

  async getStatus(): Promise<HealthStatus> {
    const database = await this.databaseService.ping();

    return {
      status: 'ok',
      service: SERVICE_NAME,
      timestamp: new Date().toISOString(),
      database,
    };
  }
}
