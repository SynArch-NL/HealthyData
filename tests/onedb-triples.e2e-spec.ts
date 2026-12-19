import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { OneDbTriplesModule } from '../src/infrastructure/onedb-triples/onedb-triples.module';
import { TripleRepository } from '../src/infrastructure/onedb-triples/triple.repository';
import { TripleService } from '../src/infrastructure/onedb-triples/triple.service';
import type { TripleCreateInput } from '../src/infrastructure/onedb-triples/triple.types';
import { normalizeOneDbId } from '../src/infrastructure/onedb-values/one-db-value.db.util';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { OneDbTypedValuesModule } from '../src/infrastructure/onedb-values/onedb-typed-values.module';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('OneDB triples integration', () => {
  let moduleRef: TestingModule | undefined;
  let databaseService: DatabaseService | undefined;
  let valueStorageService: ValueStorageService | undefined;
  let tripleRepository: TripleRepository | undefined;
  let tripleService: TripleService | undefined;

  beforeAll(async () => {
    configureOneDbTestEnv();
    // Fails, like every suite that needs PostgreSQL, when it is unreachable.
    await ensureOneDbTestDatabase();

    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(), DatabaseModule, OneDbTypedValuesModule, OneDbTriplesModule],
    }).compile();

    const resolvedDatabaseService = moduleRef.get(DatabaseService);
    databaseService = resolvedDatabaseService;
    valueStorageService = moduleRef.get(ValueStorageService);
    tripleRepository = moduleRef.get(TripleRepository);
    tripleService = moduleRef.get(TripleService);

    await ensureOneDbTestSchema(resolvedDatabaseService);
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService!);
  });

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  /** Stores one value as a write does, in a transaction. */
  const storeValue = (input: ValueStorageInput) =>
    databaseService!.transaction((executor) =>
      valueStorageService!.storeValueInTransaction(executor, input),
    );
  /** A triple with a boolean object, as the API's mapper gives it to the service. */
  const booleanTriple = (
    subject: string,
    predicate: string,
    value: boolean,
  ): TripleCreateInput => ({
    subject: { type: 'uri', value: subject, rdfTermType: 'iri' },
    predicate: { type: 'uri', value: predicate, rdfTermType: 'iri' },
    object: { type: 'boolean', value, rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' },
  });

  it('writes and reads triples through Triples with valueList references', async () => {
    const subjectValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/spec/Observation/1',
    });
    const predicateValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/spec/status',
    });
    const objectValueListId = await storeValue({
      type: 'string',
      value: 'final',
    });

    const tripleId = await tripleRepository!.insertTriple(
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    );

    await expect(tripleRepository!.findTripleById(tripleId)).resolves.toEqual({
      id: tripleId,
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    });
  });

  it('creates expanded triples without exposing dt-table details to callers', async () => {
    const createdTriple = await tripleService!.createTriple(
      booleanTriple(
        'https://example.org/fhir/Patient/42',
        'https://example.org/openEHR/value',
        true,
      ),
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
      dataTypeId: 14,
      dataType: 'dtIri',
      rawValue: 'https://example.org/fhir/Patient/42',
      rdfTermType: 'iri',
      rdfTerm: '<https://example.org/fhir/Patient/42>',
    });
    expect(createdTriple.predicate).toEqual({
      valueListId: createdTriple.predicateValueListId,
      dataTypeId: 14,
      dataType: 'dtIri',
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
    const subjectValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/99',
    });
    const predicateValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/openEHR/value',
    });
    const literalObjectValueListId = await storeValue({
      type: 'boolean',
      value: false,
    });
    const resourceObjectValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Observation/900',
    });

    await tripleRepository!.insertTriple(
      subjectValueListId,
      predicateValueListId,
      literalObjectValueListId,
    );
    await tripleRepository!.insertTriple(
      subjectValueListId,
      predicateValueListId,
      resourceObjectValueListId,
    );

    const page = { includeMetadata: true, limit: 10 };
    const { items: bySubject } = await tripleService!.getExpandedTriplesBySubject(
      subjectValueListId,
      page,
    );
    const { items: bySubjectAndPredicate } =
      await tripleService!.getExpandedTriplesBySubjectAndPredicate(
        subjectValueListId,
        predicateValueListId,
        page,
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
        dataTypeId: 14,
        dataType: 'dtIri',
        rawValue: 'https://example.org/fhir/Observation/900',
        rdfTermType: 'iri',
        rdfTerm: '<https://example.org/fhir/Observation/900>',
      },
    ]);
  });

  it('reuses existing RDF-term records and avoids duplicate triples on repeated create without writing metadata triples', async () => {
    const firstTriple = await tripleService!.createTriple(
      booleanTriple(
        'https://example.org/fhir/Patient/dedup',
        'https://example.org/openEHR/value',
        true,
      ),
    );
    const secondTriple = await tripleService!.createTriple(
      booleanTriple(
        'https://example.org/fhir/Patient/dedup',
        'https://example.org/openEHR/value',
        true,
      ),
    );

    expect(secondTriple).toEqual(firstTriple);

    // The only triple of the store, whatever kind an annotation triple would have.
    const tripleCount = await databaseService!.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "Triples"',
    );
    expect(tripleCount.rows[0]?.count).toBe('1');
  });

  it('looks up more IDs than one SQL statement takes parameters', async () => {
    // PostgreSQL takes at most 65,535 parameters per statement; the IDs go in one array.
    const ids = Array.from({ length: 70_000 }, (_, index) => String(index + 1_000_000_000));

    await expect(tripleRepository!.findByIds(ids)).resolves.toEqual([]);
    await expect(tripleRepository!.findBySubjects(ids)).resolves.toEqual([]);
  });
});
