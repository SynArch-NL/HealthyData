import { HttpException, Logger } from '@nestjs/common';

import { boundedText, escapeLogText, stackForLog } from '../log-text';

const unexpectedErrorLogger = new Logger('BatchItem');

export interface HttpErrorSummary {
  statusCode: number;
  message: string;
}

export function resolveHttpExceptionMessage(exception: HttpException): string {
  const response = exception.getResponse();

  if (typeof response === 'string') {
    return response;
  }

  if (typeof response === 'object' && response !== null && 'message' in response) {
    const message = (response as { message?: unknown }).message;

    if (Array.isArray(message)) {
      return message
        .filter((value): value is string => typeof value === 'string')
        .join('; ');
    }

    if (typeof message === 'string') {
      return message;
    }
  }

  return exception.message;
}

export function toHttpErrorSummary(
  error: unknown,
  fallbackMessage: string,
): HttpErrorSummary {
  if (error instanceof HttpException) {
    return {
      statusCode: error.getStatus(),
      message: resolveHttpExceptionMessage(error),
    };
  }

  // An unexpected error is HD's, not the caller's: its text stays in the log, as the exception
  // filter does for a whole request, and the item gets the fixed message.
  unexpectedErrorLogger.error(`${fallbackMessage}: ${escapeLogText(boundedText(error instanceof Error ? error.message : String(error)))}`, stackForLog(error));
  return {
    statusCode: 500,
    message: fallbackMessage,
  };
}

export function toHttpExceptionFromSummary(summary: HttpErrorSummary): HttpException {
  return new HttpException(summary.message, summary.statusCode);
}
