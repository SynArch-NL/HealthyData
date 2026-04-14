import type { ValueReadResult, ValueStorageInput } from '../onedb-values/one-db-value.types';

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

export interface TripleRawDatatypes {
  subject: TripleRawDatatype;
  predicate: TripleRawDatatype;
  object: TripleRawDatatype;
}
