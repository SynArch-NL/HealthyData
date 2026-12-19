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
// The largest page a client may ask for; without a limit, a page holds TRIPLE_DEFAULT_LIMIT items.
export const TRIPLE_MAX_LIMIT = 1000;
export const TRIPLE_DEFAULT_OFFSET = 0;
// The largest offset: above it JavaScript rounds an integer, writes it in exponent notation from
// 1e21 on, and PostgreSQL's bigint ends at 2^63 - 1.
export const TRIPLE_MAX_OFFSET = Number.MAX_SAFE_INTEGER;
export const RDF_TERM_TYPES = ['iri', 'literal'] as const;
export const TRIPLE_BATCH_MODES = ['all-or-nothing', 'best-effort'] as const;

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

export interface ExpandedTripleCollection {
  items: ExpandedTriple[];
  nextCursor?: string;
}

/** A page of the triples of one subject: `limit` after `cursor`, ascending by `Triple.id`. */
export interface SubjectTriplePage {
  includeMetadata: boolean;
  limit: number;
  cursor?: string;
}

export type TripleBatchMode = (typeof TRIPLE_BATCH_MODES)[number];

/** The datatypes of the legacy `type` field of the API. */
export type TripleRawDatatype = (typeof TRIPLE_RAW_DATATYPES)[number];

/**
 * How a parsed component is stored: a legacy datatype, or a typed literal of a datatype without a
 * table of its own.
 */
export type TripleStoredDatatype =
  TripleRawDatatype | Exclude<ValueStorageInput['type'], TripleRawDatatype>;

export type TripleRawValue = boolean | number | bigint | string;

export interface TripleValueInput {
  type: TripleStoredDatatype;
  value: TripleRawValue;
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
  /** The tag of an `rdf:langString` literal (`type` `langString`), in lower case. */
  language?: string;
}

export interface TripleCreateInput {
  subject: TripleValueInput;
  predicate: TripleValueInput;
  object: TripleValueInput;
}

export interface TripleBatchItemError {
  statusCode: number;
  message: string;
  /**
   * A violating item's report, and the reason of a `503`, as a whole request's error carries them.
   */
  errors?: unknown;
  appliedShapeIds?: unknown;
  truncated?: true;
  code?: string;
  retryable?: boolean;
}

export interface TripleBatchPreparedSuccessItem {
  input: TripleCreateInput;
}

export interface TripleBatchPreparedFailureItem {
  error: TripleBatchItemError;
}

export type TripleBatchPreparedItem =
  TripleBatchPreparedSuccessItem | TripleBatchPreparedFailureItem;

export interface TripleBatchCreateRequest {
  mode: TripleBatchMode;
  items: TripleBatchPreparedItem[];
  includeItems?: boolean;
}

export interface TripleBatchResultSuccessItem {
  index: number;
  success: true;
  triple: ExpandedTriple;
}

export interface TripleBatchResultFailureItem {
  index: number;
  success: false;
  error: TripleBatchItemError;
}

export type TripleBatchResultItem = TripleBatchResultSuccessItem | TripleBatchResultFailureItem;

export interface TripleBatchCreateResult {
  mode: TripleBatchMode;
  total: number;
  succeeded: number;
  failed: number;
  items: TripleBatchResultItem[];
}

export interface TripleFilterInput {
  tripleId?: string;
  subjectValueListId?: string;
  predicateValueListId?: string;
  objectValueListId?: string;
  subject?: TripleValueInput;
  predicate?: TripleValueInput;
  object?: TripleValueInput;
  cursor?: string;
  includeMetadata: boolean;
  limit: number;
  offset: number;
}

export interface TripleRepositoryFilterInput {
  tripleId?: string;
  subjectValueListIds?: string[];
  predicateValueListIds?: string[];
  objectValueListIds?: string[];
  cursor?: string;
  limit: number;
  offset: number;
}

export interface TripleSubjectGraphPatternInput {
  predicate: TripleValueInput;
  objects: TripleValueInput[];
}

export interface TripleSubjectGraphSearchInput {
  patterns: TripleSubjectGraphPatternInput[];
  cursor?: string;
  includeMetadata: boolean;
  limit: number;
}

export interface TripleRepositorySubjectGraphPattern {
  predicateValueListIds: string[];
  objectValueListIds: string[];
}
