import type { RdfTermType, TripleRawDatatype } from '../../infrastructure/onedb-triples/triple.types';
import type { ValueReadResult } from '../../infrastructure/onedb-values/one-db-value.types';
import { looksLikeAbsoluteUri } from '../lexical/uri';
import type { SupportedRdfLiteralDatatype } from './rdf-datatype-registry';

export interface RdfTermSemantics {
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
}

export function defaultRdfSemanticsForDatatype(datatype: TripleRawDatatype): RdfTermSemantics {
  switch (datatype) {
    case 'uri':
      return { rdfTermType: 'iri' };
    case 'boolean':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' };
    case 'short':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:short' };
    case 'int':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:int' };
    case 'long':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:long' };
    case 'integer':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:integer' };
    case 'decimal':
    case 'numeric':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'double':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:double' };
    case 'float':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:float' };
    case 'date':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:date' };
    case 'time':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:time' };
    case 'dateTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' };
    case 'hexBinary':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:hexBinary' };
    case 'string':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
  }
}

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
      if (typeof storedValue.rawValue === 'string' && looksLikeAbsoluteUri(storedValue.rawValue)) {
        return { rdfTermType: 'iri' };
      }

      return { rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
  }
}
