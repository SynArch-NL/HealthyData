import { Module } from '@nestjs/common';

import { HealthModule } from './api/health/health.module';
import { TriplesModule } from './api/triples/triples.module';

@Module({
  imports: [HealthModule, TriplesModule],
})
export class AppModule {}
