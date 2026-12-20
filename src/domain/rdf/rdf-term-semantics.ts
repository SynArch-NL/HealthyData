import type { RdfTermType } from '../triples/triple-values';

export interface RdfTermSemantics {
  rdfTermType: RdfTermType;
  /**
   * The datatype of a literal: the prefixed name of a datatype that the API takes, or the absolute
   * IRI of another one, as the validator uses it. Only SQL outside the API stores a literal of
   * another datatype (#140).
   */
  rdfDatatype?: string;
  /** The tag of an `rdf:langString` literal, in lower case. */
  language?: string;
}
