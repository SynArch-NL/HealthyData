import type { RdfTermSemantics } from '../../domain/rdf/rdf-term-semantics';
import type { ValueReadResult } from '../../infrastructure/onedb-values/one-db-value.types';
import type { SupportedShaclNodeKind } from './shacl-node-kind';

export type ShapeValidationErrorCode =
  | 'TargetClassMismatch'
  | 'MinCountViolation'
  | 'MaxCountViolation'
  | 'NodeKindMismatch'
  | 'DatatypeMismatch'
  | 'ClassMismatch'
  | 'InViolation';

export interface ValidationGraphValue extends ValueReadResult, RdfTermSemantics {}

export interface ValidationGraphTriple {
  tripleId: string;
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
  subject: ValidationGraphValue;
  predicate: ValidationGraphValue;
  object: ValidationGraphValue;
}

export interface SubjectValidationGraph {
  subjectValueListId: string;
  subject: ValidationGraphValue;
  triples: ValidationGraphTriple[];
}

export interface ShapeValidationError {
  code: ShapeValidationErrorCode;
  shapeId: string;
  subject: string;
  path?: string;
  message: string;
  expectedNodeKind?: SupportedShaclNodeKind;
  actualNodeKind?: string;
  expectedClass?: string;
  expectedDatatype?: string;
  actualDatatype?: string;
  actualCount?: number;
}

export interface ShapeValidationResult {
  valid: boolean;
  appliedShapeIds: string[];
  errors: ShapeValidationError[];
}

export interface ValidationServiceOptions {
  hasResourceClass?: (
    objectValueListId: string,
    expectedClass: string,
  ) => Promise<boolean>;
}
