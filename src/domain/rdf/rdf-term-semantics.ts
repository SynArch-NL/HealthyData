import type { RdfTermType, TripleRawDatatype } from '../triples/triple-values';
import type { SupportedRdfLiteralDatatype } from './rdf-datatype-registry';

export interface RdfTermSemantics {
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
  /** The tag of an `rdf:langString` literal, in lower case. */
  language?: string;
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
