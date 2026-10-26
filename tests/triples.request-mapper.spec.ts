import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { SubjectGraphSearchDto, TripleQueryDto } from '../src/api/triples/triples.contracts';
import {
  toCreateTripleBatchInput,
  toCreateTripleInput,
  toSubjectGraphSearchInput,
  toTripleFilterInput,
} from '../src/api/triples/triples.request-mapper';
import { TRIPLE_DEFAULT_LIMIT, TRIPLE_MAX_LIMIT } from '../src/infrastructure/onedb-triples/triple.types';

describe('triples request mapper', () => {
  it('maps generic subject graph patterns with an any-of object set', () => {
    expect(toSubjectGraphSearchInput({
      patterns: [
        {
          predicate: { term: '<https://example.org/type>' },
          objects: [{ term: '<https://example.org/Type/A>' }, { term: '<https://example.org/Type/B>' }],
        },
        {
          predicate: { term: '<https://example.org/forPeriod>' },
          objects: [{ term: '<https://example.org/Period/2026>' }],
        },
      ],
      limit: 20,
      cursor: '200',
    })).toEqual({
      patterns: [
        {
          predicate: { type: 'uri', value: 'https://example.org/type', rdfTermType: 'iri' },
          objects: [
            { type: 'uri', value: 'https://example.org/Type/A', rdfTermType: 'iri' },
            { type: 'uri', value: 'https://example.org/Type/B', rdfTermType: 'iri' },
          ],
        },
        {
          predicate: { type: 'uri', value: 'https://example.org/forPeriod', rdfTermType: 'iri' },
          objects: [{ type: 'uri', value: 'https://example.org/Period/2026', rdfTermType: 'iri' }],
        },
      ],
      cursor: '200',
      includeMetadata: false,
      limit: 20,
    });
  });

  it('parses Turtle-like RDF terms in the create payload', () => {
    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/Patient/1>' },
        predicate: { term: '<https://example.org/openEHR/value>' },
        object: { term: '2' },
      }),
    ).toEqual({
      subject: { type: 'uri', value: 'https://example.org/Patient/1', rdfTermType: 'iri' },
      predicate: { type: 'uri', value: 'https://example.org/openEHR/value', rdfTermType: 'iri' },
      object: { type: 'integer', value: 2, rdfTermType: 'literal', rdfDatatype: 'xsd:integer' },
    });
  });

  it('parses structured RDF literals with explicit datatypes', () => {
    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/recordedAt>' },
        object: {
          termType: 'literal',
          datatype: 'xsd:dateTime',
          value: '2026-04-15T13:45:00Z',
        },
      }),
    ).toEqual({
      subject: { type: 'uri', value: 'https://example.org/Observation/77', rdfTermType: 'iri' },
      predicate: { type: 'uri', value: 'https://example.org/recordedAt', rdfTermType: 'iri' },
      object: {
        type: 'dateTime',
        value: '2026-04-15T13:45:00.000Z',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:dateTime',
      },
    });
  });

  it('normalizes explicit xsd:dateTime literals to canonical UTC during request parsing', () => {
    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/utc-1>' },
        predicate: { term: '<https://example.org/recordedAt>' },
        object: {
          termType: 'literal',
          datatype: 'xsd:dateTime',
          value: '2026-04-15T15:45:00+02:00',
        },
      }),
    ).toMatchObject({
      object: {
        type: 'dateTime',
        value: '2026-04-15T13:45:00.000Z',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:dateTime',
      },
    });
  });

  it('parses additional explicit literal datatypes through the RDF request form', () => {
    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/effectiveDate>' },
        object: {
          termType: 'literal',
          datatype: 'xsd:date',
          value: '2026-04-15',
        },
      }),
    ).toEqual({
      subject: { type: 'uri', value: 'https://example.org/Observation/77', rdfTermType: 'iri' },
      predicate: { type: 'uri', value: 'https://example.org/effectiveDate', rdfTermType: 'iri' },
      object: {
        type: 'date',
        value: '2026-04-15',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:date',
      },
    });
  });

  it('rejects ambiguous string literals without an explicit RDF datatype', () => {
    expect(() =>
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/openEHR/value>' },
        object: {
          termType: 'literal',
          value: '2',
        },
      }),
    ).toThrow(BadRequestException);
  });

  it('rejects date-like string literals without an explicit RDF datatype', () => {
    expect(() =>
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/openEHR/value>' },
        object: {
          termType: 'literal',
          value: '2026-04-15',
        },
      }),
    ).toThrow(BadRequestException);
  });

  it('keeps the legacy type/value request form working', () => {
    expect(
      toCreateTripleInput({
        subject: { type: 'uri', value: 'https://example.org/Patient/legacy' },
        predicate: { type: 'uri', value: 'https://example.org/openEHR/value' },
        object: { type: 'boolean', value: true },
      }),
    ).toEqual({
      subject: { type: 'uri', value: 'https://example.org/Patient/legacy', rdfTermType: 'iri' },
      predicate: { type: 'uri', value: 'https://example.org/openEHR/value', rdfTermType: 'iri' },
      object: { type: 'boolean', value: true, rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' },
    });
  });

  it('prepares batch items so best-effort mode can keep mapper failures per item', () => {
    expect(
      toCreateTripleBatchInput({
        mode: 'best-effort',
        items: [
          {
            subject: { term: '<https://example.org/Observation/batch-1>' },
            predicate: { term: '<https://example.org/hasStatus>' },
            object: { type: 'string', value: 'ok' },
          },
          {
            subject: { term: '<https://example.org/Observation/batch-2>' },
            predicate: { term: '<https://example.org/hasStatus>' },
            object: { termType: 'literal', value: '13:45:00' },
          },
        ],
      }),
    ).toEqual({
      mode: 'best-effort',
      includeItems: true,
      items: [
        {
          input: {
            subject: { type: 'uri', value: 'https://example.org/Observation/batch-1', rdfTermType: 'iri' },
            predicate: { type: 'uri', value: 'https://example.org/hasStatus', rdfTermType: 'iri' },
            object: { type: 'string', value: 'ok', rdfTermType: 'literal', rdfDatatype: 'xsd:string' },
          },
        },
        {
          error: {
            statusCode: 400,
            message:
              'object.value looks like a time literal; use term \'"13:45:00"^^xsd:time\' or datatype "xsd:time" to make it explicit',
          },
        },
      ],
    });
  });

  it('defaults batch responses to expanded success items and accepts compact responses', () => {
    const item = {
      subject: { type: 'uri' as const, value: 'https://example.org/Observation/batch-compact' },
      predicate: { type: 'uri' as const, value: 'https://example.org/hasStatus' },
      object: { type: 'string' as const, value: 'final' },
    };

    expect(toCreateTripleBatchInput({ items: [item] })).toMatchObject({
      mode: 'all-or-nothing',
      includeItems: true,
    });
    expect(toCreateTripleBatchInput({ includeItems: false, items: [item] })).toMatchObject({
      mode: 'all-or-nothing',
      includeItems: false,
    });
  });

  it('applies the same absolute URI validation to legacy uri and xsd:anyURI inputs', () => {
    expect(
      toCreateTripleInput({
        subject: { type: 'uri', value: '  https://example.org/Patient/legacy-trimmed  ' },
        predicate: { type: 'uri', value: 'https://example.org/openEHR/value' },
        object: {
          termType: 'literal',
          datatype: 'xsd:anyURI',
          value: 'https://example.org/resource/1',
        },
      }),
    ).toMatchObject({
      subject: { type: 'uri', value: 'https://example.org/Patient/legacy-trimmed', rdfTermType: 'iri' },
      object: { type: 'typedLiteral', value: 'https://example.org/resource/1', rdfTermType: 'literal', rdfDatatype: 'xsd:anyURI' },
    });

    expect(() =>
      toCreateTripleInput({
        subject: { type: 'uri', value: 'relative/path' },
        predicate: { type: 'uri', value: 'https://example.org/openEHR/value' },
        object: { type: 'string', value: 'ok' },
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/openEHR/value>' },
        object: {
          termType: 'literal',
          datatype: 'xsd:anyURI',
          value: 'relative/path',
        },
      }),
    ).toThrow(BadRequestException);
  });

  it('defaults includeMetadata to true and accepts explicit false query values', () => {
    expect(
      toTripleFilterInput({}),
    ).toMatchObject({
      includeMetadata: true,
      limit: 50,
      offset: 0,
    });

    expect(
      toTripleFilterInput({
        includeMetadata: 'false' as never,
      }),
    ).toMatchObject({
      includeMetadata: false,
      limit: 50,
      offset: 0,
    });
  });

  it('maps cursor-based pagination without changing the default offset contract', () => {
    expect(
      toTripleFilterInput({
        cursor: '701',
        limit: '10' as never,
      }),
    ).toMatchObject({
      cursor: '701',
      includeMetadata: true,
      limit: 10,
      offset: 0,
    });
  });

  it('rejects combining cursor-based paging with offset-based paging in the request mapper', () => {
    expect(() =>
      toTripleFilterInput({
        cursor: '701',
        offset: '2' as never,
      }),
    ).toThrow(BadRequestException);
  });

  it('accepts pages of up to TRIPLE_MAX_LIMIT items and keeps the default page without a limit', () => {
    expect(TRIPLE_MAX_LIMIT).toBe(1000);
    expect(toTripleFilterInput({})).toMatchObject({ limit: TRIPLE_DEFAULT_LIMIT });
    expect(toTripleFilterInput({ limit: '101' as never })).toMatchObject({ limit: 101 });
    expect(toTripleFilterInput({ limit: '1000' as never })).toMatchObject({ limit: 1000 });
    expect(() => toTripleFilterInput({ limit: '1001' as never })).toThrow(
      'limit must be an integer between 1 and 1000',
    );
    expect(() => toTripleFilterInput({ limit: '0' as never })).toThrow(BadRequestException);

    const patterns = [
      {
        predicate: { term: '<https://example.org/type>' },
        objects: [{ term: '<https://example.org/Type/A>' }],
      },
    ];
    expect(toSubjectGraphSearchInput({ patterns })).toMatchObject({ limit: TRIPLE_DEFAULT_LIMIT });
    expect(toSubjectGraphSearchInput({ patterns, limit: 1000 })).toMatchObject({ limit: 1000 });
    expect(() => toSubjectGraphSearchInput({ patterns, limit: 1001 })).toThrow(
      'limit must be an integer between 1 and 1000',
    );
    expect(() => toSubjectGraphSearchInput({ patterns, limit: 0 })).toThrow(BadRequestException);
  });

  it('gives the default page for a null limit in a body and refuses a limit that is not an integer', () => {
    const patterns = [
      {
        predicate: { term: '<https://example.org/type>' },
        objects: [{ term: '<https://example.org/Type/A>' }],
      },
    ];
    expect(toSubjectGraphSearchInput({ patterns, limit: null as never })).toMatchObject({
      limit: TRIPLE_DEFAULT_LIMIT,
    });
    expect(toSubjectGraphSearchInput({ patterns, limit: '1000' as never })).toMatchObject({ limit: 1000 });
    for (const limit of [true, {}, [], 1.5, '1.5', 'many']) {
      expect(() => toSubjectGraphSearchInput({ patterns, limit: limit as never })).toThrow(BadRequestException);
    }
  });

  it('validates the limit of both paged requests against TRIPLE_MAX_LIMIT', () => {
    const patterns = [
      {
        predicate: { term: '<https://example.org/type>' },
        objects: [{ term: '<https://example.org/Type/A>' }],
      },
    ];
    const limitErrors = (dtoClass: new () => object, plain: object): string[] =>
      validateSync(plainToInstance(dtoClass, plain))
        .filter((error) => error.property === 'limit')
        .flatMap((error) => Object.keys(error.constraints ?? {}));

    expect(limitErrors(TripleQueryDto, {})).toEqual([]);
    expect(limitErrors(TripleQueryDto, { limit: '1000' })).toEqual([]);
    expect(limitErrors(TripleQueryDto, { limit: '1001' })).toEqual(['max']);
    expect(limitErrors(SubjectGraphSearchDto, { patterns })).toEqual([]);
    expect(limitErrors(SubjectGraphSearchDto, { patterns, limit: 1000 })).toEqual([]);
    expect(limitErrors(SubjectGraphSearchDto, { patterns, limit: 1001 })).toEqual(['max']);
  });
});
