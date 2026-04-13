import { Module } from '@nestjs/common';

import { HealthModule } from './api/health/health.module';
import { DatabaseModule } from './infrastructure/db/database.module';

@Module({
  imports: [DatabaseModule, HealthModule],
})
export class AppModule {}

