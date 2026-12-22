import { BadRequestException } from '@nestjs/common';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { logRefusedRequest } from './filters/all-exceptions.filter';

/**
 * The deepest nesting of objects and arrays that a request body may have. HD's deepest body, an
 * explicit shape whose property has an `in` list, nests six levels. The validation of a body
 * (class-transformer and class-validator) recurses once per level and runs out of stack near ten
 * thousand levels, which answered 500 (#171).
 */
export const MAX_BODY_DEPTH = 32;

/**
 * The most members that an object of a request body may have. HD's widest, a property of a JSON
 * shape, has seven; the validation of a body refuses a member that its class does not declare.
 */
export const MAX_OBJECT_MEMBERS = 32;

/** The limits of a JSON body that `exceededJsonLimit` checks. */
export interface JsonBodyLimits {
  /** The most levels of objects and arrays. */
  depth: number;
  /** The most values: objects, arrays, strings, numbers, booleans and nulls, each counted once. */
  values: number;
  /** The most of those values that are objects or arrays. */
  containers: number;
  /** The most members of one object. */
  members: number;
}

/** A limit of `JsonBodyLimits`. */
export type JsonBodyLimit = keyof JsonBodyLimits;

/** The codes of the refusals in the log line, as Fastify's own refusals name theirs. */
export const BODY_LIMIT_CODES: Readonly<Record<JsonBodyLimit, string>> = {
  depth: 'HD_BODY_TOO_DEEP',
  values: 'HD_BODY_TOO_MANY_VALUES',
  containers: 'HD_BODY_TOO_MANY_CONTAINERS',
  members: 'HD_BODY_TOO_MANY_MEMBERS',
};

/**
 * The first limit that `value` exceeds as the walk meets it, and undefined when it exceeds none:
 * nesting objects and arrays more than `depth` levels deep (a value that is neither has depth 0),
 * holding more than `values` values or more than `containers` objects and arrays, the value itself
 * included, or an object of more than `members` members. Walks depth first with one frame per
 * level of the current path, instead of recursion and instead of a list of every container seen,
 * so neither the stack nor the memory it uses grows with the size of the body: at most `depth`
 * frames. It stops at the first value past a limit.
 */
export function exceededJsonLimit(
  value: unknown,
  limits: JsonBodyLimits,
): JsonBodyLimit | undefined {
  let values = 1;
  if (values > limits.values) return 'values';
  if (typeof value !== 'object' || value === null) return undefined;
  let containers = 0;
  const path: Array<{ children: unknown[]; index: number }> = [];
  const open = (node: object): JsonBodyLimit | undefined => {
    containers += 1;
    if (containers > limits.containers) return 'containers';
    if (path.length >= limits.depth) return 'depth';
    const children = Array.isArray(node) ? node : Object.values(node);
    if (!Array.isArray(node) && children.length > limits.members) return 'members';
    path.push({ children, index: 0 });
    return undefined;
  };
  let exceeded = open(value);
  while (exceeded === undefined && path.length > 0) {
    const frame = path[path.length - 1]!;
    if (frame.index === frame.children.length) {
      path.pop();
      continue;
    }
    const child = frame.children[frame.index++];
    values += 1;
    if (values > limits.values) return 'values';
    if (typeof child === 'object' && child !== null) exceeded = open(child);
  }
  return exceeded;
}

/** The message of the refusal of a body past `limit`. */
function refusal(limit: JsonBodyLimit, limits: JsonBodyLimits): string {
  switch (limit) {
    case 'depth':
      return `Request body is nested too deeply: at most ${limits.depth} levels of objects and arrays are allowed`;
    case 'values':
      return `Request body has too many values: at most ${limits.values} JSON values are allowed`;
    case 'containers':
      return `Request body has too many objects and arrays: at most ${limits.containers} are allowed`;
    case 'members':
      return `Request body has an object with too many members: at most ${limits.members} members are allowed`;
  }
}

/**
 * Refuses with 400 a request body nested deeper than MAX_BODY_DEPTH, one with more JSON values or
 * more objects and arrays than `mostOf` gives for its request, and one with an object of more than
 * MAX_OBJECT_MEMBERS members, after Fastify has parsed it and before any route handler, guard or
 * pipe sees it: the global ValidationPipe walks a body recursively, and its work grows with the
 * values of the body. With `mostOf` the values of the largest body that the route of the request
 * takes by HD's settings (`bodyValuesByRoute`), the validation of a body costs work in proportion
 * to what its route takes. The refusal is the caller's error, logged as a warning with its code.
 */
export function limitJsonBodies(
  fastify: FastifyInstance,
  mostOf: (request: FastifyRequest) => Pick<JsonBodyLimits, 'values' | 'containers'>,
): void {
  fastify.addHook('preValidation', async (request) => {
    const most = mostOf(request);
    const limits: JsonBodyLimits = {
      depth: MAX_BODY_DEPTH,
      values: most.values,
      containers: most.containers,
      members: MAX_OBJECT_MEMBERS,
    };
    const exceeded = exceededJsonLimit(request.body, limits);
    if (exceeded === undefined) return;
    logRefusedRequest(request, 400, { code: BODY_LIMIT_CODES[exceeded] });
    throw new BadRequestException(refusal(exceeded, limits));
  });
}
