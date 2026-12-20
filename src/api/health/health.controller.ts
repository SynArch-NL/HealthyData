import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';

import { HealthService } from '../../application/services/health.service';
import { Public } from '../../auth/public.decorator';
import { ApiErrorResponses } from '../error-responses';
import { HealthResponseDto } from './health.contracts';

@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(HealthService) private readonly healthService: HealthService) {}

  @Get()
  @ApiOkResponse({
    type: HealthResponseDto,
    description: "HD runs, and PostgreSQL answered over the health check's own connection.",
  })
  @ApiErrorResponses({
    503: "PostgreSQL did not answer over the health check's own connection, or not within DB_STATEMENT_TIMEOUT_MS plus five seconds (message `Database is unavailable`, without a code).",
  })
  async getHealth(): Promise<HealthResponseDto> {
    return this.healthService.getStatus();
  }
}
