import { Module } from '@nestjs/common';

import { HealthModule } from './api/health/health.module';
import { TriplesModule } from './api/triples/triples.module';
import { ValidationApiModule } from './api/validation/validation.module';
import { AuthModule } from './auth/auth.module';
import { TlsModule } from './infrastructure/tls/tls.module';

@Module({
  imports: [AuthModule, TlsModule, HealthModule, TriplesModule, ValidationApiModule],
})
export class AppModule {}
