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
    expect(executor.query).toHaveBeenCalledTimes(1);
    expect(executor.query).toHaveBeenCalledWith(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
       VALUES ($1, $2, $3)
       ON CONFLICT ("subjectId", "predicateId", "objectId") DO NOTHING
       RETURNING "id"`,
      ['11', '12', '13'],
    );
  });

  it('reads the id of a stored triple with a second statement, without updating it', async () => {
    const executor = {
      query: vi
        .fn()
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 77 }] }),
    } as unknown as QueryExecutor;
    const repository = new TripleRepository({} as DatabaseService);

    await expect(repository.insertTriple('11', '12', '13', executor)).resolves.toBe('77');
    const statements = vi.mocked(executor.query).mock.calls.map(([statement]) => statement);
    expect(statements).toHaveLength(2);
    expect(statements[1]).toContain('SELECT "id" FROM "Triples"');
    expect(statements.join('\n')).not.toContain('UPDATE');
    expect(vi.mocked(executor.query).mock.calls[1]?.[1]).toEqual(['11', '12', '13']);
  });

  it('inserts multiple triples in one statement and reads them back by their values in a second', async () => {
    const executor = {
      query: vi
        .fn()
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [
            { id: 901, subjectId: 11, predicateId: 12, objectId: 13 },
            { id: 902, subjectId: 21, predicateId: 22, objectId: 23 },
          ],
        }),
    } as unknown as QueryExecutor;
    const repository = new TripleRepository({} as DatabaseService);

    await expect(
      repository.insertTriples(
        [
          { subjectValueListId: '11', predicateValueListId: '12', objectValueListId: '13' },
          { subjectValueListId: '21', predicateValueListId: '22', objectValueListId: '23' },
        ],
        executor,
      ),
    ).resolves.toEqual([
      { id: '901', subjectValueListId: '11', predicateValueListId: '12', objectValueListId: '13' },
      { id: '902', subjectValueListId: '21', predicateValueListId: '22', objectValueListId: '23' },
    ]);
    const calls = vi.mocked(executor.query).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toContain(
      'ON CONFLICT ("subjectId", "predicateId", "objectId") DO NOTHING',
    );
    expect(calls[1]?.[0]).toContain('INNER JOIN "Triples" AS "stored"');
    for (const [statement, params] of calls) {
      expect(statement).toContain(
        'FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) WITH ORDINALITY',
      );
      expect(statement).not.toContain('UPDATE');
      expect(params).toEqual([
        ['11', '21'],
        ['12', '22'],
        ['13', '23'],
      ]);
    }
  });

  it('inserts more triples than PostgreSQL takes parameters, with one array parameter per column', async () => {
    const executor = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    } as unknown as QueryExecutor;
    const repository = new TripleRepository({} as DatabaseService);
    const triples = Array.from({ length: 30_000 }, (_, index) => ({
      subjectValueListId: String(index + 1),
      predicateValueListId: '2',
      objectValueListId: '3',
    }));

    await repository.insertTriples(triples, executor);

    const [, params] = vi.mocked(executor.query).mock.calls[0]!;
    expect(params).toHaveLength(3);
    expect((params as string[][]).map((column) => column.length)).toEqual([30_000, 30_000, 30_000]);
  });

  it('finds multiple triples by id for ordered batch readback', async () => {
    const databaseService = {
      query: vi.fn().mockResolvedValue({
        rows: [
          { id: 1001, subjectId: 11, predicateId: 12, objectId: 13 },
          { id: 1003, subjectId: 21, predicateId: 22, objectId: 23 },
        ],
      }),
    } as unknown as DatabaseService;
    const repository = new TripleRepository(databaseService);

    await expect(repository.findByIds(['1001', '1003'])).resolves.toEqual([
      {
        id: '1001',
        subjectValueListId: '11',
        predicateValueListId: '12',
        objectValueListId: '13',
      },
      {
        id: '1003',
        subjectValueListId: '21',
        predicateValueListId: '22',
        objectValueListId: '23',
      },
    ]);

    expect(databaseService.query).toHaveBeenCalledWith(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "id" = ANY($1::bigint[]) ORDER BY "id" ASC',
      [['1001', '1003']],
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

    await expect(
      repository.findBySubjectAndPredicate('11', '12', { limit: 3, cursor: '1000' }),
    ).resolves.toEqual([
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
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 AND "predicateId" = $2 AND "id" > $3 ORDER BY "id" ASC LIMIT $4',
      ['11', '12', '1000', 3],
    );
    // Without a cursor the page starts at the first triple.
    await repository.findBySubject('11', { limit: 3 });
    expect(databaseService.query).toHaveBeenLastCalledWith(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 AND "id" > $2 ORDER BY "id" ASC LIMIT $3',
      ['11', '0', 3],
    );
  });

  it('builds generic filter SQL for triple and valueList selectors', async () => {
    const databaseService = {
      query: vi.fn().mockResolvedValue({
        rows: [{ id: 2001, subjectId: 11, predicateId: 12, objectId: 13 }],
      }),
    } as unknown as DatabaseService;
    const repository = new TripleRepository(databaseService);

    await expect(
      repository.findByFilters({
        tripleId: '2001',
        subjectValueListIds: ['11', '21'],
        predicateValueListIds: ['12'],
        objectValueListIds: ['13'],
        limit: 10,
        offset: 5,
      }),
    ).resolves.toEqual([
      {
        id: '2001',
        subjectValueListId: '11',
        predicateValueListId: '12',
        objectValueListId: '13',
      },
    ]);

    expect(databaseService.query).toHaveBeenCalledWith(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "id" = $1 AND "subjectId" = ANY($2::bigint[]) AND "predicateId" = ANY($3::bigint[]) AND "objectId" = ANY($4::bigint[]) ORDER BY "id" ASC LIMIT $5 OFFSET $6',
      ['2001', ['11', '21'], ['12'], ['13'], 10, 5],
    );
  });

  it('builds cursor-based pagination SQL over ascending Triple.id values', async () => {
    const databaseService = {
      query: vi.fn().mockResolvedValue({
        rows: [{ id: 2002, subjectId: 11, predicateId: 12, objectId: 14 }],
      }),
    } as unknown as DatabaseService;
    const repository = new TripleRepository(databaseService);

    await expect(
      repository.findByFilters({
        subjectValueListIds: ['11'],
        cursor: '2001',
        limit: 3,
        offset: 0,
      }),
    ).resolves.toEqual([
      {
        id: '2002',
        subjectValueListId: '11',
        predicateValueListId: '12',
        objectValueListId: '14',
      },
    ]);

    expect(databaseService.query).toHaveBeenCalledWith(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = ANY($1::bigint[]) AND "id" > $2 ORDER BY "id" ASC LIMIT $3',
      [['11'], '2001', 3],
    );
  });

  it('finds subjects that satisfy every generic predicate and object pattern', async () => {
    const databaseService = {
      query: vi.fn().mockResolvedValue({ rows: [{ subjectId: 11 }, { subjectId: 21 }] }),
    } as unknown as DatabaseService;
    const repository = new TripleRepository(databaseService);

    await expect(
      repository.findSubjectIdsMatchingPatterns(
        [
          { predicateValueListIds: ['12'], objectValueListIds: ['13', '14'] },
          { predicateValueListIds: ['22'], objectValueListIds: ['23'] },
        ],
        50,
        '10',
      ),
    ).resolves.toEqual(['11', '21']);

    expect(databaseService.query).toHaveBeenCalledWith(
      `SELECT "base"."subjectId"
       FROM "Triples" AS "base"
       WHERE "base"."predicateId" = ANY($1::bigint[]) AND "base"."objectId" = ANY($2::bigint[]) AND EXISTS (SELECT 1 FROM "Triples" AS "pattern0" WHERE "pattern0"."subjectId" = "base"."subjectId" AND "pattern0"."predicateId" = ANY($3::bigint[]) AND "pattern0"."objectId" = ANY($4::bigint[])) AND "base"."subjectId" > $5
       GROUP BY "base"."subjectId"
       ORDER BY "base"."subjectId" ASC
       LIMIT $6`,
      [['12'], ['13', '14'], ['22'], ['23'], '10', 50],
    );
  });

  it('passes the objects of a pattern as one array parameter, however many there are', async () => {
    const databaseService = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    } as unknown as DatabaseService;
    const repository = new TripleRepository(databaseService);
    const objects = Array.from({ length: 10_000 }, (_, index) => String(100 + index));

    await repository.findSubjectIdsMatchingPatterns(
      [
        { predicateValueListIds: ['12'], objectValueListIds: objects },
        { predicateValueListIds: ['22'], objectValueListIds: ['23'] },
      ],
      50,
    );

    const [sql, params] = vi.mocked(databaseService.query).mock.calls[0] as unknown as [
      string,
      unknown[],
    ];
    expect(params).toHaveLength(5);
    expect(params[1]).toHaveLength(10_000);
    expect(sql.match(/\$\d+/g)).toHaveLength(5);
  });
});
