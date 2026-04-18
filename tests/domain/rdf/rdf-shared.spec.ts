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
    expect(normalizeRdfDatatype('<http://www.w3.org/2001/XMLSchema#dateTime>')).toBe('xsd:dateTime');
    expect(rdfDatatypeToIri('xsd:anyURI')).toBe('http://www.w3.org/2001/XMLSchema#anyURI');
    expect(rdfDatatypeIriToPrefixed('http://www.w3.org/2001/XMLSchema#dateTime')).toBe('xsd:dateTime');
  });

  it('shares default RDF semantics and fallback inference across the stack', () => {
    expect(defaultRdfSemanticsForDatatype('uri')).toEqual({ rdfTermType: 'iri' });
    expect(defaultRdfSemanticsForDatatype('dateTime')).toEqual({
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:dateTime',
    });

    expect(
      inferRdfSemanticsFromStoredValue({
        valueListId: '11',
        dataTypeId: 11,
        dataType: 'dtString',
        rawValue: 'https://example.org/resource/1',
      }),
    ).toEqual({ rdfTermType: 'iri' });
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
    expect(buildRdfTerm('https://example.org/resource/1', 'iri')).toBe('<https://example.org/resource/1>');
    expect(buildRdfTerm(false, 'literal', 'xsd:boolean')).toBe('false');
    expect(buildRdfTerm('2026-04-15T13:45:00.000Z', 'literal', 'xsd:dateTime')).toBe(
      '"2026-04-15T13:45:00.000Z"^^xsd:dateTime',
    );
  });
});
