import type { ValueReadResult, ValueStorageInput } from '../onedb-values/one-db-value.types';

export const TRIPLE_RAW_DATATYPES = ['boolean', 'integer', 'numeric', 'string', 'uri'] as const;
export const TRIPLE_DEFAULT_LIMIT = 50;
export const TRIPLE_DEFAULT_OFFSET = 0;

export interface TripleRecord {
  id: string;
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
}

export interface ExpandedTriple {
  tripleId: string;
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
  subject: ValueReadResult;
  predicate: ValueReadResult;
  object: ValueReadResult;
}

export type TripleRawDatatype = ValueStorageInput['type'];

export type TripleRawValue = boolean | number | bigint | string;

export interface TripleValueInput {
  type: TripleRawDatatype;
  value: TripleRawValue;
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
