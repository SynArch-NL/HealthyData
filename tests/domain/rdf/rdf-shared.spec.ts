import { Parser } from 'n3';
import { describe, expect, it } from 'vitest';

import {
  SUPPORTED_RDF_LITERAL_DATATYPES,
  normalizeRdfDatatype,
  rdfDatatypeIriToPrefixed,
  rdfDatatypeToIri,
} from '../../../src/domain/rdf/rdf-datatype-registry';
import { buildRdfTerm } from '../../../src/domain/rdf/rdf-term-renderer';
import { IRI_TERMS } from '../../../src/domain/datatypes/literal-datatypes';
import { literalDatatypeOfLegacyName } from '../../../src/domain/triples/triple-values';
import { inferRdfSemanticsFromStoredValue } from '../../../src/infrastructure/onedb-values/stored-value-semantics';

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
    // A legacy type names an IRI or a literal datatype of the registry (#140).
    expect(literalDatatypeOfLegacyName('uri')).toBeUndefined();
    expect(IRI_TERMS.legacyNames).toEqual(['uri']);
    expect(literalDatatypeOfLegacyName('dateTime')?.prefixed).toBe('xsd:dateTime');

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

  // ADR 0009: an IRI stored before the IRI grammar is returned as one term, percent-encoded. A `\u`
  // escape would not do: SPARQL 1.1 undoes it in the whole query before it parses.
  it.each([
    [
      'http://a/> <http://p> ?o . ?s ?q ?r } #',
      '<http://a/%3E%20%3Chttp://p%3E%20?o%20.%20?s%20?q%20?r%20%7D%20#>',
    ],
    ['urn:a\nb', '<urn:a%0Ab>'],
    ['urn:a\r\tb', '<urn:a%0D%09b>'],
    ['urn:a\u0085b', '<urn:a%C2%85b>'],
    ['urn:a"{}|^`b', '<urn:a%22%7B%7D%7C%5E%60b>'],
    ['C:\\path', '<C:%5Cpath>'],
    ['urn:a%zz%4', '<urn:a%25zz%254>'],
    // RFC 3987's bidirectional formatting characters (#238), which would show the IRI reversed.
    ['https://example.org/\u202E1-tneitap', '<https://example.org/%E2%80%AE1-tneitap>'],
    ['urn:a\u200E\u200F\u202Ab', '<urn:a%E2%80%8E%E2%80%8F%E2%80%AAb>'],
    ['urn:a\u2066b\u2069', '<urn:a%E2%81%A6b%E2%81%A9>'],
    ['urn:a\u061Cb\u2029', '<urn:a%D8%9Cb%E2%80%A9>'],
  ])('renders the stored IRI %j as one term, %s', (stored, term) => {
    const rendered = buildRdfTerm(stored, 'iri');
    expect(rendered).toBe(term);
    expect(rendered.slice(1, -1)).not.toMatch(/[\u0000-\u0020\u007F-\u009F<>"{}|^`\\]/);
    const [quad, ...rest] = new Parser().parse(`<urn:s> <urn:p> ${rendered} .`);
    expect(rest).toEqual([]);
    expect(quad?.object.value).toBe(term.slice(1, -1));
  });

  it('renders an IRI that follows the grammar as it is stored', () => {
    for (const iri of ['urn:a%41', 'http://é.org/ü?q=1#f', 'urn:emoji:\u{1F600}', 'urn:x\u00A0y'])
      expect(buildRdfTerm(iri, 'iri')).toBe(`<${iri}>`);
  });

  // #140: SQL outside the API can store a typed literal of a datatype that the API does not take.
  // The read names it by its IRI, as the validator does (`storedTerm`), not as an xsd:string.
  it('names the datatype of a stored typed literal of another datatype by its IRI', () => {
    for (const datatype of ['https://example.org/units#kg', 'urn:example:unit cm>'])
      expect(
        inferRdfSemanticsFromStoredValue({
          valueListId: '15',
          dataTypeId: 15,
          dataType: 'dtTypedLiteral',
          rawValue: '5',
          datatype,
        }),
      ).toEqual({ rdfTermType: 'literal', rdfDatatype: datatype });
    const rendered = buildRdfTerm('5', 'literal', 'urn:example:unit cm>');
    expect(rendered).toBe('"5"^^<urn:example:unit%20cm%3E>');
    const [quad] = new Parser().parse(`<urn:s> <urn:p> ${rendered} .`);
    expect(quad?.object.termType).toBe('Literal');
    expect((quad?.object as { datatype: { value: string } }).datatype.value).toBe(
      'urn:example:unit%20cm%3E',
    );
    expect(buildRdfTerm('5', 'literal', 'https://example.org/units#kg')).toBe(
      '"5"^^<https://example.org/units#kg>',
    );
  });

  // A name of the registry always means its own datatype. A datatype IRI spelled like one (the
  // absolute IRI `xsd:boolean`, with the scheme `xsd`) is not that datatype, so it reads as an
  // xsd:string, as before #140, and its term stays a quoted string. Another IRI keeps its own.
  it.each([
    ['xsd:boolean', 'false', 'xsd:string', '"false"'],
    ['xsd:integer', 'abc def', 'xsd:string', '"abc def"'],
    ['xsd:short', '5', 'xsd:string', '"5"'],
    ['urn:example:unit:kg', '5', 'urn:example:unit:kg', '"5"^^<urn:example:unit:kg>'],
  ])(
    'reads a typed literal of the datatype IRI %j, %j, as a literal of %j',
    (datatype, rawValue, rdfDatatype, term) => {
      const semantics = inferRdfSemanticsFromStoredValue({
        valueListId: '15',
        dataTypeId: 15,
        dataType: 'dtTypedLiteral',
        rawValue,
        datatype,
      });
      expect(semantics).toEqual({ rdfTermType: 'literal', rdfDatatype });
      expect(buildRdfTerm(rawValue, semantics.rdfTermType, semantics.rdfDatatype)).toBe(term);
    },
  );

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
