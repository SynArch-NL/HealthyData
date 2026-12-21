import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';

/**
 * The body of every error that HD answers itself: the exception filter's, the `401` of the
 * pre-parsing authentication and the answer to a path the router refused. Each operation of the
 * OpenAPI document lists its error statuses with this schema. A field added to the payload is
 * declared here (`tests/auth/openapi-security.spec.ts`).
 */
export class ErrorResponseDto {
  @ApiProperty({ type: 'integer', description: 'The HTTP status of the response.', example: 400 })
  statusCode!: number;

  @ApiProperty({
    description:
      "A text for people; its wording may change. The ValidationPipe's messages, each naming its field, are joined with '; '. A request that Fastify refused before HD's handler (a body that is not valid JSON, an unsupported media type) gets Fastify's fixed text, never text the caller sent, and a 413 `Request body is too large.`",
    example: 'limit must not be greater than 1000',
  })
  message!: string;

  @ApiProperty({ description: 'The method of the request.', example: 'GET' })
  method!: string;

  @ApiProperty({
    description: 'The URL of the request as it was sent: its path and its query.',
    example: '/triples?limit=5000',
  })
  path!: string;

  @ApiProperty({
    format: 'date-time',
    description: 'When HD answered, in ISO 8601 (UTC).',
    example: '2026-12-20T09:30:00.000Z',
  })
  timestamp!: string;

  @ApiPropertyOptional({
    description:
      'The machine-readable reason of an error that has one: InvalidShapesGraph (400); ValidationTimeout, ValidationResourceLimit, ValidationWorkLimit, ValidationEngineFailure, DatabaseUnavailable, LockTimeout and StatementTimeout (503). docs/api/api-layer.md, "Error handling", lists what each means.',
    example: 'LockTimeout',
  })
  code?: string;

  @ApiPropertyOptional({
    description:
      'Set with code on a 503: whether the same request can succeed when it is sent again, as after DatabaseUnavailable and LockTimeout.',
  })
  retryable?: boolean;

  @ApiPropertyOptional({
    type: 'array',
    items: { $ref: getSchemaPath('ValidationErrorDto') },
    description:
      'On the 400 of a write that violates a shape (message `SHACL validation failed`): the results with severity Violation, as the errors of a validation report.',
  })
  errors?: unknown[];

  @ApiPropertyOptional({
    type: [String],
    description: 'With errors: the shapes that had a target, as in a validation report.',
  })
  appliedShapeIds?: string[];

  @ApiPropertyOptional({
    enum: [true],
    description:
      'With errors: present and true when the report was cut at SHACL_MAX_REPORT_RESULTS results or at its size limit, as in a validation report.',
  })
  truncated?: true;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    description:
      "On the 400 of an all-or-nothing POST /triples/batch with an item that passes the request's schema check and then fails before anything is written (an invalid value or term, or a triple that may not be written): the 0-based position of that item in the request's items, as the index of an item of a best-effort batch. The message is that item's. A request that the schema check refuses has no index: its message names the item by its path (items.<n>.…). A SHACL violation is a verdict on the whole batch and has no index. An unexpected error of HD while it maps an item answers 500 (Unexpected batch mapping error) with that item's index as well.",
    example: 2,
  })
  index?: number;
}
