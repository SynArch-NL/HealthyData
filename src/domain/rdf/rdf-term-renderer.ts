import type { RdfTermType, TripleRawValue } from '../../infrastructure/onedb-triples/triple.types';
import type { SupportedRdfLiteralDatatype } from './rdf-datatype-registry';

/** The characters that the IRIREF of Turtle and N-Triples refuses between `<` and `>`. */
const IRIREF_REFUSED = /[\u0000-\u0020<>"{}|^`\\]/g;

/**
 * The term of an IRI, between `<` and `>`. HD refuses such characters in new IRIs (ADR 0009), but
 * an IRI stored before that rule can hold them: each is written as a `\uXXXX` escape, so that the
 * term is one IRIREF token and a `>` or a line break cannot end it.
 */
export function iriTerm(iri: string): string {
  return `<${iri.replace(IRIREF_REFUSED, uchar)}>`;
}

/** The `\uXXXX` escape of a character of the Basic Multilingual Plane. */
function uchar(character: string): string {
  const hex = character.charCodeAt(0).toString(16).toUpperCase();
  return `\\u${hex.padStart(4, '0')}`;
}

export function buildRdfTerm(
  rawValue: TripleRawValue,
  rdfTermType: RdfTermType,
  rdfDatatype?: SupportedRdfLiteralDatatype,
  language?: string,
): string {
  if (rdfTermType === 'iri') {
    return iriTerm(String(rawValue));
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
