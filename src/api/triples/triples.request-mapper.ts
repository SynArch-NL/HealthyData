import { BadRequestException } from '@nestjs/common';

import { toHttpErrorSummary } from '../../common/errors/http-error.util';
import type {
  SubjectTriplePage,
  TripleBatchCreateRequest,
  TripleBatchItemError,
  TripleFilterInput,
  TripleSubjectGraphSearchInput,
} from '../../infrastructure/onedb-triples/triple.types';
import type {
  TripleCreateInput,
  TripleRawDatatype,
  TripleValueInput,
} from '../../domain/triples/triple-values';
import {
  TRIPLE_DEFAULT_INCLUDE_METADATA,
  TRIPLE_DEFAULT_LIMIT,
  TRIPLE_DEFAULT_OFFSET,
  TRIPLE_MAX_LIMIT,
  TRIPLE_MAX_OFFSET,
} from '../../infrastructure/onedb-triples/triple.types';
import { parseLegacyComponent, parseTripleBodyComponent } from './triple-rdf-term';
import { assertStorableText } from './triple-rdf-term-parser';
import { DATABASE_ID_MAX, isDatabaseId } from '../../validation/database-id.validator';
import { booleanFromQueryText } from '../../validation/query-boolean.transform';
import {
  CreateTripleBatchDto,
  CreateTripleDto,
  ExpandedTripleRetrievalQueryDto,
  SubjectGraphSearchDto,
  TripleQueryDto,
} from './triples.contracts';

export function toCreateTripleInput(dto: CreateTripleDto): TripleCreateInput {
  return {
    subject: parseTripleBodyComponent(dto.subject, 'subject'),
    predicate: parseTripleBodyComponent(dto.predicate, 'predicate'),
    object: parseTripleBodyComponent(dto.object, 'object'),
  };
}

/**
 * Refuses an array of a request with more than `max` elements, naming the maximum; `what` names
 * the elements. The maxima are settings, so the DTOs, which hold constants, cannot check them.
 */
export function assertAtMost(
  values: readonly unknown[],
  max: number,
  field: string,
  what: string,
): void {
  if (values.length > max) {
    throw new BadRequestException(`${field} must contain at most ${max} ${what}`);
  }
}

/**
 * The field `name` of a JSON object as sent, which the ValidationPipe may not have validated yet;
 * undefined when `value` is no object.
 */
export function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/**
 * The array in the field `name` of a JSON object as sent, and an empty one when `value` is no
 * object or the field no array, which the ValidationPipe refuses. The maxima count with it, so that
 * `RequestMaximaPipe` can count a body before it is validated (#251).
 */
export function arrayOf(value: unknown, name: string): readonly unknown[] {
  const field = fieldOf(value, name);
  return Array.isArray(field) ? field : [];
}

export function toTripleFilterInput(
  dto: TripleQueryDto,
  limits: { maxOffset: number },
): TripleFilterInput {
  if (dto.cursor !== undefined && dto.offset !== undefined) {
    throw new BadRequestException(
      'cursor and offset cannot be used together; choose one pagination mode',
    );
  }

  const subject = toOptionalQueryValueInput(dto.subjectType, dto.subjectValue, 'subject');
  const predicate = toOptionalQueryValueInput(dto.predicateType, dto.predicateValue, 'predicate');
  const object = toOptionalQueryValueInput(dto.objectType, dto.objectValue, 'object');
  const cursor = resolveCursor(dto.cursor);
  for (const name of ['tripleId', 'subjectId', 'predicateId', 'objectId'] as const) {
    if (dto[name] !== undefined && !isDatabaseId(dto[name])) {
      throw new BadRequestException(
        `${name} must be a positive database id, at most ${DATABASE_ID_MAX}`,
      );
    }
  }

  return {
    ...(dto.tripleId ? { tripleId: dto.tripleId } : {}),
    ...(dto.subjectId ? { subjectValueListId: dto.subjectId } : {}),
    ...(dto.predicateId ? { predicateValueListId: dto.predicateId } : {}),
    ...(dto.objectId ? { objectValueListId: dto.objectId } : {}),
    ...(subject ? { subject } : {}),
    ...(predicate ? { predicate } : {}),
    ...(object ? { object } : {}),
    ...(cursor ? { cursor } : {}),
    includeMetadata: resolveIncludeMetadata(dto.includeMetadata),
    limit: resolveLimit(dto.limit as number | string | undefined),
    offset: resolveOffset(dto.offset as number | string | undefined, limits.maxOffset),
  };
}

/**
 * A page of `GET /triples/subjects/:id` and of its predicate route: `pageSize` triples
 * (`TRIPLE_SUBJECT_PAGE_SIZE`) after the cursor, in ascending `Triple.id`.
 */
export function toSubjectTriplePage(
  dto: ExpandedTripleRetrievalQueryDto,
  pageSize: number,
): SubjectTriplePage {
  const cursor = resolveCursor(dto.cursor);

  return {
    includeMetadata: resolveIncludeMetadata(dto.includeMetadata),
    limit: pageSize,
    ...(cursor ? { cursor } : {}),
  };
}

/**
 * The maxima of a batch: its items (`TRIPLE_BATCH_MAX_ITEMS`), and those of a best-effort batch
 * (`TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS`), which validates each item on its own.
 */
export interface TripleBatchLimits {
  maxItems: number;
  maxBestEffortItems: number;
}

/** Refuses the items of a batch above its maxima; counts them only. */
export function assertBatchMaxima(
  items: readonly unknown[],
  bestEffort: boolean,
  limits: TripleBatchLimits,
): void {
  assertAtMost(items, limits.maxItems, 'items', 'items');
  if (bestEffort) {
    assertAtMost(
      items,
      limits.maxBestEffortItems,
      'items',
      'items in a best-effort batch, which validates each item on its own',
    );
  }
}

export function toCreateTripleBatchInput(
  dto: CreateTripleBatchDto,
  limits: TripleBatchLimits,
): TripleBatchCreateRequest {
  const mode = dto.mode ?? 'all-or-nothing';
  // As TripleService: every mode but all-or-nothing writes each item on its own.
  assertBatchMaxima(dto.items, mode !== 'all-or-nothing', limits);

  return {
    mode,
    includeItems: dto.includeItems ?? true,
    items: dto.items.map((item) => {
      try {
        return { input: toCreateTripleInput(item) };
      } catch (error: unknown) {
        return { error: toTripleBatchItemError(error) };
      }
    }),
  };
}

/**
 * The maxima of `POST /triples/transaction`: its inserts (`TRIPLE_TRANSACTION_MAX_INSERTS`) and its
 * deletions (`TRIPLE_TRANSACTION_MAX_DELETES`).
 */
export interface TripleTransactionLimits {
  maxInserts: number;
  maxDeletes: number;
}

/** Refuses the inserts and deletions of a transaction above their maxima; counts them only. */
export function assertTransactionMaxima(
  insert: readonly unknown[],
  deleteTripleIds: readonly unknown[],
  limits: TripleTransactionLimits,
): void {
  assertAtMost(insert, limits.maxInserts, 'insert', 'triples');
  assertAtMost(deleteTripleIds, limits.maxDeletes, 'deleteTripleIds', 'IDs');
}

/**
 * The maxima of a subject graph search: patterns (`TRIPLE_SEARCH_MAX_PATTERNS`), and objects over
 * all patterns (`TRIPLE_SEARCH_MAX_OBJECTS`).
 */
export interface SubjectGraphSearchLimits {
  maxPatterns: number;
  maxObjects: number;
}

/**
 * Refuses the patterns of a search above their maxima, every pattern and object as sent; counts
 * them only, and reads the objects of at most `maxPatterns` patterns.
 */
export function assertSearchMaxima(
  patterns: readonly unknown[],
  limits: SubjectGraphSearchLimits,
): void {
  assertAtMost(patterns, limits.maxPatterns, 'patterns', 'patterns');
  if (
    patterns.reduce<number>((total, pattern) => total + arrayOf(pattern, 'objects').length, 0) >
    limits.maxObjects
  ) {
    throw new BadRequestException(
      `the patterns must contain at most ${limits.maxObjects} objects together`,
    );
  }
}

export function toSubjectGraphSearchInput(
  dto: SubjectGraphSearchDto,
  limits: SubjectGraphSearchLimits,
): TripleSubjectGraphSearchInput {
  // Counted before any term is parsed or looked up. RequestMaximaPipe has counted them before the
  // ValidationPipe; this check stays for a caller without the pipes.
  assertSearchMaxima(dto.patterns, limits);
  const cursor = resolveCursor(dto.cursor);

  return {
    patterns: dto.patterns.map((pattern) => ({
      predicate: parseTripleBodyComponent(pattern.predicate, 'predicate'),
      objects: pattern.objects.map((object) => parseTripleBodyComponent(object, 'object')),
    })),
    ...(cursor ? { cursor } : {}),
    includeMetadata: resolveIncludeMetadata(dto.includeMetadata),
    // The ValidationPipe checks the DTO limit first; this check stays for null, which @IsOptional()
    // lets through, and for a caller without the pipe. A JSON body may carry any value, so the
    // limit is passed on unnarrowed.
    limit: resolveLimit(dto.limit as unknown),
  };
}

function resolveCursor(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isDatabaseId(value)) {
    throw new BadRequestException(
      `cursor must be a positive database id, at most ${DATABASE_ID_MAX}`,
    );
  }

  return value;
}

/**
 * `includeMetadata` of every route that reads triples, with one default (#130). The DTOs refuse any
 * other value first; this check stays for null, which `@IsOptional()` lets through and which gives
 * the default, and for a caller without the pipe.
 */
function resolveIncludeMetadata(value: unknown): boolean {
  if (value === undefined || value === null) {
    return TRIPLE_DEFAULT_INCLUDE_METADATA;
  }

  const parsedValue = booleanFromQueryText(value);
  if (typeof parsedValue !== 'boolean') {
    throw new BadRequestException('includeMetadata must be a boolean value');
  }

  return parsedValue;
}

function toOptionalQueryValueInput(
  type: TripleRawDatatype | undefined,
  value: string | undefined,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput | undefined {
  if (type === undefined && value === undefined) {
    return undefined;
  }

  if (type === undefined || value === undefined) {
    throw new BadRequestException(
      `${fieldName}Type and ${fieldName}Value must be provided together for semantic filtering`,
    );
  }

  assertStorableText(value, `${fieldName}Value`);
  // The value of a filter is parsed as the legacy style of a body parses it (#140).
  return parseLegacyComponent(type, value, `${fieldName}Value`);
}

function resolveLimit(value: unknown): number {
  // A JSON body may send null for an optional field; like a missing limit, it gives the default
  // page.
  if (value === undefined || value === null) {
    return TRIPLE_DEFAULT_LIMIT;
  }

  const parsedValue = parseQueryInteger(value, 'limit');

  if (parsedValue < 1 || parsedValue > TRIPLE_MAX_LIMIT) {
    throw new BadRequestException(`limit must be an integer between 1 and ${TRIPLE_MAX_LIMIT}`);
  }

  return parsedValue;
}

function resolveOffset(value: number | string | undefined, maxOffset: number): number {
  if (value === undefined) {
    return TRIPLE_DEFAULT_OFFSET;
  }

  const parsedValue = parseQueryInteger(value, 'offset');

  // parseInt rounds a string above the bound, so the comparison also catches the rounded value.
  if (parsedValue < 0 || parsedValue > Math.min(maxOffset, TRIPLE_MAX_OFFSET)) {
    throw new BadRequestException(
      `offset must be an integer between 0 and ${Math.min(maxOffset, TRIPLE_MAX_OFFSET)}; page deeper with cursor`,
    );
  }

  return parsedValue;
}

function parseQueryInteger(value: unknown, fieldName: 'limit' | 'offset'): number {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new BadRequestException(`${fieldName} must be an integer`);
    }

    return value;
  }

  if (typeof value !== 'string') {
    throw new BadRequestException(`${fieldName} must be an integer`);
  }

  // Decimal digits only, as the DTO takes them (#187): no spaces, sign, exponent, prefix or
  // fraction.
  if (!/^\d+$/.test(value)) {
    throw new BadRequestException(`${fieldName} must be an integer`);
  }

  return Number.parseInt(value, 10);
}

function toTripleBatchItemError(error: unknown): TripleBatchItemError {
  return toHttpErrorSummary(error, 'Unexpected batch mapping error');
}
