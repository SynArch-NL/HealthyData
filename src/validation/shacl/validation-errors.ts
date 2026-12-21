import { ServiceUnavailableException } from '@nestjs/common';

/** The codes of a `503` of the validation layer. */
export type ValidationUnavailableCode =
  | 'ValidationEngineFailure'
  | 'ValidationTimeout'
  | 'ValidationResourceLimit'
  | 'ValidationWorkLimit';

/**
 * Whether the same request can succeed when it is sent again unchanged. None of the four can: the
 * engine's time, memory and work for a dataset and its shapes do not depend on other requests (a
 * request waits for the worker before its time starts), and an engine failure on the same input
 * fails again. A client changes the request, the shapes or a limit instead. The one exception is a
 * worker that ended without an error, stopped from outside (at shutdown), which the caller marks
 * retryable.
 */
const RETRYABLE: Record<ValidationUnavailableCode, boolean> = {
  ValidationEngineFailure: false,
  ValidationTimeout: false,
  ValidationResourceLimit: false,
  ValidationWorkLimit: false,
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
