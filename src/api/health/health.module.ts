import { Module } from '@nestjs/common';

import { HealthService } from '../../application/services/health.service';
import { DatabaseModule } from '../../infrastructure/db/database.module';
import { HealthController } from './health.controller';

@Module({
  imports: [DatabaseModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}

