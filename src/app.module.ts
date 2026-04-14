import { Module } from '@nestjs/common';

import { HealthModule } from './api/health/health.module';
import { DatabaseModule } from './infrastructure/db/database.module';
import { OneDbTriplesModule } from './infrastructure/onedb-triples/onedb-triples.module';
import { OneDbTypedValuesModule } from './infrastructure/onedb-values/onedb-typed-values.module';

@Module({
  imports: [DatabaseModule, HealthModule, OneDbTypedValuesModule, OneDbTriplesModule],
})
export class AppModule {}
