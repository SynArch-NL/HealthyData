import type { RdfTermType, TripleRawValue } from '../triples/triple-values';
import { percentEncodeRefused } from '../lexical/uri';
import { isSupportedRdfLiteralDatatype } from './rdf-datatype-registry';

/**
 * The term of an IRI, between `<` and `>`. HD refuses some characters in new IRIs (ADR 0009), but
 * an IRI stored before that rule can hold them: each is percent-encoded as UTF-8, so that a `>` or
 * a line break cannot end the term. A `\u` escape would not do: SPARQL 1.1 undoes it before it
 * parses a query. The term is then another IRI than the stored one, which `rawValue` keeps.
 */
export function iriTerm(iri: string): string {
  return `<${percentEncodeRefused(iri)}>`;
}

/**
 * The term of a value in Turtle-like notation. `rdfDatatype` is a prefixed name of the registry or
 * the absolute IRI of another datatype (`RdfTermSemantics`), which is written as an IRI term.
 */
export function buildRdfTerm(
  rawValue: TripleRawValue,
  rdfTermType: RdfTermType,
  rdfDatatype?: string,
  language?: string,
): string {
  if (rdfTermType === 'iri') {
    return iriTerm(String(rawValue));
  }

  if (language !== undefined) {
    return `${JSON.stringify(String(rawValue))}@${language}`;
  }

  // Turtle's own abbreviations of a boolean and an integer, and of a string without a datatype.
  switch (rdfDatatype) {
    case 'xsd:boolean':
      return rawValue ? 'true' : 'false';
    case 'xsd:integer':
      return String(rawValue);
    case 'xsd:string':
    case undefined:
      return JSON.stringify(String(rawValue));
    default:
      return `${JSON.stringify(String(rawValue))}^^${
        isSupportedRdfLiteralDatatype(rdfDatatype) ? rdfDatatype : iriTerm(rdfDatatype)
      }`;
  }
}
