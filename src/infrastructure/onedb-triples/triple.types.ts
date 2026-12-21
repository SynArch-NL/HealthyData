import type {
  RdfTermType,
  TripleCreateInput,
  TripleValueInput,
} from '../../domain/triples/triple-values';
import type { ValueReadResult } from '../onedb-values/one-db-value.types';
import type { ShapeValidationResult } from '../../validation/shacl/validation.types';

export const TRIPLE_DEFAULT_LIMIT = 50;
// The largest page a client may ask for; without a limit, a page holds TRIPLE_DEFAULT_LIMIT items.
export const TRIPLE_MAX_LIMIT = 1000;
export const TRIPLE_DEFAULT_OFFSET = 0;
// Every read of triples returns the RDF term fields unless the request says includeMetadata=false
// (#130).
export const TRIPLE_DEFAULT_INCLUDE_METADATA = true;
// The largest offset: above it JavaScript rounds an integer, writes it in exponent notation from
// 1e21 on, and PostgreSQL's bigint ends at 2^63 - 1.
export const TRIPLE_MAX_OFFSET = Number.MAX_SAFE_INTEGER;
export const TRIPLE_BATCH_MODES = ['all-or-nothing', 'best-effort'] as const;

export interface TripleRecord {
  id: string;
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
}

export interface ExpandedTripleValue extends ValueReadResult {
  rdfTermType?: RdfTermType;
  /** A prefixed name of the registry, or the IRI of another datatype (`RdfTermSemantics`). */
  rdfDatatype?: string;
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
  /**
   * Whether the connection of the request has closed: a best-effort batch asks before each item
   * and stops once it has, as its client no longer waits for the answer (#252).
   */
  requestClosed?: () => boolean;
}

export interface TripleBatchResultSuccessItem {
  index: number;
  success: true;
  /**
   * The triple as stored. Absent from a best-effort item that committed and could not be read back
   * afterwards (#272).
   */
  triple?: ExpandedTriple;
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

/** The counts of `POST /triples/transaction` and the state hash it checked. */
interface TripleTransactionCounts {
  /** The hash of the touched subject graphs that was checked: a dry run's, or the one sent. */
  expectedStateHash: string;
  deletedCount: number;
  insertedCount: number;
  validation: ShapeValidationResult;
}

/** What `POST /triples/transaction` returns: a dry run's verdict, or a commit's (#130). */
export type TripleTransactionResult =
  | (TripleTransactionCounts & { dryRun: true })
  | (TripleTransactionCounts & {
      dryRun: false;
      /** The id of each inserted triple, in the order of the request's inserts. */
      insertedTripleIds: string[];
      /** The hash of the touched subject graphs after the commit. */
      stateHash: string;
    });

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
