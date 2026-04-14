import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService } from '../db/database.service';
import { resolveOneDbWriteMapping } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { ValueStorageInput } from './one-db-value.types';

@Injectable()
export class ValueStorageService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
  ) {}

  async storeValue(input: ValueStorageInput): Promise<string> {
    const resolvedValue = resolveOneDbWriteMapping(input);

    return this.databaseService.transaction(async (executor) => {
      const storedValueId = await this.valueRepository.insertTypedValue(
        executor,
        resolvedValue.mapping,
        resolvedValue.rawValue,
      );

      return this.valueRepository.insertValueList(
        executor,
        resolvedValue.mapping.dataTypeId,
        storedValueId,
      );
    });
  }
}
