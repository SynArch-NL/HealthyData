import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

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
  truncated?: true;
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
      // A refused request whose error is not a FastifyError (those arrive as an HttpException since
      // NestJS 11 and are logged by logRefusedRequests): the caller's error, not HD's. Its message
      // can quote a header the caller chose, so the line names only its code.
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
  // Fastify's own text has no full stop; HD has always answered with this one.
  if (statusCode === HttpStatus.PAYLOAD_TOO_LARGE) {
    return 'Request body is too large.';
  }

  if (exception instanceof HttpException) {
    return resolveHttpExceptionMessage(exception);
  }

  return 'Internal server error';
}

/**
 * Logs a request that Fastify refused before HD's handler: an unsupported media type, an empty or
 * invalid JSON body, a wrong `Content-Length`, a body above the limit. Since NestJS 11 such an error
 * reaches the filter as an `HttpException` with Fastify's message and without its code, so the
 * line is written here, where Fastify still hands over its own error. Like Nest, only a
 * `FastifyError` counts, so no request is logged twice. The line names the code, not the message.
 */
export function logRefusedRequests(fastify: FastifyInstance): void {
  fastify.addHook('onError', async (request, _reply, error) => {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (error instanceof Error && error.name === 'FastifyError' && typeof statusCode === 'number'
      && statusCode >= HttpStatus.BAD_REQUEST && statusCode < HttpStatus.INTERNAL_SERVER_ERROR) {
      logRefusedRequest(request, statusCode, error);
    }
  });
}

const refusedRequestLogger = new Logger(AllExceptionsFilter.name);

/** The warning line of a request that Fastify refused before HD's handler; it names the error code only. */
export function logRefusedRequest(request: FastifyRequest, statusCode: number, error: unknown): void {
  refusedRequestLogger.warn(`Refused request ${statusCode} on ${request.method} ${routeForLog(request)}: ${errorCode(error)}`);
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
): Pick<ErrorPayload, 'errors' | 'appliedShapeIds' | 'truncated' | 'code' | 'retryable'> {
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
    truncated?: unknown;
    code?: unknown;
    retryable?: unknown;
  };

  return {
    ...(payload.errors !== undefined ? { errors: payload.errors } : {}),
    ...(payload.appliedShapeIds !== undefined
      ? { appliedShapeIds: payload.appliedShapeIds }
      : {}),
    // A validation report that was cut at SHACL_MAX_REPORT_RESULTS.
    ...(payload.truncated === true ? { truncated: true as const } : {}),
    // Machine-readable reason of an exception, such as ValidationResourceLimit or ValidationTimeout.
    ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
    ...(typeof payload.retryable === 'boolean' ? { retryable: payload.retryable } : {}),
  };
}
