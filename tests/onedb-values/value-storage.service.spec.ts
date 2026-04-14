import { describe, expect, it, vi } from 'vitest';

import { ValueStorageService } from '../../src/infrastructure/onedb-values/value-storage.service';
import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { OneDbValueRepository } from '../../src/infrastructure/onedb-values/one-db-value.repository';

describe('ValueStorageService', () => {
  it('stores integer values through dtInt and valueList inside a transaction', async () => {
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

    const service = new ValueStorageService(databaseService, valueRepository);

    await expect(service.storeValue({ type: 'integer', value: 42 })).resolves.toBe('7001');
    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      executor,
      expect.objectContaining({ dataTypeId: 3, tableName: 'dtInt' }),
      42,
    );
    expect(valueRepository.insertValueList).toHaveBeenCalledWith(executor, 3, '103');
  });

  it('stores long text in dtNVarCharMax without exposing dt-table choice to callers', async () => {
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback({} as QueryExecutor),
      ),
    } as unknown as DatabaseService;
    const valueRepository = {
      insertTypedValue: vi.fn().mockResolvedValue('116'),
      insertValueList: vi.fn().mockResolvedValue('8001'),
    } as unknown as OneDbValueRepository;

    const service = new ValueStorageService(databaseService, valueRepository);

    await service.storeValue({ type: 'string', value: 'x'.repeat(400) });

    expect(valueRepository.insertTypedValue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ dataTypeId: 16, tableName: 'dtNVarCharMax' }),
      'x'.repeat(400),
    );
  });
});
