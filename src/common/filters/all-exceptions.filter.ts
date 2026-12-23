import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  asHttpError,
  resolveErrorDetails,
  resolveHttpExceptionMessage,
} from '../errors/http-error.util';
import { boundedText, escapeLogText, routeForLog, stackForLog } from '../log-text';

/** The payload, as `ErrorResponseDto` declares it for the OpenAPI document. */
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
  index?: number;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(caught: unknown, host: ArgumentsHost): void {
    const exception = asHttpError(caught);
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
      } else if (refusedByTheAdapter(exception.cause)) {
        // Since NestJS 12 the adapter also hands over a request that the client aborted as an
        // HttpException, with the error of the request as its cause and without a FastifyError,
        // which logRefusedRequests would log. The line names the code of the cause only.
        logRefusedRequest(request, statusCode, exception.cause);
      }
    } else if (statusCode < HttpStatus.INTERNAL_SERVER_ERROR) {
      // A refused request whose error is no HttpException: the caller's error, not HD's. A
      // FastifyError and an aborted request arrive as an HttpException since NestJS 11 and 12, and
      // are logged above or by logRefusedRequests. Its message can quote a header the caller chose,
      // so the line names only its code.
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
 * invalid JSON body, a wrong `Content-Length`, a body above the limit. Since NestJS 11 such an
 * error reaches the filter as an `HttpException` with Fastify's message and without its code, so
 * the line is written here, where Fastify still hands over its own error. Like Nest, only a
 * `FastifyError` counts, so no request is logged twice. The line names the code, not the message.
 */
export function logRefusedRequests(fastify: FastifyInstance): void {
  fastify.addHook('onError', async (request, _reply, error) => {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (
      error instanceof Error &&
      error.name === 'FastifyError' &&
      typeof statusCode === 'number' &&
      statusCode >= HttpStatus.BAD_REQUEST &&
      statusCode < HttpStatus.INTERNAL_SERVER_ERROR
    ) {
      logRefusedRequest(request, statusCode, error);
    }
  });
}

/**
 * Whether the cause of a 4xx `HttpException` is an error of the request that the adapter mapped,
 * such as a request that the client aborted: an error with a status of its own, and no
 * `FastifyError`, which `logRefusedRequests` logs.
 */
function refusedByTheAdapter(cause: unknown): cause is Error {
  return (
    cause instanceof Error &&
    cause.name !== 'FastifyError' &&
    typeof (cause as { statusCode?: unknown }).statusCode === 'number'
  );
}

const refusedRequestLogger = new Logger(AllExceptionsFilter.name);

/**
 * The warning line of a request that Fastify refused before HD's handler; it names the error code
 * only.
 */
export function logRefusedRequest(
  request: FastifyRequest,
  statusCode: number,
  error: unknown,
): void {
  refusedRequestLogger.warn(
    `Refused request ${statusCode} on ${request.method} ${routeForLog(request)}: ${errorCode(error)}`,
  );
}

/**
 * The error code of a refused request, such as `FST_ERR_CTP_INVALID_MEDIA_TYPE`, when it has a
 * plain one.
 */
function errorCode(exception: unknown): string {
  const code =
    typeof exception === 'object' && exception !== null
      ? (exception as { code?: unknown }).code
      : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'no error code';
}

/** The status the filter answers for an exception; the audit line records the same. */
export function resolveStatusCode(caught: unknown): number {
  const exception = asHttpError(caught);
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }

  const statusCode =
    typeof exception === 'object' && exception !== null
      ? (exception as { statusCode?: unknown }).statusCode
      : undefined;

  return typeof statusCode === 'number' &&
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode < 600
    ? statusCode
    : HttpStatus.INTERNAL_SERVER_ERROR;
}
