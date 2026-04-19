import { Module } from '@nestjs/common';

import { HealthModule } from './api/health/health.module';
import { TriplesModule } from './api/triples/triples.module';
import { ValidationApiModule } from './api/validation/validation.module';

@Module({
  imports: [HealthModule, TriplesModule, ValidationApiModule],
})
export class AppModule {}
