import type { RdfTermType } from '../triples/triple-values';
import type { SupportedRdfLiteralDatatype } from './rdf-datatype-registry';

export interface RdfTermSemantics {
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
  /** The tag of an `rdf:langString` literal, in lower case. */
  language?: string;
}
