import { Module } from '@nestjs/common';

import { DatabaseModule } from '../db/database.module';
import { OneDbValueRepository } from './one-db-value.repository';
import { ValueLookupService } from './value-lookup.service';
import { ValueReadService } from './value-read.service';
import { ValueStorageService } from './value-storage.service';

@Module({
  imports: [DatabaseModule],
  providers: [OneDbValueRepository, ValueStorageService, ValueReadService, ValueLookupService],
  exports: [ValueStorageService, ValueReadService, ValueLookupService],
})
export class OneDbTypedValuesModule {}
