import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { resolveHttpExceptionMessage } from '../errors/http-error.util';
import { boundedText, escapeLogText, routeForLog, stackForLog } from '../log-text';

interface ErrorPayload {
  statusCode: number;
  message: string;
  method: string;
  path: string;
  timestamp: string;
  errors?: unknown;
  appliedShapeIds?: unknown;
  code?: string;
  retryable?: boolean;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<FastifyReply>();
    const request = http.getRequest<FastifyRequest>();
    const statusCode = resolveStatusCode(exception);
    const message = resolveErrorMessage(exception, statusCode);
    // The route pattern, not the URL, which can carry data values and is the caller's text.
    const route = routeForLog(request);

    if (exception instanceof HttpException) {
      if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
        this.logger.warn(
          `Handled HTTP exception ${statusCode} on ${request.method} ${route}: ${escapeLogText(boundedText(message))}`,
        );
      }
    } else if (statusCode < HttpStatus.INTERNAL_SERVER_ERROR) {
      // A request Fastify refused before HD's handler (an empty JSON body, a wrong Content-Length,
      // one above the limit, an unsupported media type): the caller's error, not HD's. Its message
      // can quote a header the caller chose, so the line names only its code. Invalid JSON is not
      // among them: Nest turns it into a BadRequestException, a 400 that is not logged.
      this.logger.warn(
        `Refused request ${statusCode} on ${request.method} ${route}: ${errorCode(exception)}`,
      );
    } else {
      this.logger.error(
        `Unhandled exception on ${request.method} ${route}: ${message}`,
        stackForLog(exception),
      );
    }

    const payload: ErrorPayload = {
      statusCode,
      message,
      method: request.method,
      path: request.url,
      timestamp: new Date().toISOString(),
      ...resolveErrorDetails(exception),
    };

    response.status(statusCode).send(payload);
  }
}

function resolveErrorMessage(exception: unknown, statusCode: number): string {
  if (exception instanceof HttpException) {
    return resolveHttpExceptionMessage(exception);
  }

  if (statusCode === HttpStatus.PAYLOAD_TOO_LARGE) {
    return 'Request body is too large.';
  }

  return 'Internal server error';
}

/** The error code of a refused request, such as `FST_ERR_CTP_INVALID_MEDIA_TYPE`, when it has a plain one. */
function errorCode(exception: unknown): string {
  const code = typeof exception === 'object' && exception !== null ? (exception as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'no error code';
}

/** The status the filter answers for an exception; the audit line records the same. */
export function resolveStatusCode(exception: unknown): number {
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }

  const statusCode = typeof exception === 'object' && exception !== null
    ? (exception as { statusCode?: unknown }).statusCode
    : undefined;

  return typeof statusCode === 'number' && Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600
    ? statusCode
    : HttpStatus.INTERNAL_SERVER_ERROR;
}

function resolveErrorDetails(
  exception: unknown,
): Pick<ErrorPayload, 'errors' | 'appliedShapeIds' | 'code' | 'retryable'> {
  if (!(exception instanceof HttpException)) {
    return {};
  }

  const response = exception.getResponse();

  if (typeof response !== 'object' || response === null) {
    return {};
  }

  const payload = response as {
    errors?: unknown;
    appliedShapeIds?: unknown;
    code?: unknown;
    retryable?: unknown;
  };

  return {
    ...(payload.errors !== undefined ? { errors: payload.errors } : {}),
    ...(payload.appliedShapeIds !== undefined
      ? { appliedShapeIds: payload.appliedShapeIds }
      : {}),
    // Machine-readable reason of an exception, such as ValidationResourceLimit or ValidationTimeout.
    ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
    ...(typeof payload.retryable === 'boolean' ? { retryable: payload.retryable } : {}),
  };
}
