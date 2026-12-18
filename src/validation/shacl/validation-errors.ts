import { ServiceUnavailableException } from '@nestjs/common';

/**
 * The `code` of a report result, by the local name of its SHACL constraint component without
 * `ConstraintComponent`. A component that is not listed reports `<name>Violation`, for example
 * `PatternViolation`; `TargetClassMismatch` is the legacy explicit route's own code. The worker
 * receives this map with its source, so it is the one list (docs/api/api-layer.md lists the codes).
 */
export const REPORT_CODES = {
  MinCount: 'MinCountViolation',
  MaxCount: 'MaxCountViolation',
  Class: 'ClassMismatch',
  Datatype: 'DatatypeMismatch',
  NodeKind: 'NodeKindMismatch',
  In: 'InViolation',
} as const;

/**
 * The length of a report's results as JSON, at most: SHACL_MAX_REPORT_RESULTS bounds their number,
 * this their size, since a shape's sh:message and an IRI have no limit of their own.
 */
export const REPORT_MAX_CHARACTERS = 4_000_000;

/** The codes of a `503` of the validation layer. */
export type ValidationUnavailableCode =
  'ValidationEngineFailure' | 'ValidationTimeout' | 'ValidationResourceLimit';

/**
 * Whether the same request can succeed when it is sent again unchanged. None of the three can: the
 * engine's time and memory for a dataset and its shapes do not depend on other requests (a request
 * waits for the worker before its time starts), and an engine failure on the same input fails
 * again. A client changes the request, the shapes or a limit instead. The one exception is a worker
 * that ended without an error, stopped from outside (at shutdown), which the caller marks
 * retryable.
 */
const RETRYABLE: Record<ValidationUnavailableCode, boolean> = {
  ValidationEngineFailure: false,
  ValidationTimeout: false,
  ValidationResourceLimit: false,
};

/** The `503` of the validation layer, always with `code` and `retryable`. */
export function validationUnavailable(
  code: ValidationUnavailableCode,
  message: string,
  retryable = RETRYABLE[code],
): ServiceUnavailableException {
  return new ServiceUnavailableException({ code, message, retryable });
}

/**
 * The fixed message of an engine failure: the engine's own can name paths of the installation; it
 * goes to the log.
 */
export const ENGINE_FAILURE_MESSAGE = 'SHACL validation engine failure';
