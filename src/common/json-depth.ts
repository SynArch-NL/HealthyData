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
 * has depth 0. Walks depth first with one frame per level of the current path, instead of recursion
 * and instead of a list of every container seen, so neither the stack nor the memory it uses grows
 * with the size of the body: at most `limit + 1` frames.
 */
export function nestsDeeperThan(value: unknown, limit: number): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const childrenOf = (node: object): unknown[] =>
    Array.isArray(node) ? node : Object.values(node);
  const path: Array<{ children: unknown[]; index: number }> = [
    { children: childrenOf(value), index: 0 },
  ];
  while (path.length > 0) {
    if (path.length > limit) return true;
    const frame = path[path.length - 1]!;
    if (frame.index === frame.children.length) {
      path.pop();
      continue;
    }
    const child = frame.children[frame.index++];
    if (typeof child === 'object' && child !== null)
      path.push({ children: childrenOf(child), index: 0 });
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
    throw new BadRequestException(
      `Request body is nested too deeply: at most ${MAX_BODY_DEPTH} levels of objects and arrays are allowed`,
    );
  });
}
