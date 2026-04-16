import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { OneDbTriplesModule } from '../src/infrastructure/onedb-triples/onedb-triples.module';
import {
  getTripleComponentMetadataSubjectUri,
  RDF_DATATYPE_PREDICATE_URI,
  RDF_TERM_KIND_PREDICATE_URI,
} from '../src/infrastructure/onedb-triples/triple-rdf-metadata';
import { TripleRepository } from '../src/infrastructure/onedb-triples/triple.repository';
import { TripleService } from '../src/infrastructure/onedb-triples/triple.service';
import { normalizeOneDbId } from '../src/infrastructure/onedb-values/one-db-value.db.util';
import { OneDbTypedValuesModule } from '../src/infrastructure/onedb-values/onedb-typed-values.module';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabaseReadiness,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('OneDB triples integration', () => {
  let moduleRef: TestingModule | undefined;
  let databaseService: DatabaseService | undefined;
  let valueStorageService: ValueStorageService | undefined;
  let tripleRepository: TripleRepository | undefined;
  let tripleService: TripleService | undefined;
  const createdTripleIds: string[] = [];
  const createdValueListIds: string[] = [];
  let oneDbSuiteReady = false;

  beforeAll(async (context) => {
    configureOneDbTestEnv();
    const readiness = await ensureOneDbTestDatabaseReadiness();

    if (!readiness.available) {
      ((context as unknown) as { skip: (note?: string) => void }).skip(readiness.reason);
      return;
    }

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, OneDbTypedValuesModule, OneDbTriplesModule],
    }).compile();

    const resolvedDatabaseService = moduleRef.get(DatabaseService);
    databaseService = resolvedDatabaseService;
    valueStorageService = moduleRef.get(ValueStorageService);
    tripleRepository = moduleRef.get(TripleRepository);
    tripleService = moduleRef.get(TripleService);

    await ensureOneDbTestSchema(resolvedDatabaseService);
    await resetOneDbTestData(resolvedDatabaseService);
    oneDbSuiteReady = true;
  });

  afterEach(async () => {
    if (!oneDbSuiteReady || !databaseService) {
      return;
    }

    createdTripleIds.length = 0;
    createdValueListIds.length = 0;
    await resetOneDbTestData(databaseService);
  });

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('writes and reads triples through Triples with valueList references', async () => {
    const subjectValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/spec/Observation/1',
    });
    const predicateValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/spec/status',
    });
    const objectValueListId = await valueStorageService!.storeValue({
      type: 'string',
      value: 'final',
    });

    createdValueListIds.push(subjectValueListId, predicateValueListId, objectValueListId);

    const tripleId = await tripleRepository!.insertTriple(
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    );

    createdTripleIds.push(tripleId);

    await expect(tripleRepository!.findTripleById(tripleId)).resolves.toEqual({
      id: tripleId,
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    });
  });

  it('creates expanded triples from raw values without exposing dt-table details to callers', async () => {
    const createdTriple = await tripleService!.createTripleFromRawValues(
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

    const tripleRow = await databaseService!.query<{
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
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'https://example.org/fhir/Patient/42',
      rdfTermType: 'iri',
      rdfTerm: '<https://example.org/fhir/Patient/42>',
    });
    expect(createdTriple.predicate).toEqual({
      valueListId: createdTriple.predicateValueListId,
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'https://example.org/openEHR/value',
      rdfTermType: 'iri',
      rdfTerm: '<https://example.org/openEHR/value>',
    });
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 12,
      dataType: 'dtBoolean',
      rawValue: true,
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:boolean',
      rdfTerm: 'true',
    });
  });

  it('expands shared-subject triples for both literal and resource objects', async () => {
    const subjectValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/99',
    });
    const predicateValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/openEHR/value',
    });
    const literalObjectValueListId = await valueStorageService!.storeValue({
      type: 'boolean',
      value: false,
    });
    const resourceObjectValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Observation/900',
    });

    createdValueListIds.push(
      subjectValueListId,
      predicateValueListId,
      literalObjectValueListId,
      resourceObjectValueListId,
    );

    const tripleIdOne = await tripleRepository!.insertTriple(
      subjectValueListId,
      predicateValueListId,
      literalObjectValueListId,
    );
    const tripleIdTwo = await tripleRepository!.insertTriple(
      subjectValueListId,
      predicateValueListId,
      resourceObjectValueListId,
    );

    createdTripleIds.push(tripleIdOne, tripleIdTwo);

    const bySubject = await tripleService!.getExpandedTriplesBySubject(subjectValueListId);
    const bySubjectAndPredicate = await tripleService!.getExpandedTriplesBySubjectAndPredicate(
      subjectValueListId,
      predicateValueListId,
    );

    expect(bySubject).toHaveLength(2);
    expect(bySubjectAndPredicate).toEqual(bySubject);
    expect(bySubject.map((triple) => triple.object)).toEqual([
      {
        valueListId: literalObjectValueListId,
        dataTypeId: 12,
        dataType: 'dtBoolean',
        rawValue: false,
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:boolean',
        rdfTerm: 'false',
      },
      {
        valueListId: resourceObjectValueListId,
        dataTypeId: 11,
        dataType: 'dtString',
        rawValue: 'https://example.org/fhir/Observation/900',
        rdfTermType: 'iri',
        rdfTerm: '<https://example.org/fhir/Observation/900>',
      },
    ]);
  });

  it('reuses existing RDF-term records and avoids duplicate triples on repeated create', async () => {
    const firstTriple = await tripleService!.createTripleFromRawValues(
      'https://example.org/fhir/Patient/dedup',
      'https://example.org/openEHR/value',
      true,
      {
        subject: 'uri',
        predicate: 'uri',
        object: 'boolean',
      },
    );
    const secondTriple = await tripleService!.createTripleFromRawValues(
      'https://example.org/fhir/Patient/dedup',
      'https://example.org/openEHR/value',
      true,
      {
        subject: 'uri',
        predicate: 'uri',
        object: 'boolean',
      },
    );

    createdTripleIds.push(firstTriple.tripleId, secondTriple.tripleId);
    createdValueListIds.push(
      firstTriple.subjectValueListId,
      firstTriple.predicateValueListId,
      firstTriple.objectValueListId,
      secondTriple.subjectValueListId,
      secondTriple.predicateValueListId,
      secondTriple.objectValueListId,
    );

    expect(secondTriple).toEqual(firstTriple);

    const tripleCount = await databaseService!.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "Triples" WHERE "subjectId" = $1 AND "predicateId" = $2 AND "objectId" = $3',
      [
        firstTriple.subjectValueListId,
        firstTriple.predicateValueListId,
        firstTriple.objectValueListId,
      ],
    );

    expect(tripleCount.rows[0]?.count).toBe('1');

    const metadataSubjectUris = [
      getTripleComponentMetadataSubjectUri(firstTriple.tripleId, 'subject'),
      getTripleComponentMetadataSubjectUri(firstTriple.tripleId, 'predicate'),
      getTripleComponentMetadataSubjectUri(firstTriple.tripleId, 'object'),
    ];
    const metadataTripleCount = await databaseService!.query<{ count: string }>(
      `SELECT COUNT(*)::text AS "count"
       FROM "Triples" t
       INNER JOIN "valueList" sv ON sv."id" = t."subjectId"
       INNER JOIN "dtString" s ON s."id" = sv."valueId" AND sv."dataTypeId" = 11
       INNER JOIN "valueList" pv ON pv."id" = t."predicateId"
       INNER JOIN "dtString" p ON p."id" = pv."valueId" AND pv."dataTypeId" = 11
       WHERE s."value" = ANY($1::text[])
         AND p."value" IN ($2, $3)`,
      [metadataSubjectUris, RDF_TERM_KIND_PREDICATE_URI, RDF_DATATYPE_PREDICATE_URI],
    );

    expect(metadataTripleCount.rows[0]?.count).toBe('4');
  });
});
