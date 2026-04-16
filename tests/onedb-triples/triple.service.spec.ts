import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { TripleRepository } from '../../src/infrastructure/onedb-triples/triple.repository';
import { TripleService } from '../../src/infrastructure/onedb-triples/triple.service';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import type { ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';
import type { ValueStorageService } from '../../src/infrastructure/onedb-values/value-storage.service';

describe('TripleService', () => {
  it('creates a triple from raw values and returns expanded OneDB values', async () => {
    const executor = {} as QueryExecutor;
    const databaseService = {
      transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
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
      readValue: vi
        .fn()
        .mockResolvedValueOnce({
          valueListId: '101',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Patient/1',
        })
        .mockResolvedValueOnce({
          valueListId: '102',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/hasName',
        })
        .mockResolvedValueOnce({
          valueListId: '103',
          dataTypeId: 12,
          dataType: 'dtBoolean',
          rawValue: true,
        }),
    } as unknown as ValueReadService;
    const valueLookupService = {
      findMatchingValueListIds: vi.fn().mockResolvedValue([]),
    } as unknown as ValueLookupService;

    const service = new TripleService(
      databaseService,
      tripleRepository,
      valueStorageService,
      valueLookupService,
      valueReadService,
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
        dataTypeId: 11,
        dataType: 'dtString',
        rawValue: 'https://example.org/Patient/1',
        rdfTermType: 'iri',
        rdfTerm: '<https://example.org/Patient/1>',
      },
      predicate: {
        valueListId: '102',
        dataTypeId: 11,
        dataType: 'dtString',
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
      readValue: vi
        .fn()
        .mockResolvedValueOnce({
          valueListId: '201',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Observation/1',
        })
        .mockResolvedValueOnce({
          valueListId: '202',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/hasValue',
        })
        .mockResolvedValueOnce({
          valueListId: '203',
          dataTypeId: 5,
          dataType: 'dtInteger',
          rawValue: '42',
        }),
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
    );

    await expect(service.getExpandedTriplesBySubjectAndPredicate('201', '202')).resolves.toEqual([
      {
        tripleId: '501',
        subjectValueListId: '201',
        predicateValueListId: '202',
        objectValueListId: '203',
        subject: {
          valueListId: '201',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Observation/1',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/Observation/1>',
        },
        predicate: {
          valueListId: '202',
          dataTypeId: 11,
          dataType: 'dtString',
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
      readValue: vi
        .fn()
        .mockResolvedValueOnce({
          valueListId: '211',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Observation/recordedAt',
        })
        .mockResolvedValueOnce({
          valueListId: '212',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/hasRecordedAt',
        })
        .mockResolvedValueOnce({
          valueListId: '213',
          dataTypeId: 10,
          dataType: 'dtDateTime',
          rawValue: '2026-04-15T13:45:00.000Z',
        }),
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
    );

    await expect(service.getExpandedTriplesBySubjectAndPredicate('211', '212')).resolves.toEqual([
      {
        tripleId: '601',
        subjectValueListId: '211',
        predicateValueListId: '212',
        objectValueListId: '213',
        subject: {
          valueListId: '211',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Observation/recordedAt',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/Observation/recordedAt>',
        },
        predicate: {
          valueListId: '212',
          dataTypeId: 11,
          dataType: 'dtString',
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
    const executor = {} as QueryExecutor;
    const service = new TripleService(
      {
        transaction: vi.fn(async (callback: (queryExecutor: QueryExecutor) => Promise<string>) =>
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
      readValue: vi
        .fn()
        .mockResolvedValueOnce({
          valueListId: '301',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Patient/7',
        })
        .mockResolvedValueOnce({
          valueListId: '302',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/hasFlag',
        })
        .mockResolvedValueOnce({
          valueListId: '303',
          dataTypeId: 12,
          dataType: 'dtBoolean',
          rawValue: false,
        }),
    } as unknown as ValueReadService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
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
    ).resolves.toEqual([
      {
        tripleId: '701',
        subjectValueListId: '301',
        predicateValueListId: '302',
        objectValueListId: '303',
        subject: {
          valueListId: '301',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Patient/7',
          rdfTermType: 'iri',
          rdfTerm: '<https://example.org/Patient/7>',
        },
        predicate: {
          valueListId: '302',
          dataTypeId: 11,
          dataType: 'dtString',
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
    ]);

    expect(tripleRepository.findByFilters).toHaveBeenCalledWith({
      subjectValueListIds: ['301'],
      predicateValueListIds: ['302'],
      objectValueListIds: ['303'],
      limit: 20,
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
      readValue: vi
        .fn()
        .mockResolvedValueOnce({
          valueListId: '401',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Patient/8',
        })
        .mockResolvedValueOnce({
          valueListId: '402',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/hasStatus',
        })
        .mockResolvedValueOnce({
          valueListId: '403',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'final',
        }),
    } as unknown as ValueReadService;

    const service = new TripleService(
      {} as DatabaseService,
      tripleRepository,
      {} as ValueStorageService,
      valueLookupService,
      valueReadService,
    );

    await expect(
      service.findExpandedTriples({
        includeMetadata: false,
        limit: 10,
        offset: 0,
      }),
    ).resolves.toEqual([
      {
        tripleId: '801',
        subjectValueListId: '401',
        predicateValueListId: '402',
        objectValueListId: '403',
        subject: {
          valueListId: '401',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Patient/8',
        },
        predicate: {
          valueListId: '402',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/hasStatus',
        },
        object: {
          valueListId: '403',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'final',
        },
      },
    ]);

    expect(valueLookupService.findMatchingValueListIds).not.toHaveBeenCalled();
  });
});
