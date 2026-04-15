import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { OneDbValueRepository } from '../../src/infrastructure/onedb-values/one-db-value.repository';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import { ValueStorageService } from '../../src/infrastructure/onedb-values/value-storage.service';

describe('ValueStorageService', () => {
  it('stores short values through dtShort inside a transaction', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValue('103'),
      insertValueList: vi.fn().mockResolvedValue('7001'),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'short', value: 42 })).resolves.toBe('7001');
    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 1, tableName: 'dtShort' }),
      42,
    );
    expect(valueRepository.insertValueList).toHaveBeenCalledWith(executor, 1, '103');
  });

  it('stores long values in dtLong', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValue('104'),
      insertValueList: vi.fn().mockResolvedValue('7002'),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'long', value: '3000000000' })).resolves.toBe('7002');
    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 3, tableName: 'dtLong' }),
      '3000000000',
    );
    expect(valueRepository.insertValueList).toHaveBeenCalledWith(executor, 3, '104');
  });

  it('stores generic integer values in dtInteger', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValueOnce('105'),
      insertValueList: vi.fn().mockResolvedValueOnce('7003'),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'integer', value: '9223372036854775808' })).resolves.toBe('7003');

    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 5, tableName: 'dtInteger' }),
      '9223372036854775808',
    );
    expect(valueRepository.insertValueList).toHaveBeenCalledWith(executor, 5, '105');
  });

  it('stores explicit decimal inputs in dtDecimal', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValueOnce('106'),
      insertValueList: vi.fn().mockResolvedValueOnce('7004'),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'decimal', value: '67890.500' })).resolves.toBe('7004');

    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 4, tableName: 'dtDecimal' }),
      '67890.5',
    );
    expect(valueRepository.insertValueList).toHaveBeenCalledWith(executor, 4, '106');
  });

  it('stores explicit hexBinary inputs in dtBinary', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValueOnce('113'),
      insertValueList: vi.fn().mockResolvedValueOnce('7006'),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'hexBinary', value: '0a0b' })).resolves.toBe('7006');

    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 13, tableName: 'dtBinary' }),
      expect.any(Buffer),
    );
    expect(valueRepository.insertValueList).toHaveBeenCalledWith(executor, 13, '113');
  });

  it('stores strings in dtString without exposing dt-table choice to callers', async () => {
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback({} as QueryExecutor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValue('111'),
      insertValueList: vi.fn().mockResolvedValue('8001'),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await service.storeValue({ type: 'string', value: 'x'.repeat(400) });

    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ dataTypeId: 11, tableName: 'dtString' }),
      'x'.repeat(400),
    );
  });

  it('reuses an existing valueList id before attempting new storage', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn(),
      insertValueList: vi.fn(),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue('existing-value-list-id'),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'uri', value: 'https://example.org/reused' })).resolves.toBe(
      'existing-value-list-id',
    );
    expect(valueRepository.insertTypedValue).not.toHaveBeenCalled();
    expect(valueRepository.insertValueList).not.toHaveBeenCalled();
  });

  it('falls back to lookup when concurrent inserts hit unique constraints', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const uniqueTypedValueError = Object.assign(new Error('duplicate typed value'), {
      code: '23505',
      constraint: 'uq_dtstring_value',
    });
    const uniqueValueListError = Object.assign(new Error('duplicate valueList'), {
      code: '23505',
      constraint: 'uq_valuelist_datatype_valueid',
    });
    const valueRepository = {
      insertTypedValue: vi.fn().mockRejectedValue(uniqueTypedValueError),
      findTypedValueIdByExactValue: vi.fn().mockResolvedValue('typed-value-id'),
      insertValueList: vi.fn().mockRejectedValue(uniqueValueListError),
      findValueListByDataTypeAndValueId: vi.fn().mockResolvedValue({
        id: 'value-list-id',
        dataTypeId: 11,
        valueId: 'typed-value-id',
      }),
    } as unknown as OneDbValueRepository;
    const valueLookupService = {
      findReusableValueListId: vi.fn().mockResolvedValue(null),
    } as unknown as ValueLookupService;

    const service = new ValueStorageService(databaseService, valueRepository, valueLookupService);

    await expect(service.storeValue({ type: 'uri', value: 'https://example.org/race' })).resolves.toBe(
      'value-list-id',
    );
  });
});
