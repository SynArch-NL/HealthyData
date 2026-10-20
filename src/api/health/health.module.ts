import { Module } from '@nestjs/common';

import { HealthService } from '../../application/services/health.service';
import { DatabaseModule } from '../../infrastructure/db/database.module';
import { TlsModule } from '../../infrastructure/tls/tls.module';
import { HealthController } from './health.controller';

@Module({
  imports: [DatabaseModule, TlsModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
