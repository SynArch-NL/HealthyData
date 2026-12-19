import type { SupportedRdfLiteralDatatype } from '../rdf/rdf-datatype-registry';

export const TRIPLE_RAW_DATATYPES = [
  'boolean',
  'short',
  'int',
  'long',
  'integer',
  'decimal',
  'numeric',
  'double',
  'float',
  'date',
  'time',
  'dateTime',
  'hexBinary',
  'string',
  'uri',
] as const;
export const RDF_TERM_TYPES = ['iri', 'literal'] as const;

export type RdfTermType = (typeof RDF_TERM_TYPES)[number];

/** The datatypes of the legacy `type` field of the API. */
export type TripleRawDatatype = (typeof TRIPLE_RAW_DATATYPES)[number];

/**
 * How a parsed component is stored: a legacy datatype, a typed literal of a datatype without a
 * table of its own, or a language-tagged literal.
 */
export type TripleStoredDatatype = TripleRawDatatype | 'typedLiteral' | 'langString';

export type TripleRawValue = boolean | number | bigint | string;

/** One component of a triple as HD writes it: a value, and the RDF term it is. */
export interface TripleValueInput {
  type: TripleStoredDatatype;
  value: TripleRawValue;
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
  /** The tag of an `rdf:langString` literal (`type` `langString`), in lower case. */
  language?: string;
}

/** A triple as HD writes it, after the API has parsed its input. */
export interface TripleCreateInput {
  subject: TripleValueInput;
  predicate: TripleValueInput;
  object: TripleValueInput;
}
