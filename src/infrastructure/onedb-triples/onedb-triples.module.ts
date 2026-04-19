import { Module } from '@nestjs/common';

import { ValidationModule } from '../../validation/validation.module';
import { DatabaseModule } from '../db/database.module';
import { OneDbTypedValuesModule } from '../onedb-values/onedb-typed-values.module';
import { TripleRepository } from './triple.repository';
import { TripleService } from './triple.service';

@Module({
  imports: [DatabaseModule, OneDbTypedValuesModule, ValidationModule],
  providers: [TripleRepository, TripleService],
  exports: [TripleRepository, TripleService],
})
export class OneDbTriplesModule {}
