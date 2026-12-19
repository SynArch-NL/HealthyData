import { RDF_TERM_TYPES, type RdfTermType } from '../../domain/triples/triple-values';

export { RDF_TERM_TYPES };
export type { RdfTermType };

export { SUPPORTED_RDF_LITERAL_DATATYPES } from '../../domain/rdf/rdf-datatype-registry';
export { parseLegacyComponent, parseTripleBodyComponent } from './triple-rdf-term-parser';
