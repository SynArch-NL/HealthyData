import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import { TripleRepository } from '../../src/infrastructure/onedb-triples/triple.repository';

describe('TripleRepository', () => {
  it('inserts a triple into Triples with valueList references', async () => {
    const executor = {
      query: vi.fn().mockResolvedValue({ rows: [{ id: 901 }] }),
    } as unknown as QueryExecutor;
    const repository = new TripleRepository({} as DatabaseService);

    await expect(repository.insertTriple('11', '12', '13', executor)).resolves.toBe('901');
    expect(executor.query).toHaveBeenCalledWith(
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3) RETURNING "id"',
      ['11', '12', '13'],
    );
  });

  it('finds triples by subject and predicate through explicit SQL reads', async () => {
    const databaseService = {
      query: vi.fn().mockResolvedValue({
        rows: [
          { id: 1001, subjectId: 11, predicateId: 12, objectId: 13 },
          { id: 1002, subjectId: 11, predicateId: 12, objectId: 14 },
        ],
      }),
    } as unknown as DatabaseService;
    const repository = new TripleRepository(databaseService);

    await expect(repository.findBySubjectAndPredicate('11', '12')).resolves.toEqual([
      {
        id: '1001',
        subjectValueListId: '11',
        predicateValueListId: '12',
        objectValueListId: '13',
      },
      {
        id: '1002',
        subjectValueListId: '11',
        predicateValueListId: '12',
        objectValueListId: '14',
      },
    ]);

    expect(databaseService.query).toHaveBeenCalledWith(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 AND "predicateId" = $2 ORDER BY "id" ASC',
      ['11', '12'],
    );
  });
});
