import { rdfDatatypeIriToPrefixed } from '../../domain/rdf/rdf-datatype-registry';
import type { RdfTermSemantics } from '../../domain/rdf/rdf-term-semantics';
import type { ValueReadResult } from './one-db-value.types';

/**
 * The RDF term that a stored value is: each typed value table holds one term kind (ADR 0002), so
 * the table decides, and `dtTypedLiteral` carries the datatype of its literal.
 */
export function inferRdfSemanticsFromStoredValue(storedValue: ValueReadResult): RdfTermSemantics {
  switch (storedValue.dataType) {
    case 'dtBoolean':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' };
    case 'dtShort':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:short' };
    case 'dtInt':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:int' };
    case 'dtLong':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:long' };
    case 'dtInteger':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:integer' };
    case 'dtDecimal':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'dtFloat':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:float' };
    case 'dtDouble':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:double' };
    case 'dtDate':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:date' };
    case 'dtTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:time' };
    case 'dtDateTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' };
    case 'dtBinary':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:hexBinary' };
    case 'dtString':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
    case 'dtIri':
      return { rdfTermType: 'iri' };
    case 'dtTypedLiteral':
      // The API stores only the supported datatypes there, so the datatype is always known.
      return {
        rdfTermType: 'literal',
        rdfDatatype:
          (storedValue.datatype !== undefined
            ? rdfDatatypeIriToPrefixed(storedValue.datatype)
            : undefined) ?? 'xsd:string',
      };
    case 'dtLangString':
      return {
        rdfTermType: 'literal',
        rdfDatatype: 'rdf:langString',
        ...(storedValue.language !== undefined ? { language: storedValue.language } : {}),
      };
  }
}
