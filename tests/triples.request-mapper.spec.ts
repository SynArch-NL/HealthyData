import { BadRequestException } from '@nestjs/common';

import { InvalidValueError } from '../src/domain/invalid-value.error';
import { asHttpError } from '../src/common/errors/http-error.util';

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  SubjectGraphSearchDto,
  TripleComponentDto,
  TripleQueryDto,
} from '../src/api/triples/triples.contracts';
import {
  toCreateTripleBatchInput,
  toCreateTripleInput,
  toSubjectGraphSearchInput,
  toSubjectTriplePage,
  toTripleFilterInput,
} from '../src/api/triples/triples.request-mapper';
import {
  TRIPLE_DEFAULT_LIMIT,
  TRIPLE_MAX_LIMIT,
} from '../src/infrastructure/onedb-triples/triple.types';

/** What a caller gets for a refused input: the domain's refusal answers 400, as the API's own does. */
function refusal(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return asHttpError(error);
  }
  return undefined;
}

/** The mappers with the default maxima of `TRIPLE_QUERY_MAX_OFFSET` and of a batch. */
const filterInput = (dto: Parameters<typeof toTripleFilterInput>[0]) =>
  toTripleFilterInput(dto, { maxOffset: 100000 });
const batchInput = (dto: Parameters<typeof toCreateTripleBatchInput>[0]) =>
  toCreateTripleBatchInput(dto, { maxItems: 250000, maxBestEffortItems: 100 });

/** The mapper with the default maxima of `TRIPLE_SEARCH_MAX_PATTERNS` and `TRIPLE_SEARCH_MAX_OBJECTS`. */
const searchInput = (dto: Parameters<typeof toSubjectGraphSearchInput>[0]) =>
  toSubjectGraphSearchInput(dto, { maxPatterns: 20, maxObjects: 10000 });

describe('triples request mapper', () => {
  it('maps generic subject graph patterns with an any-of object set', () => {
    expect(
      searchInput({
        patterns: [
          {
            predicate: { term: '<https://example.org/type>' },
            objects: [
              { term: '<https://example.org/Type/A>' },
              { term: '<https://example.org/Type/B>' },
            ],
          },
          {
            predicate: { term: '<https://example.org/forPeriod>' },
            objects: [{ term: '<https://example.org/Period/2026>' }],
          },
        ],
        limit: 20,
        cursor: '200',
      }),
    ).toEqual({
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
      includeMetadata: true,
      limit: 20,
    });
  });

  // One default and one parser on every route that reads triples (#130).
  it('defaults includeMetadata to true on every route, and parses it the same way', () => {
    const patterns = [{ predicate: { term: '<https://example.org/p>' }, objects: [{ term: '1' }] }];
    const reads = {
      'GET /triples': (includeMetadata?: unknown) =>
        filterInput({ includeMetadata } as TripleQueryDto).includeMetadata,
      'GET /triples/subjects/:id': (includeMetadata?: unknown) =>
        toSubjectTriplePage({ includeMetadata } as never, 50).includeMetadata,
      'POST /triples/subjects/search': (includeMetadata?: unknown) =>
        searchInput({ patterns, includeMetadata } as SubjectGraphSearchDto).includeMetadata,
    };
    for (const [route, read] of Object.entries(reads)) {
      expect([read(), read(null), read(true), read(false)], route).toEqual([
        true,
        true,
        true,
        false,
      ]);
      // The text of a query, as the DTOs of the GET routes take it; the pipe refuses it in a body.
      expect([read('false'), read(' TRUE ')], route).toEqual([false, true]);
      expect(() => read('no'), route).toThrow('includeMetadata must be a boolean value');
      expect(() => read(0), route).toThrow(BadRequestException);
    }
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

  // #140, the owner's decision 1: a literal without a datatype is an xsd:string, whatever it looks
  // like. These two were refused as look-alikes of a number and a date before.
  it.each(['2', '2026-04-15'])(
    'takes the string literal %j without an RDF datatype as an xsd:string',
    (value) => {
      expect(
        toCreateTripleInput({
          subject: { term: '<https://example.org/Observation/77>' },
          predicate: { term: '<https://example.org/openEHR/value>' },
          object: { termType: 'literal', value },
        }).object,
      ).toEqual({ type: 'string', value, rdfTermType: 'literal', rdfDatatype: 'xsd:string' });
    },
  );

  it('parses language-tagged literals as rdf:langString with a lower-case tag', () => {
    const subject = { term: '<https://example.org/Concept/1>' };
    const predicate = { term: '<http://www.w3.org/2000/01/rdf-schema#label>' };
    const expected = {
      subject: { type: 'uri', value: 'https://example.org/Concept/1', rdfTermType: 'iri' },
      predicate: {
        type: 'uri',
        value: 'http://www.w3.org/2000/01/rdf-schema#label',
        rdfTermType: 'iri',
      },
      object: {
        type: 'langString',
        value: 'Waarschuwing "rood"',
        rdfTermType: 'literal',
        rdfDatatype: 'rdf:langString',
        language: 'nl-be',
      },
    };

    expect(
      toCreateTripleInput({
        subject,
        predicate,
        object: { term: '"Waarschuwing \\"rood\\""@nl-BE' },
      }),
    ).toEqual(expected);
    expect(
      toCreateTripleInput({
        subject,
        predicate,
        object: { termType: 'literal', value: 'Waarschuwing "rood"', language: 'NL-be' },
      }),
    ).toEqual(expected);
    for (const datatype of [
      'rdf:langString',
      '<http://www.w3.org/1999/02/22-rdf-syntax-ns#langString>',
    ]) {
      expect(
        toCreateTripleInput({
          subject,
          predicate,
          object: {
            termType: 'literal',
            value: 'Waarschuwing "rood"',
            datatype,
            language: 'nl-BE',
          },
        }),
      ).toEqual(expected);
    }
    // A lexical form that looks like a number or a date stays text: the language makes it explicit.
    expect(
      toCreateTripleInput({
        subject,
        predicate,
        object: { termType: 'literal', value: '2026-04-15', language: 'en' },
      }).object,
    ).toEqual({
      type: 'langString',
      value: '2026-04-15',
      rdfTermType: 'literal',
      rdfDatatype: 'rdf:langString',
      language: 'en',
    });
  });

  it.each([
    [
      { object: { term: '"Hallo"@nl_NL' } },
      'object language "nl_NL" is not a well-formed BCP 47 language tag',
    ],
    [
      { object: { term: '"Hallo"@de-1901-1901' } },
      'object language "de-1901-1901" is not a well-formed BCP 47 language tag',
    ],
    [
      { object: { termType: 'literal', value: 'Hallo', language: 'en-a-foo-A-bar' } },
      'object language "en-a-foo-A-bar" is not a well-formed BCP 47 language tag',
    ],
    [
      { object: { termType: 'literal', value: 'Hallo', language: 'dutch language' } },
      'object language "dutch language" is not a well-formed BCP 47 language tag',
    ],
    [
      { object: { termType: 'literal', value: 'Hallo', datatype: 'xsd:string', language: 'nl' } },
      'object cannot combine a language with datatype xsd:string; a language-tagged literal has datatype rdf:langString',
    ],
    [
      { object: { termType: 'literal', value: 'Hallo', datatype: 'rdf:langString' } },
      'object has datatype rdf:langString without a language; use a term such as "text"@en or the language field',
    ],
    [
      { object: { term: '"Hallo"^^rdf:langString' } },
      'object has datatype rdf:langString without a language; use a term such as "text"@en or the language field',
    ],
    [
      { object: { termType: 'literal', value: 2, language: 'nl' } },
      'object.value must be a string lexical form when a language is supplied',
    ],
    [
      { object: { termType: 'iri', value: 'https://example.org/x', language: 'nl' } },
      'object language is only allowed for literal RDF terms',
    ],
    [
      { object: { term: '"Hallo"@nl', language: 'nl' } },
      'object term cannot be combined with legacy type/value or structured RDF literal fields',
    ],
    [
      { object: { type: 'string', value: 'Hallo', language: 'nl' } },
      'object cannot combine legacy type with RDF termType/datatype/language input',
    ],
    [
      { object: { value: 'Hallo', language: 'nl' } },
      'object must provide termType when datatype or language is used',
    ],
    [
      { object: { termType: 'literal', value: 'Hallo', language: null } },
      'object.language must not be null',
    ],
    [
      { object: { termType: 'literal', value: 'Hallo', datatype: null } },
      'object.datatype must not be null',
    ],
  ])('refuses the language-tagged input %j', (override, message) => {
    const input = {
      subject: { term: '<https://example.org/Concept/1>' },
      predicate: { term: '<http://www.w3.org/2000/01/rdf-schema#label>' },
      object: { term: '"Hallo"@nl' },
      ...(override as object),
    } as unknown as Parameters<typeof toCreateTripleInput>[0];

    expect(() => toCreateTripleInput(input)).toThrow(message);
  });

  it('maps language-tagged objects in subject graph patterns', () => {
    const input = searchInput(
      plainToInstance(SubjectGraphSearchDto, {
        patterns: [
          {
            predicate: { term: '<http://www.w3.org/2000/01/rdf-schema#label>' },
            objects: [{ term: '"Alert"@EN' }, { term: '"Alert"' }],
          },
        ],
      }),
    );

    expect(input.patterns[0]?.objects).toEqual([
      {
        type: 'langString',
        value: 'Alert',
        rdfTermType: 'literal',
        rdfDatatype: 'rdf:langString',
        language: 'en',
      },
      { type: 'string', value: 'Alert', rdfTermType: 'literal', rdfDatatype: 'xsd:string' },
    ]);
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

  // The only check of the type: the storage mapping writes what the parse gave (#139, #140). A
  // string that is no xsd:boolean form gets the message of the parse of every style.
  it.each([
    ['boolean', 'yes', 'object must be a valid xsd:boolean lexical form: true, false, 1 or 0'],
    ['boolean', '', 'object must be a valid xsd:boolean lexical form: true, false, 1 or 0'],
    ['boolean', 'TRUE', 'object must be a valid xsd:boolean lexical form: true, false, 1 or 0'],
    ['boolean', 1, 'object must be a boolean-compatible value'],
    ['string', 5, 'object must be a string for datatype string'],
    ['string', true, 'object must be a string for datatype string'],
    ['uri', 5, 'object must be a string for datatype uri'],
  ] as const)('refuses, as a legacy %s, the value %j', (type, value, message) => {
    const request = {
      subject: { type: 'uri', value: 'https://example.org/s' },
      predicate: { type: 'uri', value: 'https://example.org/p' },
      object: { type, value },
    } as const;

    expect(() => toCreateTripleInput(request)).toThrow(InvalidValueError);
    expect(() => toCreateTripleInput(request)).toThrow(message);
  });

  it('prepares batch items so best-effort mode can keep mapper failures per item', () => {
    expect(
      batchInput({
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
            object: { termType: 'literal', value: '13:45:00', datatype: 'xsd:time' },
          },
          {
            subject: { term: '<https://example.org/Observation/batch-3>' },
            predicate: { term: '<https://example.org/hasStatus>' },
            object: { termType: 'literal', value: '25:00:00', datatype: 'xsd:time' },
          },
        ],
      }),
    ).toEqual({
      mode: 'best-effort',
      includeItems: true,
      items: [
        {
          input: {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-1',
              rdfTermType: 'iri',
            },
            predicate: { type: 'uri', value: 'https://example.org/hasStatus', rdfTermType: 'iri' },
            object: {
              type: 'string',
              value: 'ok',
              rdfTermType: 'literal',
              rdfDatatype: 'xsd:string',
            },
          },
        },
        {
          input: {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-2',
              rdfTermType: 'iri',
            },
            predicate: { type: 'uri', value: 'https://example.org/hasStatus', rdfTermType: 'iri' },
            object: {
              type: 'time',
              value: '13:45:00',
              rdfTermType: 'literal',
              rdfDatatype: 'xsd:time',
            },
          },
        },
        {
          error: {
            statusCode: 400,
            message: 'object.value must be a valid xsd:time lexical form',
          },
        },
      ],
    });
  });

  // #151: a batch takes at most TRIPLE_BATCH_MAX_ITEMS items, a best-effort batch at most
  // TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS.
  it('takes a batch up to its maximum and refuses one above it, naming the maximum', () => {
    const item = {
      subject: { type: 'uri' as const, value: 'https://example.org/Observation/batch-bound' },
      predicate: { type: 'uri' as const, value: 'https://example.org/hasStatus' },
      object: { type: 'string' as const, value: 'final' },
    };
    const limits = { maxItems: 3, maxBestEffortItems: 2 };
    const items = (count: number) => Array.from({ length: count }, () => item);

    expect(toCreateTripleBatchInput({ items: items(3) }, limits).items).toHaveLength(3);
    expect(() => toCreateTripleBatchInput({ items: items(4) }, limits)).toThrow(
      new BadRequestException('items must contain at most 3 items'),
    );
    expect(
      toCreateTripleBatchInput({ mode: 'best-effort', items: items(2) }, limits).items,
    ).toHaveLength(2);
    expect(() =>
      toCreateTripleBatchInput({ mode: 'best-effort', items: items(3) }, limits),
    ).toThrow(
      new BadRequestException(
        'items must contain at most 2 items in a best-effort batch, which validates each item on its own',
      ),
    );
    // The lower of the two bounds a best-effort batch.
    expect(() =>
      toCreateTripleBatchInput(
        { mode: 'best-effort', items: items(4) },
        { maxItems: 3, maxBestEffortItems: 5 },
      ),
    ).toThrow('items must contain at most 3 items');
  });

  it('pages a subject read by TRIPLE_SUBJECT_PAGE_SIZE after a valid cursor', () => {
    expect(toSubjectTriplePage({}, 50)).toEqual({ includeMetadata: true, limit: 50 });
    expect(toSubjectTriplePage({ cursor: '12', includeMetadata: false }, 50)).toEqual({
      includeMetadata: false,
      limit: 50,
      cursor: '12',
    });
    expect(() => toSubjectTriplePage({ cursor: 'abc' }, 50)).toThrow(
      'cursor must be a positive database id',
    );
  });

  it('defaults batch responses to expanded success items and accepts compact responses', () => {
    const item = {
      subject: { type: 'uri' as const, value: 'https://example.org/Observation/batch-compact' },
      predicate: { type: 'uri' as const, value: 'https://example.org/hasStatus' },
      object: { type: 'string' as const, value: 'final' },
    };

    expect(batchInput({ items: [item] })).toMatchObject({
      mode: 'all-or-nothing',
      includeItems: true,
    });
    expect(batchInput({ includeItems: false, items: [item] })).toMatchObject({
      mode: 'all-or-nothing',
      includeItems: false,
    });
  });

  // #140, the owner's decision 1: a literal without a datatype is an xsd:string, also one that looks
  // like an IRI. ADR 0009 refused the first four as IRIs to make explicit before.
  it.each([
    'urn:a',
    'http://a.1',
    'http:',
    'x:y:z',
    'Note: hi',
    'https://example.org/x y',
    'https://example.org/patients/{id}',
    'C:\\path',
    '13:45 uur',
  ])('takes the literal %j without a datatype as an xsd:string', (value) => {
    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/s>' },
        predicate: { term: '<https://example.org/p>' },
        object: { termType: 'literal', value },
      } as never).object,
    ).toEqual({ type: 'string', value, rdfTermType: 'literal', rdfDatatype: 'xsd:string' });
  });

  it('parses a literal subject or predicate, which TripleService refuses to write (ADR 0009)', () => {
    expect(
      toCreateTripleInput({
        subject: { term: '"Hallo"@nl' },
        predicate: { termType: 'literal', value: 'Hallo', language: 'nl' },
        object: { term: '"Hallo"@nl' },
      }),
    ).toMatchObject({
      subject: { type: 'langString', rdfTermType: 'literal', language: 'nl' },
      predicate: { type: 'langString', rdfTermType: 'literal', language: 'nl' },
    });
  });

  it('takes an IRI only when it is absolute, and an xsd:anyURI literal when it is relative too', () => {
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
      subject: {
        type: 'uri',
        value: 'https://example.org/Patient/legacy-trimmed',
        rdfTermType: 'iri',
      },
      object: {
        type: 'typedLiteral',
        value: 'https://example.org/resource/1',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:anyURI',
      },
    });

    expect(() =>
      toCreateTripleInput({
        subject: { type: 'uri', value: 'relative/path' },
        predicate: { type: 'uri', value: 'https://example.org/openEHR/value' },
        object: { type: 'string', value: 'ok' },
      }),
    ).toThrow(InvalidValueError);

    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/openEHR/value>' },
        object: { termType: 'literal', datatype: 'xsd:anyURI', value: '../relative/path#x' },
      }).object,
    ).toMatchObject({ type: 'typedLiteral', value: '../relative/path#x' });
    expect(
      toCreateTripleInput({
        subject: { term: '<https://example.org/Observation/77>' },
        predicate: { term: '<https://example.org/openEHR/value>' },
        object: { term: '""^^xsd:anyURI' },
      }).object,
    ).toMatchObject({ type: 'typedLiteral', value: '' });

    for (const object of [
      { term: '<relative/path>' },
      { term: '"a b"^^xsd:anyURI' },
      { termType: 'literal' as const, datatype: 'xsd:anyURI', value: 'https://example.org/a>' },
    ])
      expect(
        refusal(() =>
          toCreateTripleInput({
            subject: { term: '<https://example.org/Observation/77>' },
            predicate: { term: '<https://example.org/openEHR/value>' },
            object,
          }),
        ),
      ).toBeInstanceOf(BadRequestException);
  });

  it('defaults includeMetadata to true and accepts explicit false query values', () => {
    expect(filterInput({})).toMatchObject({
      includeMetadata: true,
      limit: 50,
      offset: 0,
    });

    expect(
      filterInput({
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
      filterInput({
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
      filterInput({
        cursor: '701',
        offset: '2' as never,
      }),
    ).toThrow(BadRequestException);
  });

  it('accepts pages of up to TRIPLE_MAX_LIMIT items and keeps the default page without a limit', () => {
    expect(TRIPLE_MAX_LIMIT).toBe(1000);
    expect(filterInput({})).toMatchObject({ limit: TRIPLE_DEFAULT_LIMIT });
    expect(filterInput({ limit: '101' as never })).toMatchObject({ limit: 101 });
    expect(filterInput({ limit: '1000' as never })).toMatchObject({ limit: 1000 });
    expect(() => filterInput({ limit: '1001' as never })).toThrow(
      'limit must be an integer between 1 and 1000',
    );
    expect(() => filterInput({ limit: '0' as never })).toThrow(BadRequestException);

    const patterns = [
      {
        predicate: { term: '<https://example.org/type>' },
        objects: [{ term: '<https://example.org/Type/A>' }],
      },
    ];
    expect(searchInput({ patterns })).toMatchObject({ limit: TRIPLE_DEFAULT_LIMIT });
    expect(searchInput({ patterns, limit: 1000 })).toMatchObject({ limit: 1000 });
    expect(() => searchInput({ patterns, limit: 1001 })).toThrow(
      'limit must be an integer between 1 and 1000',
    );
    expect(() => searchInput({ patterns, limit: 0 })).toThrow(BadRequestException);
  });

  it('gives the default page for a null limit in a body and refuses a limit that is not an integer', () => {
    const patterns = [
      {
        predicate: { term: '<https://example.org/type>' },
        objects: [{ term: '<https://example.org/Type/A>' }],
      },
    ];
    expect(searchInput({ patterns, limit: null as never })).toMatchObject({
      limit: TRIPLE_DEFAULT_LIMIT,
    });
    expect(searchInput({ patterns, limit: '1000' as never })).toMatchObject({ limit: 1000 });
    for (const limit of [true, {}, [], 1.5, '1.5', 'many']) {
      expect(() => searchInput({ patterns, limit: limit as never })).toThrow(BadRequestException);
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

  describe('without the ValidationPipe', () => {
    const base = {
      subject: { term: '<https://example.org/s>' },
      predicate: { term: '<https://example.org/p>' },
    };

    it.each([
      ['a missing component', { ...base }, 'object must be an object'],
      [
        'a component that is not an object',
        { ...base, object: 'text' },
        'object must be an object',
      ],
      [
        'a value that is not a scalar',
        { ...base, object: { termType: 'literal', value: { a: 1 } } },
        'object.value must be a string, a number or a boolean',
      ],
      [
        'U+0000 in a term',
        { ...base, object: { term: '"a\u0000b"' } },
        'object.term must not contain U+0000',
      ],
    ])('answers %s with 400 naming the field', (_case, dto, message) => {
      expect(() => toCreateTripleInput(dto as never)).toThrow(BadRequestException);
      expect(() => toCreateTripleInput(dto as never)).toThrow(message);
    });

    // An offset beyond what PostgreSQL and JavaScript take answered 500 (#173).
    it.each([
      ['a number above the largest safe integer', 1e21],
      ['a string above it', '9223372036854775808'],
    ])(
      'refuses an offset that is %s, also when TRIPLE_QUERY_MAX_OFFSET is the largest',
      (_case, offset) => {
        expect(() =>
          toTripleFilterInput({ offset } as never, { maxOffset: Number.MAX_SAFE_INTEGER }),
        ).toThrow(`offset must be an integer between 0 and ${Number.MAX_SAFE_INTEGER}`);
      },
    );

    // #151: PostgreSQL reads the rows an offset skips; a deeper page follows the cursor.
    it('takes an offset up to TRIPLE_QUERY_MAX_OFFSET and refuses one above it', () => {
      expect(filterInput({ offset: '100000' } as never)).toMatchObject({ offset: 100000 });
      expect(() => filterInput({ offset: '100001' } as never)).toThrow(
        'offset must be an integer between 0 and 100000; page deeper with cursor',
      );
      expect(toTripleFilterInput({ offset: 7 } as never, { maxOffset: 7 })).toMatchObject({
        offset: 7,
      });
      expect(() => toTripleFilterInput({ offset: 8 } as never, { maxOffset: 7 })).toThrow(
        BadRequestException,
      );
    });

    // Only decimal digits, as the DTO takes them (#187).
    it.each(['0x10', '1e3', ' 5 ', '+5', '1.5', ''])('refuses a limit or offset of %j', (value) => {
      expect(() => filterInput({ limit: value } as never)).toThrow('limit must be an integer');
      expect(() => filterInput({ offset: value } as never)).toThrow('offset must be an integer');
    });

    // PostgreSQL's driver would look for U+FFFD in place of the surrogate (#176).
    it.each(['a\uD800', '\uDC00a'])('refuses a filter value %j with a lone surrogate', (value) => {
      expect(() => filterInput({ subjectType: 'string', subjectValue: value } as never)).toThrow(
        'subjectValue must be well-formed Unicode',
      );
      expect(() => filterInput({ objectType: 'string', objectValue: value } as never)).toThrow(
        'objectValue must be well-formed Unicode',
      );
    });

    it('answers a query id that is not a bigint with 400', () => {
      expect(() => filterInput({ subjectId: '9223372036854775808' } as never)).toThrow(
        'subjectId must be a positive database id',
      );
      expect(() => filterInput({ cursor: 'abc' } as never)).toThrow(
        'cursor must be a positive database id',
      );
    });
  });

  describe('the DTO rules, before the mapper', () => {
    const errorsOf = <T extends object>(type: new () => T, plain: object) =>
      validateSync(plainToInstance(type, plain)).flatMap((error) =>
        Object.keys(error.constraints ?? {}),
      );

    it.each([
      ['a value that is an object', { value: { a: 1 } }, 'isScalar'],
      ['a value that is null', { value: null }, 'isScalar'],
    ])('refuses %s in a component', (_case, component, constraint) => {
      expect(errorsOf(TripleComponentDto, component)).toContain(constraint);
    });

    it.each(['tripleId', 'subjectId', 'predicateId', 'objectId', 'cursor'])(
      'refuses a %s outside bigint or with a leading zero in the query',
      (name) => {
        for (const value of ['9223372036854775808', '01', 'abc'])
          expect(errorsOf(TripleQueryDto, { [name]: value })).toContain('isDatabaseId');
        expect(errorsOf(TripleQueryDto, { [name]: '9223372036854775807' })).not.toContain(
          'isDatabaseId',
        );
      },
    );

    it.each(['0x10', '0b11', '1e3', ' 5 ', '+5', '1.0000000000000001', '9007199254740991.4', ''])(
      'refuses a limit or offset of %j, which Number() would take',
      (value) => {
        expect(errorsOf(TripleQueryDto, { limit: value })).toContain('isInt');
        expect(errorsOf(TripleQueryDto, { offset: value })).toContain('isInt');
      },
    );

    it('takes decimal digits with leading zeros as a limit and an offset', () => {
      expect(errorsOf(TripleQueryDto, { limit: '010', offset: '000' })).toEqual([]);
      expect(plainToInstance(TripleQueryDto, { limit: '010', offset: '000' })).toMatchObject({
        limit: 10,
        offset: 0,
      });
    });

    it('refuses an offset above the largest safe integer', () => {
      expect(errorsOf(TripleQueryDto, { offset: String(Number.MAX_SAFE_INTEGER) })).not.toContain(
        'max',
      );
      expect(errorsOf(TripleQueryDto, { offset: '9007199254740992' })).toContain('max');
    });

    // The body limit of the subject search follows the query's rule (#193): Number() took "0x10" as 16 and true as 1.
    it.each([
      ['0x10'],
      ['0b11'],
      ['1e3'],
      [' 5 '],
      ['+5'],
      ['1.5'],
      [''],
      [true],
      [false],
      [[5]],
      [{}],
      [1.5],
    ])('refuses a subject search limit of %j, in the DTO and in the mapper', (limit) => {
      const search = {
        patterns: [{ predicate: { term: '<https://example.org/p>' }, objects: [{ term: '"o"' }] }],
      };
      expect(errorsOf(SubjectGraphSearchDto, { ...search, limit })).toContain('isInt');
      expect(() => searchInput({ ...search, limit } as never)).toThrow('limit must be an integer');
    });

    it('takes a JSON integer or decimal digits as a subject search limit', () => {
      const search = {
        patterns: [{ predicate: { term: '<https://example.org/p>' }, objects: [{ term: '"o"' }] }],
      };
      for (const [limit, expected] of [
        [10, 10],
        ['010', 10],
        [undefined, undefined],
      ] as const) {
        expect(errorsOf(SubjectGraphSearchDto, { ...search, limit })).toEqual([]);
        expect(plainToInstance(SubjectGraphSearchDto, { ...search, limit }).limit).toBe(expected);
      }
    });

    it('refuses a subject search cursor outside bigint, in the DTO and in the mapper', () => {
      const search = {
        patterns: [{ predicate: { term: '<https://example.org/p>' }, objects: [{ term: '"o"' }] }],
      };
      expect(
        errorsOf(SubjectGraphSearchDto, { ...search, cursor: '9223372036854775808' }),
      ).toContain('isDatabaseId');
      expect(() => searchInput({ ...search, cursor: '9223372036854775808' } as never)).toThrow(
        'cursor must be a positive database id',
      );
    });
  });
});
