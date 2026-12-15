import { BadRequestException, HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { TripleRepository } from '../../src/infrastructure/onedb-triples/triple.repository';
import { TripleService } from '../../src/infrastructure/onedb-triples/triple.service';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import type { ResolvedValueWrite } from '../../src/infrastructure/onedb-values/one-db-value.mapping';
import { plannedReadValue, type ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';
import type { ValueStorageService } from '../../src/infrastructure/onedb-values/value-storage.service';
import type { SubjectShapeValidationService } from '../../src/validation/shacl/subject-shape-validation.service';
import { stateHash, type CoreTriple } from '../../src/validation/shacl/core-dataset';
import type { CoreDatasetRepository } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/validation/env.schema';
import { ValidationFailedException } from '../../src/validation/shacl/validation.exception';

function createSubjectShapeValidationService(): SubjectShapeValidationService {
  return {
    assertRelevantShapesForSubject: vi.fn().mockResolvedValue(undefined),
    assertRelevantShapesForGraph: vi.fn().mockResolvedValue(undefined),
    assertRelevantShapesForGraphs: vi.fn().mockResolvedValue(undefined),
    getSubjectValidationGraph: vi.fn(),
  } as unknown as SubjectShapeValidationService;
}

describe('TripleService', () => {
  it('creates a triple from raw values and returns expanded OneDB values', async () => {
    const executor = { query: vi.fn() } as unknown as QueryExecutor;
    const databaseService = {
      exclusiveTransaction: vi.fn(async (_lock: string, callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const tripleRepository = {
      insertTriple: vi.fn().mockResolvedValue('401'),
      findTripleById: vi.fn().mockResolvedValue({
        id: '401',
        subjectValueListId: '101',
        predicateValueListId: '102',
        objectValueListId: '103',
      }),
    } as unknown as TripleRepository;
    const valueStorageService = {
      storeValueInTransaction: vi
        .fn()
        .mockResolvedValueOnce('101')
        .mockResolvedValueOnce('102')
        .mockResolvedValueOnce('103'),
    } as unknown as ValueStorageService;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([{
          valueListId: '101',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Patient/1',
        }, {
          valueListId: '102',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasName',
        }, {
          valueListId: '103',
          dataTypeId: 12,
          dataType: 'dtBoolean',
          rawValue: true,
        }]),
    } as unknown as ValueReadService;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;

    const subjectShapeValidationService = createSubjectShapeValidationService();
    const service = new TripleService(
      databaseService,
      tripleRepository,
      valueStorageService,
      valueLookupService,
      valueReadService,
      subjectShapeValidationService,
    );

    await expect(
      service.createTripleFromRawValues(
        'https://example.org/Patient/1',
        'https://example.org/hasName',
        true,
        {
          subject: 'uri',
          predicate: 'uri',
          object: 'boolean',
        },
      ),
    ).resolves.toEqual({
      tripleId: '401',
      subjectValueListId: '101',
      predicateValueListId: '102',
      objectValueListId: '103',
      subject: {
        valueListId: '101',
        dataTypeId: 14,
        dataType: 'dtIri',
        rawValue: 'https://example.org/Patient/1',
        rdfTermType: 'iri',
        rdfTerm: '<https://example.org/Patient/1>',
      },
      predicate: {
        valueListId: '102',
        dataTypeId: 14,
        dataType: 'dtIri',
        rawValue: 'https://example.org/hasName',
        rdfTermType: 'iri',
        rdfTerm: '<https://example.org/hasName>',
      },
      object: {
        valueListId: '103',
        dataTypeId: 12,
        dataType: 'dtBoolean',
        rawValue: true,
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:boolean',
        rdfTerm: 'true',
      },
    });
  });

  it('expands triples by subject and predicate with readable valueList payloads', async () => {
    const tripleRepository = {
      findBySubjectAndPredicate: vi.fn().mockResolvedValue([
        {
          id: '501',
          subjectValueListId: '201',
          predicateValueListId: '202',
          objectValueListId: '203',
        },
      ]),
    } as unknown as TripleRepository;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([{
          valueListId: '201',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/1',
        }, {
          valueListId: '202',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasValue',
        }, {
          valueListId: '203',
          dataTypeId: 5,
          dataType: 'dtInteger',
          rawValue: '42',
        }]),
    } as unknown as ValueReadService;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(service.getExpandedTriplesBySubjectAndPredicate('201', '202')).resolves.toEqual([
      {
        tripleId: '501',
        subjectValueListId: '201',
        predicateValueListId: '202',
        objectValueListId: '203',
        subject: {
          valueListId: '201',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/1',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/Observation/1>',
        },
        predicate: {
          valueListId: '202',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasValue',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/hasValue>',
        },
        object: {
          valueListId: '203',
          dataTypeId: 5,
          dataType: 'dtInteger',
          rawValue: '42',
          rdfTermType: 'literal',
          rdfDatatype: 'xsd:integer',
          rdfTerm: '42',
        },
      },
    ]);
  });

  it('infers shared RDF semantics for dtDateTime values when metadata triples are absent', async () => {
    const tripleRepository = {
      findBySubjectAndPredicate: vi.fn().mockResolvedValue([
        {
          id: '601',
          subjectValueListId: '211',
          predicateValueListId: '212',
          objectValueListId: '213',
        },
      ]),
    } as unknown as TripleRepository;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([{
          valueListId: '211',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/recordedAt',
        }, {
          valueListId: '212',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasRecordedAt',
        }, {
          valueListId: '213',
          dataTypeId: 10,
          dataType: 'dtDateTime',
          rawValue: '2026-04-15T13:45:00.000Z',
        }]),
    } as unknown as ValueReadService;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(service.getExpandedTriplesBySubjectAndPredicate('211', '212')).resolves.toEqual([
      {
        tripleId: '601',
        subjectValueListId: '211',
        predicateValueListId: '212',
        objectValueListId: '213',
        subject: {
          valueListId: '211',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/recordedAt',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/Observation/recordedAt>',
        },
        predicate: {
          valueListId: '212',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasRecordedAt',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/hasRecordedAt>',
        },
        object: {
          valueListId: '213',
          dataTypeId: 10,
          dataType: 'dtDateTime',
          rawValue: '2026-04-15T13:45:00.000Z',
          rdfTermType: 'literal',
          rdfDatatype: 'xsd:dateTime',
          rdfTerm: '"2026-04-15T13:45:00.000Z"^^xsd:dateTime',
        },
      },
    ]);
  });

  it('rejects mismatched raw values before they reach OneDB storage', async () => {
    const executor = { query: vi.fn() } as unknown as QueryExecutor;
    const service = new TripleService(
      {
        exclusiveTransaction: vi.fn(async (_lock: string, callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
          callback(executor),
        ),
      } as unknown as DatabaseService,
      {} as TripleRepository,
      {
        storeValueInTransaction: vi.fn().mockResolvedValue('value-list-id'),
      } as unknown as ValueStorageService,
      {
        findMatchingValueListIds: vi.fn().mockResolvedValue([]),
      } as unknown as ValueLookupService,
      {} as ValueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(
      service.createTripleFromRawValues('subject', 'predicate', 'not-a-boolean', {
        subject: 'string',
        predicate: 'string',
        object: 'boolean',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('queries triples with semantic value filters without introducing dedicated endpoint families', async () => {
    const tripleRepository = {
      findByFilters: vi.fn().mockResolvedValue([
        {
          id: '701',
          subjectValueListId: '301',
          predicateValueListId: '302',
          objectValueListId: '303',
        },
      ]),
    } as unknown as TripleRepository;
    const valueLookupService = {
      findMatchingValueListIds: vi
        .fn()
        .mockResolvedValue([])
        .mockResolvedValueOnce(['301'])
        .mockResolvedValueOnce(['302'])
        .mockResolvedValueOnce(['303']),
    } as unknown as ValueLookupService;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([{
          valueListId: '301',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Patient/7',
        }, {
          valueListId: '302',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasFlag',
        }, {
          valueListId: '303',
          dataTypeId: 12,
          dataType: 'dtBoolean',
          rawValue: false,
        }]),
    } as unknown as ValueReadService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(
      service.findExpandedTriples({
        subject: { type: 'uri', value: 'https://example.org/Patient/7', rdfTermType: 'iri' },
        predicate: { type: 'uri', value: 'https://example.org/hasFlag', rdfTermType: 'iri' },
        object: { type: 'boolean', value: false, rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' },
        includeMetadata: true,
        limit: 20,
        offset: 0,
      }),
    ).resolves.toEqual({
      items: [
        {
          tripleId: '701',
          subjectValueListId: '301',
          predicateValueListId: '302',
          objectValueListId: '303',
          subject: {
            valueListId: '301',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/Patient/7',
            rdfTermType: 'iri',
            rdfTerm: '<https://example.org/Patient/7>',
          },
          predicate: {
            valueListId: '302',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/hasFlag',
            rdfTermType: 'iri',
            rdfTerm: '<https://example.org/hasFlag>',
          },
          object: {
            valueListId: '303',
            dataTypeId: 12,
            dataType: 'dtBoolean',
            rawValue: false,
            rdfTermType: 'literal',
            rdfDatatype: 'xsd:boolean',
            rdfTerm: 'false',
          },
        },
      ],
    });

    expect(tripleRepository.findByFilters).toHaveBeenCalledWith({
      subjectValueListIds: ['301'],
      predicateValueListIds: ['302'],
      objectValueListIds: ['303'],
      limit: 21,
      offset: 0,
    });
  });

  it('can return lighter query results without resolving RDF metadata', async () => {
    const tripleRepository = {
      findByFilters: vi.fn().mockResolvedValue([
        {
          id: '801',
          subjectValueListId: '401',
          predicateValueListId: '402',
          objectValueListId: '403',
        },
      ]),
    } as unknown as TripleRepository;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn(),
    } as unknown as ValueLookupService;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([
        {
          valueListId: '401',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Patient/8',
        },
        {
          valueListId: '402',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasStatus',
        },
        {
          valueListId: '403',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'final',
        },
      ]),
      readValue: vi.fn(),
    } as unknown as ValueReadService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(
      service.findExpandedTriples({
        includeMetadata: false,
        limit: 10,
        offset: 0,
      }),
    ).resolves.toEqual({
      items: [
        {
          tripleId: '801',
          subjectValueListId: '401',
          predicateValueListId: '402',
          objectValueListId: '403',
          subject: {
            valueListId: '401',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/Patient/8',
          },
          predicate: {
            valueListId: '402',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/hasStatus',
          },
          object: {
            valueListId: '403',
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'final',
          },
        },
      ],
    });

    expect(valueLookupService.findMatchingValueListIds).not.toHaveBeenCalled();
    // Without metadata, the values of a page are read in one batch.
    expect(valueReadService.readValues).toHaveBeenCalledTimes(1);
    expect(valueReadService.readValues).toHaveBeenCalledWith(['401', '402', '403']);
    expect(valueReadService.readValue).not.toHaveBeenCalled();
  });

  it('returns nextCursor and trims the lookahead row for cursor-based pagination', async () => {
    const tripleRepository = {
      findByFilters: vi.fn().mockResolvedValue([
        {
          id: '901',
          subjectValueListId: '501',
          predicateValueListId: '502',
          objectValueListId: '503',
        },
        {
          id: '902',
          subjectValueListId: '504',
          predicateValueListId: '505',
          objectValueListId: '506',
        },
        {
          id: '903',
          subjectValueListId: '507',
          predicateValueListId: '508',
          objectValueListId: '509',
        },
      ]),
    } as unknown as TripleRepository;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn(),
    } as unknown as ValueLookupService;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([
        {
          valueListId: '501',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/cursor-1',
        },
        {
          valueListId: '502',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasStatus',
        },
        {
          valueListId: '503',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'draft',
        },
        {
          valueListId: '504',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/cursor-1',
        },
        {
          valueListId: '505',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasStatus',
        },
        {
          valueListId: '506',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'review',
        },
      ]),
    } as unknown as ValueReadService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(
      service.findExpandedTriples({
        includeMetadata: false,
        cursor: '900',
        limit: 2,
        offset: 0,
      }),
    ).resolves.toEqual({
      items: [
        {
          tripleId: '901',
          subjectValueListId: '501',
          predicateValueListId: '502',
          objectValueListId: '503',
          subject: {
            valueListId: '501',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/Observation/cursor-1',
          },
          predicate: {
            valueListId: '502',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/hasStatus',
          },
          object: {
            valueListId: '503',
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'draft',
          },
        },
        {
          tripleId: '902',
          subjectValueListId: '504',
          predicateValueListId: '505',
          objectValueListId: '506',
          subject: {
            valueListId: '504',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/Observation/cursor-1',
          },
          predicate: {
            valueListId: '505',
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/hasStatus',
          },
          object: {
            valueListId: '506',
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'review',
          },
        },
      ],
      nextCursor: '902',
    });

    expect(tripleRepository.findByFilters).toHaveBeenCalledWith({
      cursor: '900',
      limit: 3,
      offset: 0,
    });
    // The lookahead row is trimmed before its values are read.
    expect(valueReadService.readValues).toHaveBeenCalledTimes(1);
    expect(valueReadService.readValues).toHaveBeenCalledWith(['501', '502', '503', '504', '505', '506']);
  });

  it('expands a large page with one read of all its values', async () => {
    const tripleCount = 250;
    const tripleRepository = {
      findByFilters: vi.fn().mockResolvedValue(
        Array.from({ length: tripleCount }, (_, index) => ({
          id: String(1000 + index),
          subjectValueListId: String(10000 + index),
          predicateValueListId: '2',
          objectValueListId: '3',
        })),
      ),
    } as unknown as TripleRepository;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;
    const valueReadService = {
      readValues: vi.fn(async (valueListIds: readonly string[]) =>
        [...new Set(valueListIds)].map((valueListId) => ({ valueListId, dataTypeId: 11, dataType: 'dtString', rawValue: `value-${valueListId}` })),
      ),
    } as unknown as ValueReadService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    const result = await service.findExpandedTriples({
      includeMetadata: true,
      limit: 1000,
      offset: 0,
    });

    expect(result.items.map((item) => item.tripleId)).toEqual(
      Array.from({ length: tripleCount }, (_, index) => String(1000 + index)),
    );
    expect(result.items[0]?.subject).toMatchObject({ rawValue: 'value-10000', rdfTermType: 'literal', rdfDatatype: 'xsd:string', rdfTerm: '"value-10000"' });
    // The term kind of a value follows from its table, so the values of a page are read in one go.
    expect(valueReadService.readValues).toHaveBeenCalledTimes(1);
  });

  it('creates duplicate items atomically in all-or-nothing batches while reusing the same triple', async () => {
    const executor = { query: vi.fn() } as unknown as QueryExecutor;
    const databaseService = {
      exclusiveTransaction: vi.fn(async (_lock: string, callback: (queryExecutor: QueryExecutor) => Promise<string[]>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const tripleRepository = {
      insertTriple: vi.fn().mockResolvedValue('1001'),
      insertTriples: vi.fn().mockResolvedValue([
        { id: '1001', subjectValueListId: '601', predicateValueListId: '602', objectValueListId: '603' },
      ]),
      hasBySubject: vi.fn().mockResolvedValue(false),
      findByIds: vi.fn().mockResolvedValue([
        {
          id: '1001',
          subjectValueListId: '601',
          predicateValueListId: '602',
          objectValueListId: '603',
        },
      ]),
      findByFilters: vi.fn().mockResolvedValue([]),
    } as unknown as TripleRepository;
    const valueStorageService = {
      storeValueInTransaction: vi
        .fn()
        .mockResolvedValue('601')
        .mockResolvedValueOnce('601')
        .mockResolvedValueOnce('602')
        .mockResolvedValueOnce('603')
        .mockResolvedValueOnce('604')
        .mockResolvedValueOnce('605')
        .mockResolvedValueOnce('606')
        .mockResolvedValueOnce('601')
        .mockResolvedValueOnce('602')
        .mockResolvedValueOnce('603')
        .mockResolvedValueOnce('604')
        .mockResolvedValueOnce('605')
        .mockResolvedValueOnce('606'),
    } as unknown as ValueStorageService;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([{
          valueListId: '601',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/batch-dedup',
        }, {
          valueListId: '602',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasStatus',
        }, {
          valueListId: '603',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'final',
        }]),
    } as unknown as ValueReadService;

    const subjectShapeValidationService = createSubjectShapeValidationService();
    const service = new TripleService(
      databaseService,
      tripleRepository,
      valueStorageService,
      valueLookupService,
      valueReadService,
      subjectShapeValidationService,
    );

    await expect(
      service.createTripleBatch({
        mode: 'all-or-nothing',
        items: [
          {
            input: {
              subject: { type: 'uri', value: 'https://example.org/Observation/batch-dedup', rdfTermType: 'iri' },
              predicate: { type: 'uri', value: 'https://example.org/hasStatus', rdfTermType: 'iri' },
              object: { type: 'string', value: 'final', rdfTermType: 'literal', rdfDatatype: 'xsd:string' },
            },
          },
          {
            input: {
              subject: { type: 'uri', value: 'https://example.org/Observation/batch-dedup', rdfTermType: 'iri' },
              predicate: { type: 'uri', value: 'https://example.org/hasStatus', rdfTermType: 'iri' },
              object: { type: 'string', value: 'final', rdfTermType: 'literal', rdfDatatype: 'xsd:string' },
            },
          },
        ],
      }),
    ).resolves.toMatchObject({
      mode: 'all-or-nothing',
      total: 2,
      succeeded: 2,
      failed: 0,
      items: [
        { index: 0, success: true, triple: { tripleId: '1001' } },
        { index: 1, success: true, triple: { tripleId: '1001' } },
      ],
    });

    expect(databaseService.exclusiveTransaction).toHaveBeenCalledOnce();
    expect(tripleRepository.findByIds).toHaveBeenCalledWith(['1001']);
    expect(tripleRepository.insertTriples).toHaveBeenCalledWith([
      { subjectValueListId: '601', predicateValueListId: '602', objectValueListId: '603' },
    ], executor);
    expect(tripleRepository.hasBySubject).toHaveBeenCalledTimes(1);
    expect(valueStorageService.storeValueInTransaction).toHaveBeenCalledTimes(3);
    expect(subjectShapeValidationService.assertRelevantShapesForGraphs).toHaveBeenCalledOnce();
  });

  it('returns all-or-nothing counts without expanded triples when includeItems is false', async () => {
    const executor = { query: vi.fn() } as unknown as QueryExecutor;
    const databaseService = {
      exclusiveTransaction: vi.fn(async (_lock: string, callback: (queryExecutor: QueryExecutor) => Promise<string[]>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const tripleRepository = {
      insertTriple: vi.fn().mockResolvedValue('1201'),
      insertTriples: vi.fn().mockResolvedValue([
        { id: '1201', subjectValueListId: '801', predicateValueListId: '802', objectValueListId: '803' },
      ]),
      hasBySubject: vi.fn().mockResolvedValue(false),
      findByIds: vi.fn(),
      findByFilters: vi.fn().mockResolvedValue([]),
    } as unknown as TripleRepository;
    const valueStorageService = {
      storeValueInTransaction: vi
        .fn()
        .mockResolvedValueOnce('801')
        .mockResolvedValueOnce('802')
        .mockResolvedValueOnce('803'),
    } as unknown as ValueStorageService;
    const subjectShapeValidationService = createSubjectShapeValidationService();
    const service = new TripleService(
      databaseService,
      tripleRepository,
      valueStorageService,
      { findMatchingValueListIds: vi.fn().mockResolvedValue([]) } as unknown as ValueLookupService,
      {} as ValueReadService,
      subjectShapeValidationService,
    );

    await expect(
      service.createTripleBatch({
        mode: 'all-or-nothing',
        includeItems: false,
        items: [
          {
            input: {
              subject: { type: 'uri', value: 'https://example.org/Observation/compact', rdfTermType: 'iri' },
              predicate: { type: 'uri', value: 'https://example.org/hasStatus', rdfTermType: 'iri' },
              object: { type: 'string', value: 'final', rdfTermType: 'literal', rdfDatatype: 'xsd:string' },
            },
          },
        ],
      }),
    ).resolves.toEqual({
      mode: 'all-or-nothing',
      total: 1,
      succeeded: 1,
      failed: 0,
      items: [],
    });

    expect(tripleRepository.findByIds).not.toHaveBeenCalled();
    expect(subjectShapeValidationService.assertRelevantShapesForGraphs).toHaveBeenCalledOnce();
  });

  it('returns per-item failures in best-effort batches without dropping successful triples', async () => {
    const executor = { query: vi.fn() } as unknown as QueryExecutor;
    const databaseService = {
      exclusiveTransaction: vi.fn(async (_lock: string, callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
        callback(executor),
      ),
    } as unknown as DatabaseService;
    const tripleRepository = {
      insertTriple: vi.fn().mockResolvedValue('1101'),
      findTripleById: vi.fn().mockResolvedValue({
        id: '1101',
        subjectValueListId: '701',
        predicateValueListId: '702',
        objectValueListId: '703',
      }),
      findByFilters: vi.fn().mockResolvedValue([]),
    } as unknown as TripleRepository;
    const valueStorageService = {
      storeValueInTransaction: vi
        .fn()
        .mockResolvedValueOnce('701')
        .mockResolvedValueOnce('702')
        .mockResolvedValueOnce('703')
        .mockResolvedValueOnce('704')
        .mockResolvedValueOnce('705'),
    } as unknown as ValueStorageService;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;
    const valueReadService = {
      readValues: vi.fn().mockResolvedValue([{
          valueListId: '701',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/Observation/batch-best-effort',
        }, {
          valueListId: '702',
          dataTypeId: 14,
          dataType: 'dtIri',
          rawValue: 'https://example.org/hasFlag',
        }, {
          valueListId: '703',
          dataTypeId: 12,
          dataType: 'dtBoolean',
          rawValue: true,
        }]),
    } as unknown as ValueReadService;

    const service = new TripleService(
      databaseService,
      tripleRepository,
      valueStorageService,
      valueLookupService,
      valueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(
      service.createTripleBatch({
        mode: 'best-effort',
        items: [
          {
            input: {
              subject: { type: 'uri', value: 'https://example.org/Observation/batch-best-effort', rdfTermType: 'iri' },
              predicate: { type: 'uri', value: 'https://example.org/hasFlag', rdfTermType: 'iri' },
              object: { type: 'boolean', value: true, rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' },
            },
          },
          {
            input: {
              subject: { type: 'uri', value: 'https://example.org/Observation/batch-best-effort', rdfTermType: 'iri' },
              predicate: { type: 'uri', value: 'https://example.org/hasFlag', rdfTermType: 'iri' },
              object: { type: 'boolean', value: 'invalid' as never, rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' },
            },
          },
        ],
      }),
    ).resolves.toMatchObject({
      mode: 'best-effort',
      total: 2,
      succeeded: 1,
      failed: 1,
      items: [
        { index: 0, success: true, triple: { tripleId: '1101' } },
        {
          index: 1,
          success: false,
          error: {
            statusCode: 400,
            message: 'object must be a boolean for datatype boolean',
          },
        },
      ],
    });

    expect(databaseService.exclusiveTransaction).toHaveBeenCalledTimes(2);
  });

  it('preserves the original mapper status code for all-or-nothing batch failures', async () => {
    const service = new TripleService(
      {} as DatabaseService,
      {} as TripleRepository,
      {} as ValueStorageService,
      {} as ValueLookupService,
      {} as ValueReadService,
      createSubjectShapeValidationService(),
    );

    await expect(
      service.createTripleBatch({
        mode: 'all-or-nothing',
        items: [
          {
            error: {
              statusCode: 422,
              message: 'semantic filter is invalid',
            },
          },
        ],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(422);

      return true;
    });
  });

  describe('with the core validator', () => {
    const S = 'https://example.org/Observation/core';
    const P = 'https://example.org/hasStatus';
    const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
    const stored = (id: string, value: string): CoreTriple => ({
      id,
      subject: { type: 'iri', value: S },
      predicate: { type: 'iri', value: P },
      object: { type: 'literal', value, datatype: XSD_STRING },
    });
    const input = (value: string) => ({
      subject: { type: 'uri' as const, value: S, rdfTermType: 'iri' as const },
      predicate: { type: 'uri' as const, value: P, rdfTermType: 'iri' as const },
      object: {
        type: 'string' as const,
        value,
        rdfTermType: 'literal' as const,
        rdfDatatype: 'xsd:string' as const,
      },
    });
    const valid = { valid: true, errors: [], appliedShapeIds: [] };

    function setup(validation: unknown = valid) {
      const executor = { query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as QueryExecutor;
      const databaseService = {
        exclusiveTransaction: vi.fn(async (_lock: string, callback: (queryExecutor: QueryExecutor) => Promise<unknown>) =>
          callback(executor),
        ),
      } as unknown as DatabaseService;
      const tripleRepository = {
        insertTriple: vi.fn().mockResolvedValue('2'),
        insertTriples: vi.fn().mockResolvedValue([
          { id: '1301', subjectValueListId: '901', predicateValueListId: '902', objectValueListId: '903' },
        ]),
        hasBySubject: vi.fn().mockResolvedValue(false),
        findByIds: vi.fn(),
      } as unknown as TripleRepository;
      const valueStorageService = {
        storeValueInTransaction: vi
          .fn()
          .mockResolvedValueOnce('901')
          .mockResolvedValueOnce('902')
          .mockResolvedValueOnce('903'),
      } as unknown as ValueStorageService;
      const read = vi
        .fn()
        .mockResolvedValueOnce([stored('1', 'old')])
        .mockResolvedValueOnce([stored('2', 'new')]);
      // Outside a request the shape check fails closed and asks the store; these data writes touch no shape.
      const datasets = { read, readByIds: vi.fn(), lastTripleId: vi.fn().mockResolvedValue('0'), reader: vi.fn(), shapeFingerprint: vi.fn(), touchesStoredShapes: vi.fn().mockResolvedValue(false) } as unknown as CoreDatasetRepository;
      const core = new CoreValidationService(
        datasets,
        {} as DatabaseService,
        parseEnv({ DB_HOST: 'test', DB_NAME: 'test', DB_USER: 'test', DB_SSL_MODE: 'disable', TLS_MODE: 'off', AUTH_DISABLED: 'true', SHACL_MAX_DATA_TRIPLES: '1000' }),
      );
      vi.spyOn(core, 'validate').mockResolvedValue(validation as never);
      vi.spyOn(core, 'assertDatabase');
      const subjectShapeValidationService = createSubjectShapeValidationService();
      const service = new TripleService(
        databaseService,
        tripleRepository,
        valueStorageService,
        { findMatchingValueListIds: vi.fn().mockResolvedValue([]) } as unknown as ValueLookupService,
        // The dry run plans its values without a database; no float here needs one.
        { plannedReadValues: async (resolved: ResolvedValueWrite[]) => resolved.map(plannedReadValue) } as unknown as ValueReadService,
        subjectShapeValidationService,
        core,
      );
      return { service, executor, tripleRepository, valueStorageService, core, read, subjectShapeValidationService };
    }

    it('validates an all-or-nothing batch once, without lookups or graphs per subject', async () => {
      const { service, tripleRepository, core, subjectShapeValidationService } = setup();
      await expect(
        service.createTripleBatch({
          mode: 'all-or-nothing',
          includeItems: false,
          items: [{ input: input('final') }],
        }),
      ).resolves.toMatchObject({ succeeded: 1 });

      expect(tripleRepository.hasBySubject).not.toHaveBeenCalled();
      expect(subjectShapeValidationService.getSubjectValidationGraph).not.toHaveBeenCalled();
      expect(subjectShapeValidationService.assertRelevantShapesForGraphs).not.toHaveBeenCalled();
      expect(core.validate).toHaveBeenCalledOnce();
    });

    it('previews a transaction with one validation of the state after it, without writing', async () => {
      const { service, tripleRepository, core, read } = setup();
      const result = await service.mutateTriples({
        deleteTripleIds: ['1'],
        insert: [input('new')],
        dryRun: true,
      });

      expect(result).toMatchObject({ dryRun: true, deletedCount: 1, insertedCount: 1, validation: valid });
      expect(result.expectedStateHash).toBe(stateHash([stored('1', 'old')], [{ type: 'iri', value: S }]));
      expect(read).toHaveBeenCalledOnce();
      expect(core.validate).toHaveBeenCalledOnce();
      expect(vi.mocked(core.validate).mock.calls[0]![0]).toEqual([
        {
          id: 'pending-0',
          subject: { type: 'iri', value: S },
          predicate: { type: 'iri', value: P },
          object: { type: 'literal', value: 'new', datatype: XSD_STRING },
        },
      ]);
      expect(tripleRepository.insertTriple).not.toHaveBeenCalled();
    });

    it('commits a transaction with one validation of the dataset as written', async () => {
      const { service, executor, tripleRepository, core, read } = setup();
      const expectedStateHash = stateHash([stored('1', 'old')], [{ type: 'iri', value: S }]);
      const result = await service.mutateTriples({
        deleteTripleIds: ['1'],
        insert: [input('new')],
        dryRun: false,
        expectedStateHash,
      });

      expect(result).toMatchObject({ dryRun: false, deletedCount: 1, insertedCount: 1, validation: valid });
      expect(executor.query).toHaveBeenCalledWith('DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])', [['1']]);
      expect(tripleRepository.insertTriple).toHaveBeenCalledOnce();
      // The dataset is read before the change and once after writing, and validated only then.
      expect(read).toHaveBeenCalledTimes(2);
      expect(core.validate).toHaveBeenCalledOnce();
      expect(vi.mocked(core.validate).mock.calls[0]![0]).toEqual([stored('2', 'new')]);
      expect(core.assertDatabase).not.toHaveBeenCalled();
    });

    it('stores a language-tagged object in its own table with its language, and validates it with its language', async () => {
      const { service, valueStorageService, core, read } = setup();
      read.mockReset().mockResolvedValue([]);
      const tagged = {
        ...input('Alert'),
        object: { type: 'langString' as const, value: 'Alert', rdfTermType: 'literal' as const, rdfDatatype: 'rdf:langString' as const, language: 'nl' },
      };

      const preview = await service.mutateTriples({ deleteTripleIds: [], insert: [tagged], dryRun: true });
      expect(vi.mocked(core.validate).mock.calls[0]![0]).toEqual([
        {
          id: 'pending-0',
          subject: { type: 'iri', value: S },
          predicate: { type: 'iri', value: P },
          object: { type: 'literal', value: 'Alert', datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString', language: 'nl' },
        },
      ]);

      await service.mutateTriples({ deleteTripleIds: [], insert: [tagged], dryRun: false, expectedStateHash: preview.expectedStateHash });
      expect(vi.mocked(valueStorageService.storeValueInTransaction).mock.calls.map(([, value]) => value)).toEqual([
        { type: 'uri', value: S },
        { type: 'uri', value: P },
        { type: 'langString', value: 'Alert', language: 'nl' },
      ]);
    });

    it('refuses a commit whose written dataset violates the shapes, which rolls it back', async () => {
      const { service } = setup({ valid: false, errors: [{ code: 'MaxCountViolation' }], appliedShapeIds: [] });
      const expectedStateHash = stateHash([stored('1', 'old')], [{ type: 'iri', value: S }]);
      await expect(
        service.mutateTriples({
          deleteTripleIds: ['1'],
          insert: [input('new')],
          dryRun: false,
          expectedStateHash,
        }),
      ).rejects.toBeInstanceOf(ValidationFailedException);
    });

    it('refuses to delete a triple that is not stored', async () => {
      const { service } = setup();
      await expect(
        service.mutateTriples({ deleteTripleIds: ['7'], insert: [], dryRun: true }),
      ).rejects.toThrow('Deleted triples are missing or duplicated');
    });
  });
});

describe('TripleService.findExpandedSubjectGraphs', () => {
  const iri = (value: string) => ({ type: 'uri' as const, value, rdfTermType: 'iri' as const });

  it('looks every distinct term up once and searches equal patterns once', async () => {
    const ids: Record<string, string> = { 'https://e.test/p': '1', 'https://e.test/a': '2', 'https://e.test/b': '3' };
    const valueLookupService = {
      findMatchingValueListIdsOfEach: vi.fn(async (inputs: Array<{ value: string }>) => inputs.map((input) => (ids[input.value] ? [ids[input.value]!] : []))),
    } as unknown as ValueLookupService;
    const tripleRepository = {
      findSubjectIdsMatchingPatterns: vi.fn().mockResolvedValue([]),
      findBySubjects: vi.fn().mockResolvedValue([]),
    } as unknown as TripleRepository;
    const service = new TripleService({} as DatabaseService, tripleRepository, {} as ValueStorageService, valueLookupService, {} as ValueReadService, {} as SubjectShapeValidationService);
    const pattern = (object: string) => ({ predicate: iri('https://e.test/p'), objects: [iri(`https://e.test/${object}`)] });

    await service.findExpandedSubjectGraphs({ patterns: [pattern('a'), pattern('a'), pattern('b')], limit: 10, includeMetadata: false });

    expect(vi.mocked(valueLookupService.findMatchingValueListIdsOfEach)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(valueLookupService.findMatchingValueListIdsOfEach).mock.calls[0]![0]).toHaveLength(3);
    expect(vi.mocked(tripleRepository.findSubjectIdsMatchingPatterns).mock.calls[0]![0]).toEqual([
      { predicateValueListIds: ['1'], objectValueListIds: ['2'] },
      { predicateValueListIds: ['1'], objectValueListIds: ['3'] },
    ]);
  });

  it('searches nothing when a term is not stored', async () => {
    const valueLookupService = { findMatchingValueListIdsOfEach: vi.fn().mockResolvedValue([['1'], []]) } as unknown as ValueLookupService;
    const tripleRepository = { findSubjectIdsMatchingPatterns: vi.fn() } as unknown as TripleRepository;
    const service = new TripleService({} as DatabaseService, tripleRepository, {} as ValueStorageService, valueLookupService, {} as ValueReadService, {} as SubjectShapeValidationService);

    await expect(service.findExpandedSubjectGraphs({ patterns: [{ predicate: iri('https://e.test/p'), objects: [iri('https://e.test/unknown')] }], limit: 10, includeMetadata: false })).resolves.toEqual({ items: [] });
    expect(vi.mocked(tripleRepository.findSubjectIdsMatchingPatterns)).not.toHaveBeenCalled();
  });
});
