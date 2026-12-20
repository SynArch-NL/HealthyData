import { BadRequestException, HttpException, Logger } from '@nestjs/common';

import { InvalidValueError } from '../../domain/invalid-value.error';
import { boundedText, escapeLogText, stackForLog } from '../log-text';
import { errorMessage } from './error-message';

const unexpectedErrorLogger = new Logger('BatchItem');

/**
 * The fields of an error response beside its status and message: a validation report, the reason
 * of a `503`, and the item of an all-or-nothing batch that failed (`ErrorResponseDto`).
 */
export interface HttpErrorDetails {
  errors?: unknown;
  appliedShapeIds?: unknown;
  truncated?: true;
  code?: string;
  retryable?: boolean;
  index?: number;
}

export interface HttpErrorSummary extends HttpErrorDetails {
  statusCode: number;
  message: string;
}

/**
 * An error as HD answers it: the domain's refusal of a value (`InvalidValueError`) is the caller's
 * error, a `400` with its message, as the HTTP layer would have thrown it; anything else is
 * returned as it is. Code that tells the caller's errors from HD's by `HttpException` asks this
 * first.
 */
export function asHttpError(error: unknown): unknown {
  return error instanceof InvalidValueError ? new BadRequestException(error.message) : error;
}

/** The details of an `HttpException`, as both a whole response and a batch item carry them. */
export function resolveErrorDetails(exception: unknown): HttpErrorDetails {
  if (!(exception instanceof HttpException)) return {};
  const response = exception.getResponse();
  if (typeof response !== 'object' || response === null) return {};
  const payload = response as {
    errors?: unknown;
    appliedShapeIds?: unknown;
    truncated?: unknown;
    code?: unknown;
    retryable?: unknown;
    index?: unknown;
  };
  return {
    ...(payload.errors !== undefined ? { errors: payload.errors } : {}),
    ...(payload.appliedShapeIds !== undefined ? { appliedShapeIds: payload.appliedShapeIds } : {}),
    // A validation report that was cut at SHACL_MAX_REPORT_RESULTS.
    ...(payload.truncated === true ? { truncated: true as const } : {}),
    // Machine-readable reason of an exception, such as ValidationResourceLimit or
    // ValidationTimeout.
    ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
    ...(typeof payload.retryable === 'boolean' ? { retryable: payload.retryable } : {}),
    // The position of the item that failed an all-or-nothing batch.
    ...(Number.isSafeInteger(payload.index) ? { index: payload.index as number } : {}),
  };
}

export function resolveHttpExceptionMessage(exception: HttpException): string {
  const response = exception.getResponse();

  if (typeof response === 'string') {
    return response;
  }

  if (typeof response === 'object' && response !== null && 'message' in response) {
    const message = (response as { message?: unknown }).message;

    if (Array.isArray(message)) {
      return message.filter((value): value is string => typeof value === 'string').join('; ');
    }

    if (typeof message === 'string') {
      return message;
    }
  }

  return exception.message;
}

export function toHttpErrorSummary(caught: unknown, fallbackMessage: string): HttpErrorSummary {
  const error = asHttpError(caught);
  if (error instanceof HttpException) {
    return {
      statusCode: error.getStatus(),
      message: resolveHttpExceptionMessage(error),
      ...resolveErrorDetails(error),
    };
  }

  // An unexpected error is HD's, not the caller's: its text stays in the log, as the exception
  // filter does for a whole request, and the item gets the fixed message.
  unexpectedErrorLogger.error(
    `${fallbackMessage}: ${escapeLogText(boundedText(errorMessage(error)))}`,
    stackForLog(error),
  );
  return {
    statusCode: 500,
    message: fallbackMessage,
  };
}

export function toHttpExceptionFromSummary(summary: HttpErrorSummary): HttpException {
  const { statusCode, message, ...details } = summary;
  return new HttpException(
    Object.keys(details).length ? { message, ...details } : message,
    statusCode,
  );
}
