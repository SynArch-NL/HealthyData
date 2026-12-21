import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

import { ErrorResponseDto } from '../common/errors/error-response.dto';

/** The error statuses an operation lists beside the `401` and `403` of `@RequireScopes`. */
export type ErrorStatus = 400 | 404 | 409 | 413 | 415 | 503;

/**
 * The error statuses that an operation can answer, each with its description and the error payload
 * (`ErrorResponseDto`). `tests/auth/openapi-security.spec.ts` holds the statuses of every
 * operation, so a new route fails it until its statuses are listed there.
 */
export function ApiErrorResponses(descriptions: Partial<Record<ErrorStatus, string>>) {
  return applyDecorators(
    ...Object.entries(descriptions).map(([status, description]) =>
      ApiResponse({ status: Number(status), description, type: ErrorResponseDto }),
    ),
  );
}

/**
 * Fastify parses the body of every `POST` before HD's handler, also of a route that reads none, and
 * refuses these two (`GET` bodies are not parsed).
 */
export const BODY_REFUSALS = {
  413: 'The request body is above HTTP_BODY_LIMIT_BYTES (message `Request body is too large.`).',
  415: 'The request body has a media type that HD does not parse: a Content-Type other than application/json, text/plain or application/x-www-form-urlencoded.',
} as const;

/** The `400` that every protected route can answer, before its handler. */
export const INVALID_ON_BEHALF_OF = 'an invalid x-on-behalf-of header';

/** The `503` of a route that uses the database. */
export const DATABASE_UNAVAILABLE =
  'A limit on waiting was exceeded (code DatabaseUnavailable or LockTimeout, retryable true; StatementTimeout, retryable false), or the connection to PostgreSQL was lost (message `Database connection lost`, without a code).';

/** The `503` of a route that validates: the validation layer's, and those of the database. */
export const VALIDATION_UNAVAILABLE = `Validation could not complete (code ValidationTimeout, ValidationResourceLimit, ValidationWorkLimit or ValidationEngineFailure, with retryable), or: ${DATABASE_UNAVAILABLE}`;

/**
 * The `503` of a route that writes, and what it means for its transaction. A route that reads the
 * written triples after the commit says so beside it.
 */
export const WRITE_UNAVAILABLE = `${VALIDATION_UNAVAILABLE} A transaction that answers 503 is rolled back, unless the connection ended during its COMMIT, which the client cannot tell.`;
