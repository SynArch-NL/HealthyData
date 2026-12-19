import type { INestApplication } from '@nestjs/common';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';

/**
 * Stores a triple below the API and returns its ID. Its subject or predicate can be a literal, as HD
 * stored them before ADR 0009 refused that, and as SQL outside the API still can. Nothing validates
 * it, and it takes no lock: the suites run one test at a time.
 */
export async function storeTripleBelowTheApi(
  app: INestApplication,
  subject: ValueStorageInput,
  predicate: ValueStorageInput,
  object: ValueStorageInput,
): Promise<string> {
  const values = app.get(ValueStorageService);
  return app.get(DatabaseService).transaction(async (executor) => {
    const ids = await values.storeValuesInTransaction(executor, [subject, predicate, object]);
    const { rows } = await executor.query<{ id: string }>(
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3) RETURNING "id"::text AS "id"',
      ids,
    );
    return rows[0]!.id;
  });
}
