import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { DatabaseService, type QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { OneDbValueRepository } from '../../src/infrastructure/onedb-values/one-db-value.repository';
import { ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';

describe('ValueReadService', () => {
  it('reads a stored value back through valueList and the mapped dt table', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 12, valueId: '217' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: true }),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('501')).resolves.toEqual({
      valueListId: '501',
      dataTypeId: 12,
      dataType: 'dtBoolean',
      rawValue: true,
    });
  });

  it('normalizes dtDateTime values back to canonical UTC ISO strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 10, valueId: '210' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: '2026-04-15 13:45:00' }),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('510')).resolves.toEqual({
      valueListId: '510',
      dataTypeId: 10,
      dataType: 'dtDateTime',
      rawValue: '2026-04-15T13:45:00.000Z',
    });
  });

  // DatabaseService has node-postgres read timestamp and date as text (readTimestampsAsText).
  it.each([
    ['0001-01-01 00:00:00', '0001-01-01T00:00:00.000Z'],
    ['2026-03-29 02:30:00', '2026-03-29T02:30:00.000Z'],
    ['2026-04-15 13:45:00.123456', '2026-04-15T13:45:00.123Z'],
  ])('reads the timestamp text %s back as %s', async (stored, expected) => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 10, valueId: '210' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: stored }),
    } as unknown as OneDbValueRepository;

    await expect(new ValueReadService(valueRepository).readValue('510')).resolves.toMatchObject({
      rawValue: expected,
    });
  });

  // HD stores finite floats only; a value an earlier version stored as infinity reads back as XSD writes it (#182).
  it.each([
    [6, Number.POSITIVE_INFINITY, 'INF'],
    [6, Number.NEGATIVE_INFINITY, '-INF'],
    [7, Number.POSITIVE_INFINITY, 'INF'],
    [7, Number.NEGATIVE_INFINITY, '-INF'],
    [6, 1.5, 1.5],
    [7, -0.25, -0.25],
  ] as const)('reads dataTypeId %s storing %s back as %s', async (dataTypeId, stored, expected) => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId, valueId: '206' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: stored }),
    } as unknown as OneDbValueRepository;

    await expect(new ValueReadService(valueRepository).readValue('506')).resolves.toMatchObject({
      rawValue: expected,
    });
  });

  it('refuses a dtDateTime or dtDate value that is not text, rather than read it through local time', async () => {
    for (const [dataTypeId, value] of [
      [10, new Date(Date.UTC(2026, 2, 29, 2, 30))],
      [8, new Date(Date.UTC(2026, 2, 29))],
    ] as const) {
      const valueRepository = {
        findValueListById: vi.fn().mockResolvedValue({ dataTypeId, valueId: '210' }),
        findStoredValueById: vi.fn().mockResolvedValue({ value }),
      } as unknown as OneDbValueRepository;

      await expect(new ValueReadService(valueRepository).readValue('510')).rejects.toThrow(
        /round-trip as/,
      );
    }
  });

  it('normalizes dtDate values back to YYYY-MM-DD strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 8, valueId: '208' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: '2026-04-15' }),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('508')).resolves.toEqual({
      valueListId: '508',
      dataTypeId: 8,
      dataType: 'dtDate',
      rawValue: '2026-04-15',
    });
  });

  it('normalizes dtTime values back to clock strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 9, valueId: '209' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: '13:45:00.123' }),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('509')).resolves.toEqual({
      valueListId: '509',
      dataTypeId: 9,
      dataType: 'dtTime',
      rawValue: '13:45:00.123',
    });
  });

  it('normalizes dtBinary values back to uppercase hex strings', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 13, valueId: '213' }),
      findStoredValueById: vi.fn().mockResolvedValue({ value: Buffer.from('0a0b', 'hex') }),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('513')).resolves.toEqual({
      valueListId: '513',
      dataTypeId: 13,
      dataType: 'dtBinary',
      rawValue: '0A0B',
    });
  });

  it('reads the datatype of a typed literal from its lookup table', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 15, valueId: '216' }),
      findStoredValueById: vi.fn().mockResolvedValue({
        value: 'https://example.org/x',
        qualifier: 'http://www.w3.org/2001/XMLSchema#anyURI',
      }),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('515')).resolves.toEqual({
      valueListId: '515',
      dataTypeId: 15,
      dataType: 'dtTypedLiteral',
      rawValue: 'https://example.org/x',
      datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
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
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 99, valueId: '199' }),
      findStoredValueById: vi.fn(),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('999')).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('throws when valueList points to a missing dt-row', async () => {
    const valueRepository = {
      findValueListById: vi.fn().mockResolvedValue({ dataTypeId: 11, valueId: '311' }),
      findStoredValueById: vi.fn().mockResolvedValue(null),
    } as unknown as OneDbValueRepository;

    const service = new ValueReadService(valueRepository);

    await expect(service.readValue('999')).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('reads the typed value tables one at a time through a transaction, side by side on the pool', async () => {
    const storedValues: Record<number, unknown> = { 11: 'text', 12: true, 8: '2026-04-15' };
    let running = 0;
    let mostAtOnce = 0;
    const valueRepository = {
      findValueListsByIds: vi.fn().mockResolvedValue([
        { id: '1', dataTypeId: 11, valueId: '101' },
        { id: '2', dataTypeId: 12, valueId: '102' },
        { id: '3', dataTypeId: 8, valueId: '103' },
      ]),
      findStoredValuesByIds: vi.fn(async (mapping: { dataTypeId: number }, valueIds: string[]) => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running -= 1;
        return valueIds.map((id) => ({ id, value: storedValues[mapping.dataTypeId] }));
      }),
    } as unknown as OneDbValueRepository;
    const service = new ValueReadService(valueRepository);
    const read = async (executor?: QueryExecutor) => {
      mostAtOnce = 0;
      const values = await service.readValues(['1', '2', '3'], executor);
      expect(values.map((value) => value.rawValue)).toEqual(['text', true, '2026-04-15']);
      return mostAtOnce;
    };

    // A transaction's client; then the pool, by default and as the DatabaseService itself.
    await expect(read({ query: vi.fn() })).resolves.toBe(1);
    await expect(read()).resolves.toBe(3);
    await expect(read(Object.create(DatabaseService.prototype) as DatabaseService)).resolves.toBe(
      3,
    );
  });
});
