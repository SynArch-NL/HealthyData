import type { RdfTermType, TripleValueInput } from './triple.types';

const METADATA_NAMESPACE = 'urn:healthydata:onedb:meta:';

/**
 * HD's own annotation triples live in this namespace (`persistObjectSemantics` writes them, a
 * deletion of their triple removes them). A triple sent to the API whose subject or predicate is in
 * it would change how stored triples are read, and so how they validate; the write routes refuse it.
 */
export const RESERVED_METADATA_NAMESPACE = METADATA_NAMESPACE;
export const RESERVED_NAMESPACE_MESSAGE = `The ${METADATA_NAMESPACE} namespace is reserved for HD's own RDF annotations`;

/** Whether a triple's subject or predicate is in the reserved annotation namespace. */
export function isReservedMetadataTriple(subject: unknown, predicate: unknown): boolean {
  return String(subject).startsWith(METADATA_NAMESPACE) || String(predicate).startsWith(METADATA_NAMESPACE);
}

export const RDF_TERM_KIND_PREDICATE_URI = `${METADATA_NAMESPACE}rdf-term-kind`;
export const RDF_DATATYPE_PREDICATE_URI = `${METADATA_NAMESPACE}rdf-datatype`;

export function getTripleComponentMetadataSubjectUri(
  tripleId: string,
  component: 'subject' | 'predicate' | 'object',
): string {
  return `${METADATA_NAMESPACE}triple:${tripleId}:${component}`;
}

export function getRdfTermKindUri(termType: RdfTermType): string {
  return `${METADATA_NAMESPACE}rdf-term-kind:${termType}`;
}

export function parseRdfTermKindUri(uri: string): RdfTermType | undefined {
  switch (uri) {
    case getRdfTermKindUri('iri'):
      return 'iri';
    case getRdfTermKindUri('literal'):
      return 'literal';
    default:
      return undefined;
  }
}

export function isLiteralTripleValueInput(input: TripleValueInput): boolean {
  return input.rdfTermType === 'literal';
}
