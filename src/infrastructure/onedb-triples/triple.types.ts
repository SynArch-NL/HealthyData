import type { SupportedRdfLiteralDatatype } from '../../domain/rdf/rdf-datatype-registry';
import type { ValueReadResult, ValueStorageInput } from '../onedb-values/one-db-value.types';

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
export const TRIPLE_DEFAULT_LIMIT = 50;
export const TRIPLE_DEFAULT_OFFSET = 0;
export const RDF_TERM_TYPES = ['iri', 'literal'] as const;

export interface TripleRecord {
  id: string;
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
}

export type RdfTermType = (typeof RDF_TERM_TYPES)[number];

export interface ExpandedTripleValue extends ValueReadResult {
  rdfTermType?: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
  rdfTerm?: string;
}

export interface ExpandedTriple {
  tripleId: string;
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
  subject: ExpandedTripleValue;
  predicate: ExpandedTripleValue;
  object: ExpandedTripleValue;
}

export type TripleRawDatatype = ValueStorageInput['type'];

export type TripleRawValue = boolean | number | bigint | string;

export interface TripleValueInput {
  type: TripleRawDatatype;
  value: TripleRawValue;
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
}

export interface TripleCreateInput {
  subject: TripleValueInput;
  predicate: TripleValueInput;
  object: TripleValueInput;
}

export interface TripleRawDatatypes {
  subject: TripleRawDatatype;
  predicate: TripleRawDatatype;
  object: TripleRawDatatype;
}

export interface TripleFilterInput {
  tripleId?: string;
  subjectValueListId?: string;
  predicateValueListId?: string;
  objectValueListId?: string;
  subject?: TripleValueInput;
  predicate?: TripleValueInput;
  object?: TripleValueInput;
  includeMetadata: boolean;
  limit: number;
  offset: number;
}

export interface TripleRepositoryFilterInput {
  tripleId?: string;
  subjectValueListIds?: string[];
  predicateValueListIds?: string[];
  objectValueListIds?: string[];
  limit: number;
  offset: number;
}
