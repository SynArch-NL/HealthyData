export const SUPPORTED_SHACL_NODE_KINDS = [
  'sh:IRI',
  'sh:Literal',
  'sh:BlankNode',
  'sh:BlankNodeOrIRI',
  'sh:BlankNodeOrLiteral',
  'sh:IRIOrLiteral',
] as const;

export type SupportedShaclNodeKind = (typeof SUPPORTED_SHACL_NODE_KINDS)[number];

const SHACL_NAMESPACE = 'http://www.w3.org/ns/shacl#';

export function shaclNodeKindIriToPrefixed(iri: string): SupportedShaclNodeKind | undefined {
  switch (iri) {
    case `${SHACL_NAMESPACE}IRI`:
      return 'sh:IRI';
    case `${SHACL_NAMESPACE}Literal`:
      return 'sh:Literal';
    case `${SHACL_NAMESPACE}BlankNode`:
      return 'sh:BlankNode';
    case `${SHACL_NAMESPACE}BlankNodeOrIRI`:
      return 'sh:BlankNodeOrIRI';
    case `${SHACL_NAMESPACE}BlankNodeOrLiteral`:
      return 'sh:BlankNodeOrLiteral';
    case `${SHACL_NAMESPACE}IRIOrLiteral`:
      return 'sh:IRIOrLiteral';
    default:
      return undefined;
  }
}
