import { Module } from '@nestjs/common';

import { DatabaseModule } from '../db/database.module';
import { OneDbValueRepository } from './one-db-value.repository';
import { ValueReadService } from './value-read.service';
import { ValueStorageService } from './value-storage.service';

@Module({
  imports: [DatabaseModule],
  providers: [OneDbValueRepository, ValueStorageService, ValueReadService],
  exports: [ValueStorageService, ValueReadService],
})
export class OneDbTypedValuesModule {}
