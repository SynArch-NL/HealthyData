import { Controller, Get } from '@nestjs/common';

import { HealthService } from '../../application/services/health.service';
import { HealthStatus } from '../../domain/health/health-status';

@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  async getHealth(): Promise<HealthStatus> {
    return this.healthService.getStatus();
  }
}

