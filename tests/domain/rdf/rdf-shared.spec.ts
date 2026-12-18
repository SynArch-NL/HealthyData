import { describe, expect, it } from 'vitest';

import {
  SUPPORTED_RDF_LITERAL_DATATYPES,
  normalizeRdfDatatype,
  rdfDatatypeIriToPrefixed,
  rdfDatatypeToIri,
} from '../../../src/domain/rdf/rdf-datatype-registry';
import { buildRdfTerm } from '../../../src/domain/rdf/rdf-term-renderer';
import {
  defaultRdfSemanticsForDatatype,
  inferRdfSemanticsFromStoredValue,
} from '../../../src/domain/rdf/rdf-term-semantics';

describe('shared RDF helpers', () => {
  it('keeps the supported RDF datatype registry stable', () => {
    expect(SUPPORTED_RDF_LITERAL_DATATYPES).toContain('xsd:anyURI');
    expect(normalizeRdfDatatype('<http://www.w3.org/2001/XMLSchema#dateTime>')).toBe(
      'xsd:dateTime',
    );
    expect(rdfDatatypeToIri('xsd:anyURI')).toBe('http://www.w3.org/2001/XMLSchema#anyURI');
    expect(rdfDatatypeIriToPrefixed('http://www.w3.org/2001/XMLSchema#dateTime')).toBe(
      'xsd:dateTime',
    );
  });

  it('knows rdf:langString as the datatype of language-tagged literals', () => {
    const langString = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

    expect(SUPPORTED_RDF_LITERAL_DATATYPES).toContain('rdf:langString');
    expect(normalizeRdfDatatype('rdf:langString')).toBe('rdf:langString');
    expect(normalizeRdfDatatype(`<${langString}>`)).toBe('rdf:langString');
    expect(rdfDatatypeToIri('rdf:langString')).toBe(langString);
    expect(rdfDatatypeIriToPrefixed(langString)).toBe('rdf:langString');
    expect(
      rdfDatatypeIriToPrefixed('http://www.w3.org/1999/02/22-rdf-syntax-ns#HTML'),
    ).toBeUndefined();
    expect(
      inferRdfSemanticsFromStoredValue({
        valueListId: '16',
        dataTypeId: 16,
        dataType: 'dtLangString',
        rawValue: 'Hallo',
        language: 'nl',
      }),
    ).toEqual({ rdfTermType: 'literal', rdfDatatype: 'rdf:langString', language: 'nl' });
  });

  it('shares default RDF semantics and fallback inference across the stack', () => {
    expect(defaultRdfSemanticsForDatatype('uri')).toEqual({ rdfTermType: 'iri' });
    expect(defaultRdfSemanticsForDatatype('dateTime')).toEqual({
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:dateTime',
    });

    // The table decides the term kind (ADR 0002): a string that looks like an IRI is a string.
    expect(
      inferRdfSemanticsFromStoredValue({
        valueListId: '11',
        dataTypeId: 11,
        dataType: 'dtString',
        rawValue: 'https://example.org/resource/1',
      }),
    ).toEqual({ rdfTermType: 'literal', rdfDatatype: 'xsd:string' });
    expect(
      inferRdfSemanticsFromStoredValue({
        valueListId: '14',
        dataTypeId: 14,
        dataType: 'dtIri',
        rawValue: 'https://example.org/resource/1',
      }),
    ).toEqual({ rdfTermType: 'iri' });
    expect(
      inferRdfSemanticsFromStoredValue({
        valueListId: '15',
        dataTypeId: 15,
        dataType: 'dtTypedLiteral',
        rawValue: 'https://example.org/resource/1',
        datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      }),
    ).toEqual({ rdfTermType: 'literal', rdfDatatype: 'xsd:anyURI' });
    expect(
      inferRdfSemanticsFromStoredValue({
        valueListId: '12',
        dataTypeId: 10,
        dataType: 'dtDateTime',
        rawValue: '2026-04-15T13:45:00.000Z',
      }),
    ).toEqual({ rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' });
  });

  it('renders RDF terms consistently from shared semantics', () => {
    expect(buildRdfTerm('https://example.org/resource/1', 'iri')).toBe(
      '<https://example.org/resource/1>',
    );
    expect(buildRdfTerm(false, 'literal', 'xsd:boolean')).toBe('false');
    expect(buildRdfTerm('2026-04-15T13:45:00.000Z', 'literal', 'xsd:dateTime')).toBe(
      '"2026-04-15T13:45:00.000Z"^^xsd:dateTime',
    );
    expect(buildRdfTerm('say "hallo"', 'literal', 'rdf:langString', 'nl-be')).toBe(
      '"say \\"hallo\\""@nl-be',
    );
  });
});
