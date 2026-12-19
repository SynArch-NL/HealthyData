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
    const predicateValueListId = normalizeOneDbId(predicateValueListIdInput, 'Triples.predicateId');
    const objectValueListId = normalizeOneDbId(objectValueListIdInput, 'Triples.objectId');

    const values = [subjectValueListId, predicateValueListId, objectValueListId];
    // DO NOTHING, not an upsert that sets a column to itself: onedb_api may not update a stored
    // triple (#152). A stored triple is read by a second statement, which in a write transaction
    // (READ COMMITTED) sees what other transactions committed before it.
    const inserted = await executor.query<{ id: string | number | bigint }>(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
       VALUES ($1, $2, $3)
       ON CONFLICT ("subjectId", "predicateId", "objectId") DO NOTHING
       RETURNING "id"`,
      values,
    );
    const id =
      inserted.rows[0]?.id ??
      (
        await executor.query<{ id: string | number | bigint }>(
          `SELECT "id" FROM "Triples"
           WHERE "subjectId" = $1 AND "predicateId" = $2 AND "objectId" = $3`,
          values,
        )
      ).rows[0]?.id;

    return normalizeOneDbId(id, 'Triples.id');
  }

  async insertTriples(
    triples: readonly Pick<
      TripleRecord,
      'subjectValueListId' | 'predicateValueListId' | 'objectValueListId'
    >[],
    executor: QueryExecutor = this.databaseService,
  ): Promise<TripleRecord[]> {
    if (triples.length === 0) return [];
    // One array parameter per column: PostgreSQL takes at most 65,535 parameters per statement,
    // so one parameter per value would limit a batch to 21,845 triples.
    const columns = [
      triples.map((triple) => normalizeOneDbId(triple.subjectValueListId, 'Triples.subjectId')),
      triples.map((triple) => normalizeOneDbId(triple.predicateValueListId, 'Triples.predicateId')),
      triples.map((triple) => normalizeOneDbId(triple.objectValueListId, 'Triples.objectId')),
    ];
    // DO NOTHING, as in insertTriple; the second statement reads the new and the stored triples.
    await executor.query(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
       SELECT "input"."subjectId", "input"."predicateId", "input"."objectId"
       FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) WITH ORDINALITY
         AS "input"("subjectId", "predicateId", "objectId", "position")
       ORDER BY "input"."position"
       ON CONFLICT ("subjectId", "predicateId", "objectId") DO NOTHING`,
      columns,
    );
    const result = await executor.query<TripleRow>(
      `SELECT "stored"."id", "stored"."subjectId", "stored"."predicateId", "stored"."objectId"
       FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) WITH ORDINALITY
         AS "input"("subjectId", "predicateId", "objectId", "position")
       INNER JOIN "Triples" AS "stored"
         ON "stored"."subjectId" = "input"."subjectId"
         AND "stored"."predicateId" = "input"."predicateId"
         AND "stored"."objectId" = "input"."objectId"
       ORDER BY "input"."position"`,
      columns,
    );
    return result.rows.map((row) => mapRequiredTripleRow(row));
  }

  /**
   * Deletes the triples with these ids, in the caller's transaction. Their values stay: the
   * database owner erases a value without triples (docs/operations/erasing-values.md).
   */
  async deleteTriples(
    idsInput: readonly (string | number | bigint)[],
    executor: QueryExecutor,
  ): Promise<void> {
    if (idsInput.length === 0) return;
    const ids = idsInput.map((id) => normalizeOneDbId(id, 'Triples.id'));
    await executor.query('DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])', [ids]);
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

  /** The triples of one subject, ascending by `Triple.id`: `page.limit` after `page.cursor`. */
  async findBySubject(
    subjectValueListIdInput: string | number | bigint,
    page: TripleIdPage,
  ): Promise<TripleRecord[]> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 AND "id" > $2 ORDER BY "id" ASC LIMIT $3',
      [subjectValueListId, pageCursor(page), page.limit],
    );
  }

  async findBySubjects(
    subjectValueListIdsInput: readonly (string | number | bigint)[],
  ): Promise<TripleRecord[]> {
    if (subjectValueListIdsInput.length === 0) {
      return [];
    }

    const subjectValueListIds = subjectValueListIdsInput.map((id) =>
      normalizeOneDbId(id, 'Triples.subjectId'),
    );

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = ANY($1::bigint[]) ORDER BY "id" ASC',
      [subjectValueListIds],
    );
  }

  /** The triples of one subject and predicate, paged as `findBySubject`. */
  async findBySubjectAndPredicate(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
    page: TripleIdPage,
  ): Promise<TripleRecord[]> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');
    const predicateValueListId = normalizeOneDbId(predicateValueListIdInput, 'Triples.predicateId');

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 AND "predicateId" = $2 AND "id" > $3 ORDER BY "id" ASC LIMIT $4',
      [subjectValueListId, predicateValueListId, pageCursor(page), page.limit],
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

    // One EXISTS per pattern: the plan walks the subjects in order and stops at the limit, which a
    // single join over all patterns cannot (it groups every matching triple first, minutes on a
    // frequent predicate). Its planning time grows faster than the number of patterns, which is why
    // the search takes at most TRIPLE_SEARCH_MAX_PATTERNS. The objects of a pattern are one array
    // parameter, so they do not add to the statement.
    const params: unknown[] = [];
    const basePattern = patterns[0]!;
    const baseClause = appendSubjectGraphPatternClause('base', basePattern, params);
    const existsClauses = patterns
      .slice(1)
      .map(
        (pattern, index) =>
          `EXISTS (SELECT 1 FROM "Triples" AS "pattern${index}" WHERE "pattern${index}"."subjectId" = "base"."subjectId" AND ${appendSubjectGraphPatternClause(`pattern${index}`, pattern, params)})`,
      );
    const cursorClause = cursor
      ? (() => {
          params.push(normalizeOneDbId(cursor, 'Triples.subjectId'));
          return ` AND "base"."subjectId" > $${params.length}`;
        })()
      : '';
    params.push(limit);

    const result = await this.databaseService.query<{ subjectId: string | number | bigint }>(
      `SELECT "base"."subjectId"
       FROM "Triples" AS "base"
       WHERE ${baseClause}${existsClauses.length > 0 ? ` AND ${existsClauses.join(' AND ')}` : ''}${cursorClause}
       GROUP BY "base"."subjectId"
       ORDER BY "base"."subjectId" ASC
       LIMIT $${params.length}`,
      params,
    );

    return result.rows.map((row) => normalizeOneDbId(row.subjectId, 'Triples.subjectId'));
  }

  private async findMany(sql: string, params: readonly unknown[]): Promise<TripleRecord[]> {
    const result = await this.databaseService.query<TripleRow>(sql, params);

    return result.rows.map((row) => mapRequiredTripleRow(row));
  }
}

function appendSubjectGraphPatternClause(
  alias: string,
  pattern: TripleRepositorySubjectGraphPattern,
  params: unknown[],
): string {
  params.push(
    pattern.predicateValueListIds.map((id) => normalizeOneDbId(id, 'Triples.predicateId')),
  );
  const predicates = `$${params.length}`;
  params.push(pattern.objectValueListIds.map((id) => normalizeOneDbId(id, 'Triples.objectId')));
  const objects = `$${params.length}`;

  return `"${alias}"."predicateId" = ANY(${predicates}::bigint[]) AND "${alias}"."objectId" = ANY(${objects}::bigint[])`;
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

function appendCursorFilter(
  whereClauses: string[],
  params: unknown[],
  cursor: string | undefined,
): void {
  if (!cursor) {
    return;
  }

  params.push(normalizeOneDbId(cursor, 'Triples.id'));
  whereClauses.push(`"id" > $${params.length}`);
}

/** A page of triples in ascending `Triple.id`: `limit` of them after `cursor`. */
export interface TripleIdPage {
  limit: number;
  cursor?: string;
}

/** The cursor of a page; triple IDs start at 1, so `0` reads from the first. */
function pageCursor(page: TripleIdPage): string {
  return page.cursor ? normalizeOneDbId(page.cursor, 'Triples.id') : '0';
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
