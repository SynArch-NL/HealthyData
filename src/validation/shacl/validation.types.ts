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
  | 'InViolation'
  | `${string}Violation`;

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
  focusNode?: string;
  sourceShape?: string;
  constraintComponent?: string;
  severity?: string;
  details?: ShapeValidationError[];
}

export interface ShapeValidationResult {
  valid: boolean;
  appliedShapeIds: string[];
  errors: ShapeValidationError[];
  warnings?: ShapeValidationError[];
  conforms?: boolean;
  /** Set when the report was cut at SHACL_MAX_REPORT_RESULTS; valid and conforms count every result. */
  truncated?: true;
  shapeTriples?: import('./core-dataset').CoreTriple[];
}

export interface ValidationServiceOptions {
  hasResourceClass?: (
    objectValueListId: string,
    expectedClass: string,
  ) => Promise<boolean>;
}
