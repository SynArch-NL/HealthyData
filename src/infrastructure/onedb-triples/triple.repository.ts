import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbId } from '../onedb-values/one-db-value.db.util';
import type { TripleRecord } from './triple.types';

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
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3) RETURNING "id"',
      [subjectValueListId, predicateValueListId, objectValueListId],
    );

    return normalizeOneDbId(result.rows[0]?.id, 'Triples.id');
  }

  async findTripleById(idInput: string | number | bigint): Promise<TripleRecord | null> {
    const id = normalizeOneDbId(idInput, 'Triples.id');
    const result = await this.databaseService.query<TripleRow>(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "id" = $1',
      [id],
    );

    return mapTripleRow(result.rows[0]);
  }

  async findBySubject(subjectValueListIdInput: string | number | bigint): Promise<TripleRecord[]> {
    const subjectValueListId = normalizeOneDbId(subjectValueListIdInput, 'Triples.subjectId');

    return this.findMany(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 ORDER BY "id" ASC',
      [subjectValueListId],
    );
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

  private async findMany(sql: string, params: readonly unknown[]): Promise<TripleRecord[]> {
    const result = await this.databaseService.query<TripleRow>(sql, params);

    return result.rows.map((row) => mapRequiredTripleRow(row));
  }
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
