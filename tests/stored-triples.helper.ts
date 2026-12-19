import type { INestApplication } from '@nestjs/common';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';

/** A term of {@link storeTripleBelowTheApi}: a value to store, or the `valueList` row of one. */
export type TermBelowTheApi = ValueStorageInput | { valueListId: string };

/**
 * Stores a triple below the API and returns its ID. Its subject or predicate can be a literal, as HD
 * stored them before ADR 0009 refused that, and as SQL outside the API still can. Nothing validates
 * it, and it takes no lock: the suites run one test at a time.
 */
export async function storeTripleBelowTheApi(
  app: INestApplication,
  subject: TermBelowTheApi,
  predicate: TermBelowTheApi,
  object: TermBelowTheApi,
): Promise<string> {
  const values = app.get(ValueStorageService);
  return app.get(DatabaseService).transaction(async (executor) => {
    const ids: string[] = [];
    for (const term of [subject, predicate, object])
      ids.push(
        'valueListId' in term
          ? term.valueListId
          : (await values.storeValuesInTransaction(executor, [term]))[0]!,
      );
    const { rows } = await executor.query<{ id: string }>(
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3) RETURNING "id"::text AS "id"',
      ids,
    );
    return rows[0]!.id;
  });
}

/**
 * Stores an IRI as SQL outside the API can, past the storage mapping and its IRI grammar (ADR 0009),
 * and returns its `valueList` row.
 */
export async function storeIriBelowTheMapping(
  app: INestApplication,
  iri: string,
): Promise<{ valueListId: string }> {
  const { rows } = await app.get(DatabaseService).query<{ id: string }>(
    `WITH "value" AS (INSERT INTO "dtIri" ("value") VALUES ($1) RETURNING "id")
     INSERT INTO "valueList" ("dataTypeId", "valueId")
     SELECT (SELECT "id" FROM "dataTypes" WHERE "value" = 'dtIri'), "id" FROM "value"
     RETURNING "id"::text AS "id"`,
    [iri],
  );
  return { valueListId: rows[0]!.id };
}
