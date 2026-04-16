import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { toCreateTripleInput, toTripleFilterInput } from '../src/api/triples/triples.request-mapper';

describe('triples request mapper', () => {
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
      object: { type: 'uri', value: 'https://example.org/resource/1', rdfDatatype: 'xsd:anyURI' },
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
});
