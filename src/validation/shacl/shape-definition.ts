import type { SupportedRdfLiteralDatatype } from '../../domain/rdf/rdf-datatype-registry';
import type { SupportedShaclNodeKind } from './shacl-node-kind';

export interface ShapeAllowedValueDefinition {
  rdfTermType: 'iri' | 'literal';
  rawValue: boolean | number | string;
  /** A prefixed name of the registry, or the IRI of another datatype (`RdfTermSemantics`). */
  rdfDatatype?: string;
  /** The lower-case tag of an `rdf:langString` value. */
  language?: string;
}

export interface ShapePropertyDefinition {
  path: string;
  class?: string;
  datatype?: SupportedRdfLiteralDatatype;
  nodeKind?: SupportedShaclNodeKind;
  in?: ShapeAllowedValueDefinition[];
  minCount?: number;
  maxCount?: number;
}

export interface ShapeDefinition {
  id: string;
  targetClass: string;
  properties: ShapePropertyDefinition[];
  source?: 'code' | 'triples';
  description?: string;
}
