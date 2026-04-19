import type { SupportedRdfLiteralDatatype } from '../../domain/rdf/rdf-datatype-registry';

export interface ShapePropertyDefinition {
  path: string;
  class?: string;
  datatype?: SupportedRdfLiteralDatatype;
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
