import { BadRequestException } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';

import { logRefusedRequest } from './filters/all-exceptions.filter';

/**
 * The deepest nesting of objects and arrays that a request body may have. HD's deepest body, an
 * explicit shape whose property has an `in` list, nests six levels. The validation of a body
 * (class-transformer and class-validator) recurses once per level and runs out of stack near ten
 * thousand levels, which answered 500 (#171).
 */
export const MAX_BODY_DEPTH = 32;

/** The code of the refusal in the log line, as Fastify's own refusals name theirs. */
export const BODY_TOO_DEEP_CODE = 'HD_BODY_TOO_DEEP';

/**
 * Whether `value` nests objects and arrays more than `limit` levels deep; a value that is neither
 * has depth 0. Walks with a work list instead of recursion, so the depth it checks cannot exhaust
 * the stack.
 */
export function nestsDeeperThan(value: unknown, limit: number): boolean {
  const work: Array<{ node: object; depth: number }> = [];
  if (typeof value === 'object' && value !== null) work.push({ node: value, depth: 1 });
  for (let next = work.pop(); next; next = work.pop()) {
    if (next.depth > limit) return true;
    for (const child of Array.isArray(next.node) ? next.node : Object.values(next.node)) {
      if (typeof child === 'object' && child !== null) work.push({ node: child, depth: next.depth + 1 });
    }
  }
  return false;
}

/**
 * Refuses a request body nested deeper than MAX_BODY_DEPTH with 400, after Fastify has parsed it and
 * before any route handler, guard or pipe sees it: the global ValidationPipe walks a body
 * recursively. The refusal is the caller's error, logged as a warning with its code.
 */
export function limitBodyDepth(fastify: FastifyInstance): void {
  fastify.addHook('preValidation', async (request) => {
    if (!nestsDeeperThan(request.body, MAX_BODY_DEPTH)) return;
    logRefusedRequest(request, 400, { code: BODY_TOO_DEEP_CODE });
    throw new BadRequestException(`Request body is nested too deeply: at most ${MAX_BODY_DEPTH} levels of objects and arrays are allowed`);
  });
}
