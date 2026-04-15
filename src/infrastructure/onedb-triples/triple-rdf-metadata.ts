import type { RdfTermType, TripleValueInput } from './triple.types';

const METADATA_NAMESPACE = 'urn:healthydata:onedb:meta:';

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
