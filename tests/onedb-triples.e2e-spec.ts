import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { OneDbTriplesModule } from '../src/infrastructure/onedb-triples/onedb-triples.module';
import { TripleRepository } from '../src/infrastructure/onedb-triples/triple.repository';
import { TripleService } from '../src/infrastructure/onedb-triples/triple.service';
import { normalizeOneDbDataTypeId, normalizeOneDbId } from '../src/infrastructure/onedb-values/one-db-value.db.util';
import { getOneDbValueMappingByDataTypeId } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import { OneDbTypedValuesModule } from '../src/infrastructure/onedb-values/onedb-typed-values.module';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';

describe('OneDB triples integration', () => {
  const schemaSetupLockId = 20260414;
  let moduleRef: TestingModule;
  let databaseService: DatabaseService;
  let valueStorageService: ValueStorageService;
  let tripleRepository: TripleRepository;
  let tripleService: TripleService;
  const createdTripleIds: string[] = [];
  const createdValueListIds: string[] = [];

  beforeAll(async () => {
    process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
    process.env.DB_NAME = process.env.DB_NAME ?? 'onedb_schema_test_codex';
    process.env.DB_USER = process.env.DB_USER ?? 'postgres';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, OneDbTypedValuesModule, OneDbTriplesModule],
    }).compile();

    databaseService = moduleRef.get(DatabaseService);
    valueStorageService = moduleRef.get(ValueStorageService);
    tripleRepository = moduleRef.get(TripleRepository);
    tripleService = moduleRef.get(TripleService);

    const schemaSql = readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');

    await databaseService.query('SELECT pg_advisory_lock($1)', [schemaSetupLockId]);

    try {
      await databaseService.query(schemaSql);
    } finally {
      await databaseService.query('SELECT pg_advisory_unlock($1)', [schemaSetupLockId]);
    }
  });

  afterEach(async () => {
    while (createdTripleIds.length > 0) {
      const tripleId = createdTripleIds.pop();

      if (!tripleId) {
        continue;
      }

      await databaseService.query('DELETE FROM "Triples" WHERE "id" = $1', [tripleId]);
    }

    while (createdValueListIds.length > 0) {
      const valueListId = createdValueListIds.pop();

      if (!valueListId) {
        continue;
      }

      const valueListRow = await databaseService.query<{
        dataTypeId: string | number | bigint;
        valueId: string | number | bigint;
      }>('SELECT "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1', [valueListId]);
      const row = valueListRow.rows[0];

      if (!row) {
        continue;
      }

      const dataTypeId = normalizeOneDbDataTypeId(row.dataTypeId, 'valueList.dataTypeId');
      const valueId = normalizeOneDbId(row.valueId, 'valueList.valueId');
      const mapping = getOneDbValueMappingByDataTypeId(dataTypeId);

      await databaseService.transaction(async (executor) => {
        await executor.query('DELETE FROM "valueList" WHERE "id" = $1', [valueListId]);

        if (mapping) {
          await executor.query(`DELETE FROM "${mapping.tableName}" WHERE "id" = $1`, [valueId]);
        }
      });
    }
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('writes and reads triples through Triples with valueList references', async () => {
    const subjectValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/spec/Observation/1',
    });
    const predicateValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/spec/status',
    });
    const objectValueListId = await valueStorageService.storeValue({
      type: 'string',
      value: 'final',
    });

    createdValueListIds.push(subjectValueListId, predicateValueListId, objectValueListId);

    const tripleId = await tripleRepository.insertTriple(
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    );

    createdTripleIds.push(tripleId);

    await expect(tripleRepository.findTripleById(tripleId)).resolves.toEqual({
      id: tripleId,
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    });
    await expect(tripleRepository.findBySubject(subjectValueListId)).resolves.toEqual([
      {
        id: tripleId,
        subjectValueListId,
        predicateValueListId,
        objectValueListId,
      },
    ]);
    await expect(tripleRepository.findByPredicate(predicateValueListId)).resolves.toEqual([
      {
        id: tripleId,
        subjectValueListId,
        predicateValueListId,
        objectValueListId,
      },
    ]);
    await expect(tripleRepository.findByObject(objectValueListId)).resolves.toEqual([
      {
        id: tripleId,
        subjectValueListId,
        predicateValueListId,
        objectValueListId,
      },
    ]);
  });

  it('creates expanded triples from raw values without exposing dt-table details to callers', async () => {
    const createdTriple = await tripleService.createTripleFromRawValues(
      'https://example.org/fhir/Patient/42',
      'https://example.org/openEHR/value',
      true,
      {
        subject: 'uri',
        predicate: 'uri',
        object: 'boolean',
      },
    );

    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    const tripleRow = await databaseService.query<{
      subjectId: string | number | bigint;
      predicateId: string | number | bigint;
      objectId: string | number | bigint;
    }>('SELECT "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "id" = $1', [
      createdTriple.tripleId,
    ]);

    expect(normalizeOneDbId(tripleRow.rows[0]?.subjectId, 'Triples.subjectId')).toBe(
      createdTriple.subjectValueListId,
    );
    expect(normalizeOneDbId(tripleRow.rows[0]?.predicateId, 'Triples.predicateId')).toBe(
      createdTriple.predicateValueListId,
    );
    expect(normalizeOneDbId(tripleRow.rows[0]?.objectId, 'Triples.objectId')).toBe(
      createdTriple.objectValueListId,
    );
    expect(createdTriple.subject).toEqual({
      valueListId: createdTriple.subjectValueListId,
      dataTypeId: 13,
      dataType: 'dtVarChar',
      rawValue: 'https://example.org/fhir/Patient/42',
    });
    expect(createdTriple.predicate).toEqual({
      valueListId: createdTriple.predicateValueListId,
      dataTypeId: 13,
      dataType: 'dtVarChar',
      rawValue: 'https://example.org/openEHR/value',
    });
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 17,
      dataType: 'dtBit',
      rawValue: true,
    });
  });

  it('expands shared-subject triples for both literal and resource objects', async () => {
    const subjectValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/99',
    });
    const predicateValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/openEHR/value',
    });
    const literalObjectValueListId = await valueStorageService.storeValue({
      type: 'boolean',
      value: false,
    });
    const resourceObjectValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Observation/900',
    });

    createdValueListIds.push(
      subjectValueListId,
      predicateValueListId,
      literalObjectValueListId,
      resourceObjectValueListId,
    );

    const tripleIdOne = await tripleRepository.insertTriple(
      subjectValueListId,
      predicateValueListId,
      literalObjectValueListId,
    );
    const tripleIdTwo = await tripleRepository.insertTriple(
      subjectValueListId,
      predicateValueListId,
      resourceObjectValueListId,
    );

    createdTripleIds.push(tripleIdOne, tripleIdTwo);

    const bySubject = await tripleService.getExpandedTriplesBySubject(subjectValueListId);
    const bySubjectAndPredicate = await tripleService.getExpandedTriplesBySubjectAndPredicate(
      subjectValueListId,
      predicateValueListId,
    );

    expect(bySubject).toHaveLength(2);
    expect(bySubjectAndPredicate).toEqual(bySubject);
    expect(bySubject.map((triple) => triple.object)).toEqual([
      {
        valueListId: literalObjectValueListId,
        dataTypeId: 17,
        dataType: 'dtBit',
        rawValue: false,
      },
      {
        valueListId: resourceObjectValueListId,
        dataTypeId: 13,
        dataType: 'dtVarChar',
        rawValue: 'https://example.org/fhir/Observation/900',
      },
    ]);
  });
});
