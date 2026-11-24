import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbId } from '../onedb-values/one-db-value.db.util';
import type {
  TripleRecord,
  TripleRepositoryFilterInput,
  TripleRepositorySubjectGraphPattern,
} from './triple.types';

interface TripleRow {
  id: string | number | bigint;
  subjectId: string | number | bigint;
  predicateId: string | number | bigint;
  objectId: string | number | bigint;
}

@Injectable()
export class TripleRepository {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
  ) {}

  async insertTriple(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
    objectValueListIdInput: string | number | bigint,
    executor: QueryExecutor = this.databaseService,
  ): Promise<string> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');
    const predicateValueListId = normalizeOneDbId(
      predicateValueListIdInput,
      'Triples.predicateId',
    );
    const objectValueListId = normalizeOneDbId(objectValueListIdInput, 'Triples.objectId');

    const result = await executor.query<{ id: string | number | bigint }>(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
       VALUES ($1, $2, $3)
       ON CONFLICT ("subjectId", "predicateId", "objectId") DO UPDATE
       SET "subjectId" = EXCLUDED."subjectId"
       RETURNING "id"`,
      [subjectValueListId, predicateValueListId, objectValueListId],
    );

    return normalizeOneDbId(result.rows[0]?.id, 'Triples.id');
  }

  async insertTriples(
    triples: readonly Pick<TripleRecord, 'subjectValueListId' | 'predicateValueListId' | 'objectValueListId'>[],
    executor: QueryExecutor = this.databaseService,
  ): Promise<TripleRecord[]> {
    if (triples.length === 0) return [];
    // One array parameter per column: PostgreSQL takes at most 65,535 parameters per statement,
    // so one parameter per value would limit a batch to 21,845 triples.
    const result = await executor.query<TripleRow>(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
       SELECT "input"."subjectId", "input"."predicateId", "input"."objectId"
       FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) WITH ORDINALITY
         AS "input"("subjectId", "predicateId", "objectId", "position")
       ORDER BY "input"."position"
       ON CONFLICT ("subjectId", "predicateId", "objectId") DO UPDATE SET "subjectId" = EXCLUDED."subjectId"
       RETURNING "id", "subjectId", "predicateId", "objectId"`,
      [
        triples.map((triple) => normalizeOneDbId(triple.subjectValueListId, 'Triples.subjectId')),
        triples.map((triple) => normalizeOneDbId(triple.predicateValueListId, 'Triples.predicateId')),
        triples.map((triple) => normalizeOneDbId(triple.objectValueListId, 'Triples.objectId')),
      ],
    );
    return result.rows.map((row) => mapRequiredTripleRow(row));
  }

  async findTripleById(idInput: string | number | bigint): Promise<TripleRecord | null> {
    const id = normalizeOneDbId(idInput, 'Triples.id');
    const result = await this.databaseService.query<TripleRow>(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "id" = $1',
      [id],
    );

    return mapTripleRow(result.rows[0]);
  }

  async findByIds(idsInput: readonly (string | number | bigint)[]): Promise<TripleRecord[]> {
    if (idsInput.length === 0) {
      return [];
    }

    const ids = idsInput.map((id) => normalizeOneDbId(id, 'Triples.id'));

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "id" = ANY($1::bigint[]) ORDER BY "id" ASC',
      [ids],
    );
  }

  async findBySubject(subjectValueListIdInput: string | number | bigint): Promise<TripleRecord[]> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 ORDER BY "id" ASC',
      [subjectValueListId],
    );
  }

  async findBySubjects(subjectValueListIdsInput: readonly (string | number | bigint)[]): Promise<TripleRecord[]> {
    if (subjectValueListIdsInput.length === 0) {
      return [];
    }

    const subjectValueListIds = subjectValueListIdsInput.map((id) => normalizeOneDbId(id, 'Triples.subjectId'));

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = ANY($1::bigint[]) ORDER BY "id" ASC',
      [subjectValueListIds],
    );
  }

  async hasBySubject(
    subjectValueListIdInput: string | number | bigint,
    executor: QueryExecutor = this.databaseService,
  ): Promise<boolean> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');
    const result = await executor.query<{ present: number }>(
      'SELECT 1 AS "present" FROM "Triples" WHERE "subjectId" = $1 LIMIT 1',
      [subjectValueListId],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async findByPredicate(
    predicateValueListIdInput: string | number | bigint,
  ): Promise<TripleRecord[]> {
    const predicateValueListId = normalizeOneDbId(
      predicateValueListIdInput,
      'Triples.predicateId',
    );

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "predicateId" = $1 ORDER BY "id" ASC',
      [predicateValueListId],
    );
  }

  async findByObject(objectValueListIdInput: string | number | bigint): Promise<TripleRecord[]> {
    const objectValueListId = normalizeOneDbId(objectValueListIdInput, 'Triples.objectId');

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "objectId" = $1 ORDER BY "id" ASC',
      [objectValueListId],
    );
  }

  async findBySubjectAndPredicate(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
  ): Promise<TripleRecord[]> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');
    const predicateValueListId = normalizeOneDbId(
      predicateValueListIdInput,
      'Triples.predicateId',
    );

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 AND "predicateId" = $2 ORDER BY "id" ASC',
      [subjectValueListId, predicateValueListId],
    );
  }

  async findByFilters(filters: TripleRepositoryFilterInput): Promise<TripleRecord[]> {
    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (filters.tripleId) {
      params.push(normalizeOneDbId(filters.tripleId, 'Triples.id'));
      whereClauses.push(`"id" = $${params.length}`);
    }

    appendIdListFilter(whereClauses, params, 'subjectId', filters.subjectValueListIds);
    appendIdListFilter(whereClauses, params, 'predicateId', filters.predicateValueListIds);
    appendIdListFilter(whereClauses, params, 'objectId', filters.objectValueListIds);
    appendCursorFilter(whereClauses, params, filters.cursor);

    params.push(filters.limit);
    const limitParamIndex = params.length;
    const offsetClause = filters.cursor ? '' : appendOffsetFilter(params, filters.offset);

    const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
    const sql =
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples"' +
      `${whereSql} ORDER BY "id" ASC LIMIT $${limitParamIndex}${offsetClause}`;

    return this.findMany(sql, params);
  }

  async findSubjectIdsMatchingPatterns(
    patterns: readonly TripleRepositorySubjectGraphPattern[],
    limit: number,
    cursor?: string,
  ): Promise<string[]> {
    if (patterns.length === 0) {
      return [];
    }

    // One row per pattern, predicate and object, in three array parameters: the statement has the
    // same shape for any number of patterns. A subject matches when its triples hit every pattern.
    const wanted = patterns.flatMap((pattern, index) =>
      pattern.predicateValueListIds.flatMap((predicate) =>
        pattern.objectValueListIds.map((object) => ({
          pattern: index,
          predicate: normalizeOneDbId(predicate, 'Triples.predicateId'),
          object: normalizeOneDbId(object, 'Triples.objectId'),
        }))));
    const params: unknown[] = [
      wanted.map((row) => row.pattern),
      wanted.map((row) => row.predicate),
      wanted.map((row) => row.object),
      patterns.length,
      limit,
      ...(cursor ? [normalizeOneDbId(cursor, 'Triples.subjectId')] : []),
    ];

    const result = await this.databaseService.query<{ subjectId: string | number | bigint }>(
      `SELECT "triple"."subjectId"
       FROM unnest($1::int[], $2::bigint[], $3::bigint[]) AS "wanted"("pattern", "predicateId", "objectId")
       INNER JOIN "Triples" AS "triple"
         ON "triple"."predicateId" = "wanted"."predicateId" AND "triple"."objectId" = "wanted"."objectId"${cursor ? '\n       WHERE "triple"."subjectId" > $6' : ''}
       GROUP BY "triple"."subjectId"
       HAVING count(DISTINCT "wanted"."pattern") = $4
       ORDER BY "triple"."subjectId" ASC
       LIMIT $5`,
      params,
    );

    return result.rows.map((row) => normalizeOneDbId(row.subjectId, 'Triples.subjectId'));
  }

  private async findMany(sql: string, params: readonly unknown[]): Promise<TripleRecord[]> {
    const result = await this.databaseService.query<TripleRow>(sql, params);

    return result.rows.map((row) => mapRequiredTripleRow(row));
  }
}

function appendIdListFilter(
  whereClauses: string[],
  params: unknown[],
  columnName: 'subjectId' | 'predicateId' | 'objectId',
  ids: string[] | undefined,
): void {
  if (!ids || ids.length === 0) {
    return;
  }

  params.push(ids.map((id) => normalizeOneDbId(id, `Triples.${columnName}`)));
  whereClauses.push(`"${columnName}" = ANY($${params.length}::bigint[])`);
}

function appendCursorFilter(whereClauses: string[], params: unknown[], cursor: string | undefined): void {
  if (!cursor) {
    return;
  }

  params.push(normalizeOneDbId(cursor, 'Triples.id'));
  whereClauses.push(`"id" > $${params.length}`);
}

function appendOffsetFilter(params: unknown[], offset: number): string {
  params.push(offset);

  return ` OFFSET $${params.length}`;
}

function mapTripleRow(row: TripleRow | undefined): TripleRecord | null {
  if (!row) {
    return null;
  }

  return mapRequiredTripleRow(row);
}

function mapRequiredTripleRow(row: TripleRow): TripleRecord {
  return {
    id: normalizeOneDbId(row.id, 'Triples.id'),
    subjectValueListId: normalizeOneDbId(row.subjectId, 'Triples.subjectId'),
    predicateValueListId: normalizeOneDbId(row.predicateId, 'Triples.predicateId'),
    objectValueListId: normalizeOneDbId(row.objectId, 'Triples.objectId'),
  };
}
