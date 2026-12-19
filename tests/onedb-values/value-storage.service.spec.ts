import { describe, expect, it, vi } from 'vitest';

import type { QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { OneDbValueRepository } from '../../src/infrastructure/onedb-values/one-db-value.repository';
import type { ValueStorageInput } from '../../src/infrastructure/onedb-values/one-db-value.types';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import { ValueStorageService } from '../../src/infrastructure/onedb-values/value-storage.service';

describe('ValueStorageService.storeValueInTransaction', () => {
  const executor = {} as QueryExecutor;

  function setup(reusableId: string | null) {
    const valueRepository = {
      insertTypedValue: vi.fn<OneDbValueRepository['insertTypedValue']>().mockResolvedValue('103'),
      insertValueList: vi.fn<OneDbValueRepository['insertValueList']>().mockResolvedValue('7001'),
    };
    const valueLookupService = {
      findReusableValueListId: vi
        .fn<ValueLookupService['findReusableValueListId']>()
        .mockResolvedValue(reusableId),
    };
    const service = new ValueStorageService(
      valueRepository as unknown as OneDbValueRepository,
      valueLookupService as unknown as ValueLookupService,
    );

    return { service, valueRepository };
  }

  it.each<[ValueStorageInput, { dataTypeId: number; tableName: string }, unknown]>([
    [{ type: 'short', value: 42 }, { dataTypeId: 1, tableName: 'dtShort' }, 42],
    [{ type: 'long', value: '3000000000' }, { dataTypeId: 3, tableName: 'dtLong' }, '3000000000'],
    [
      { type: 'integer', value: '9223372036854775808' },
      { dataTypeId: 5, tableName: 'dtInteger' },
      '9223372036854775808',
    ],
    // The parse gave the canonical decimal, which the storage mapping writes as it is (#140).
    [{ type: 'decimal', value: '67890.5' }, { dataTypeId: 4, tableName: 'dtDecimal' }, '67890.5'],
    [
      { type: 'hexBinary', value: '0A0B' },
      { dataTypeId: 13, tableName: 'dtBinary' },
      Buffer.from('0a0b', 'hex'),
    ],
    [
      { type: 'string', value: 'x'.repeat(400) },
      { dataTypeId: 11, tableName: 'dtString' },
      'x'.repeat(400),
    ],
  ])(
    'stores a new $type in its table and registers it in valueList',
    async (input, mapping, stored) => {
      const { service, valueRepository } = setup(null);

      await expect(service.storeValueInTransaction(executor, input)).resolves.toBe('7001');
      expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
        executor,
        expect.objectContaining(mapping),
        stored,
      );
      expect(valueRepository.insertValueList).toHaveBeenCalledWith(
        executor,
        mapping.dataTypeId,
        '103',
      );
    },
  );

  it('stores a qualified value with its qualifier', async () => {
    const { service, valueRepository } = setup(null);

    await service.storeValueInTransaction(executor, {
      type: 'langString',
      value: 'Hallo',
      language: 'nl',
    });
    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 16, tableName: 'dtLangString' }),
      'Hallo',
      'nl',
    );
  });

  it('reuses the valueList row of a stored value', async () => {
    const { service, valueRepository } = setup('existing-value-list-id');

    await expect(
      service.storeValueInTransaction(executor, {
        type: 'uri',
        value: 'https://example.org/reused',
      }),
    ).resolves.toBe('existing-value-list-id');
    expect(valueRepository.insertTypedValue).not.toHaveBeenCalled();
    expect(valueRepository.insertValueList).not.toHaveBeenCalled();
  });
});
