import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';
import type { OneDbValueRepository } from '../../src/infrastructure/onedb-values/one-db-value.repository';

describe('ValueReadService', () => {
  it('reads a stored value back through valueList and the mapped dt table', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 17, valueId: '217' }),
      findStoredValueById: vi.fn().mockResolvedValue(true),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('501')).resolves.toEqual({
      valueListId: '501',
      dataTypeId: 17,
      dataType: 'dtBit',
      rawValue: true,
    });
  });

  it('normalizes dtDateTime values back to canonical UTC ISO strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 10, valueId: '210' }),
      findStoredValueById: vi.fn().mockResolvedValue('2026-04-15 13:45:00.000'),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('510')).resolves.toEqual({
      valueListId: '510',
      dataTypeId: 10,
      dataType: 'dtDateTime',
      rawValue: '2026-04-15T13:45:00.000Z',
    });
  });

  it('normalizes dtDate values back to YYYY-MM-DD strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 9, valueId: '209' }),
      findStoredValueById: vi.fn().mockResolvedValue('2026-04-15'),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('509')).resolves.toEqual({
      valueListId: '509',
      dataTypeId: 9,
      dataType: 'dtDate',
      rawValue: '2026-04-15',
    });
  });

  it('normalizes dtBinary values back to uppercase hex strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 18, valueId: '218' }),
      findStoredValueById: vi.fn().mockResolvedValue(Buffer.from('0a0b', 'hex')),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('518')).resolves.toEqual({
      valueListId: '518',
      dataTypeId: 18,
      dataType: 'dtBinary',
      rawValue: '0A0B',
    });
  });

  it('throws not found when the valueList row does not exist', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue(null),
      findStoredValueById: vi.fn(),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('999')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws when valueList points to an unsupported dataTypeId', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 5, valueId: '199' }),
      findStoredValueById: vi.fn(),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('999')).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('throws when valueList points to a missing dt-row', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 13, valueId: '313' }),
      findStoredValueById: vi.fn().mockResolvedValue(null),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('999')).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});
