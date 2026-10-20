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

    if (exception instanceof HttpException) {
      if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
        this.logger.warn(
          `Handled HTTP exception ${statusCode} on ${request.method} ${request.url}: ${message}`,
        );
      }
    } else {
      const stack = exception instanceof Error ? exception.stack : undefined;

      this.logger.error(
        `Unhandled exception on ${request.method} ${request.url}: ${message}`,
        stack,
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
