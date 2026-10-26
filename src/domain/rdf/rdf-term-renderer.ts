import type { RdfTermType, TripleRawValue } from '../../infrastructure/onedb-triples/triple.types';
import type { SupportedRdfLiteralDatatype } from './rdf-datatype-registry';

export function buildRdfTerm(
  rawValue: TripleRawValue,
  rdfTermType: RdfTermType,
  rdfDatatype?: SupportedRdfLiteralDatatype,
  language?: string,
): string {
  if (rdfTermType === 'iri') {
    return `<${String(rawValue)}>`;
  }

  if (language !== undefined) {
    return `${JSON.stringify(String(rawValue))}@${language}`;
  }

  switch (rdfDatatype) {
    case 'xsd:boolean':
      return rawValue ? 'true' : 'false';
    case 'xsd:integer':
      return String(rawValue);
    case 'xsd:string':
    case undefined:
      return JSON.stringify(String(rawValue));
    default:
      return `${JSON.stringify(String(rawValue))}^^${rdfDatatype}`;
  }
}
