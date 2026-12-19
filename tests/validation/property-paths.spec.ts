import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import type { ShapeValidationResult } from '../../src/validation/shacl/validation.types';
import { parseEnv } from '../../src/validation/env.schema';

// shacl-engine evaluates only flat property paths; HD accepts those and refuses the rest, rather than
// let a constraint on a path the engine cannot follow go unchecked (#116, ADR 0006). Each path form of
// SHACL Core is checked here: a supported form must give the values that SHACL defines, an unsupported
// one is refused as an invalid shapes graph.

const EX = 'https://paths.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function dataset(turtle: string): CoreTriple[] {
  const term = (value: Term) =>
    value.termType === 'Literal'
      ? { type: 'literal' as const, value: value.value, datatype: value.datatype.value }
      : {
          type: 'iri' as const,
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({
    id: String(index + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

/** A small graph with forward and backward links, a cycle, and nodes reached in several ways. */
const DATA =
  'ex:x ex:p ex:a; ex:q ex:b. ex:a ex:p ex:c; ex:q ex:d. ex:y ex:p ex:x. ex:c ex:r ex:e. ex:b ex:r ex:f. ex:d ex:p ex:x. ex:b ex:p ex:g.';
const edges = new Parser()
  .parse(prefixes + DATA)
  .map((q) => [q.subject.value, q.predicate.value, q.object.value] as const);

/** A SHACL path in a small form the reference evaluator reads. */
type Path =
  | string
  | { inverse: Path }
  | { sequence: Path[] }
  | { alternative: Path[] }
  | { zeroOrOne: Path }
  | { zeroOrMore: Path }
  | { oneOrMore: Path };

/** The values of a path from a node, as SHACL 2.3.1 defines them. */
function values(path: Path, from: ReadonlySet<string>): Set<string> {
  if (typeof path === 'string')
    return new Set(edges.filter(([s, p]) => from.has(s) && p === EX + path).map(([, , o]) => o));
  if ('inverse' in path) {
    if (typeof path.inverse !== 'string')
      throw new Error('the reference evaluator inverts predicates only');
    return new Set(
      edges.filter(([, p, o]) => from.has(o) && p === EX + path.inverse).map(([s]) => s),
    );
  }
  if ('sequence' in path)
    return path.sequence.reduce((nodes, step) => values(step, nodes), new Set(from));
  if ('alternative' in path)
    return new Set(path.alternative.flatMap((member) => [...values(member, from)]));
  if ('zeroOrOne' in path) return new Set([...from, ...values(path.zeroOrOne, from)]);
  const closure = (start: Set<string>) => {
    const seen = new Set(start);
    for (let frontier = start; frontier.size > 0; ) {
      frontier = new Set(
        [...values('zeroOrMore' in path ? path.zeroOrMore : path.oneOrMore, frontier)].filter(
          (node) => !seen.has(node),
        ),
      );
      frontier.forEach((node) => seen.add(node));
    }
    return seen;
  };
  return 'zeroOrMore' in path ? closure(new Set(from)) : closure(values(path.oneOrMore, from));
}

/** The Turtle of a path, with every operator and list in a blank node. */
function turtle(path: Path): string {
  if (typeof path === 'string') return 'ex:' + path;
  if ('inverse' in path) return `[sh:inversePath ${turtle(path.inverse)}]`;
  if ('sequence' in path) return `(${path.sequence.map(turtle).join(' ')})`;
  if ('alternative' in path)
    return `[sh:alternativePath (${path.alternative.map(turtle).join(' ')})]`;
  if ('zeroOrOne' in path) return `[sh:zeroOrOnePath ${turtle(path.zeroOrOne)}]`;
  if ('zeroOrMore' in path) return `[sh:zeroOrMorePath ${turtle(path.zeroOrMore)}]`;
  return `[sh:oneOrMorePath ${turtle(path.oneOrMore)}]`;
}

const service = new CoreValidationService(
  {} as CoreDatasetRepository,
  {} as DatabaseService,
  parseEnv({
    DB_HOST: 'test',
    DB_NAME: 'test',
    DB_USER: 'test',
    DB_SSL_MODE: 'disable',
    NODE_ENV: 'test',
    TLS_MODE: 'off',
    AUTH_DISABLED: 'true',
  }),
);
afterAll(async () => service.onModuleDestroy());

/**
 * The values the engine finds for a path from ex:x: a nested shape that no node conforms to reports
 * each value as the focus node of a nested result.
 */
async function engineValues(path: Path): Promise<Set<string>> {
  const result: ShapeValidationResult = await service.validate(
    dataset(
      `ex:S sh:targetNode ex:x; sh:property ex:P. ex:P sh:path ${turtle(path)}; sh:node ex:N. ex:N sh:class ex:Nothing. ${DATA}`,
    ),
  );
  return new Set(
    result.errors.flatMap((error) => (error.details ?? []).map((detail) => detail.focusNode!)),
  );
}

describe('the property paths that HD accepts give the values SHACL defines', () => {
  it.each<[string, Path]>([
    ['a predicate', 'p'],
    ['an inverse path', { inverse: 'p' }],
    ['a sequence', { sequence: ['p', 'q'] }],
    ['an alternative path', { alternative: ['p', 'q'] }],
    ['a zero-or-one path', { zeroOrOne: 'p' }],
    ['a zero-or-more path', { zeroOrMore: 'p' }],
    ['a one-or-more path', { oneOrMore: 'p' }],
    ['a sequence with an inverse step', { sequence: ['p', { inverse: 'p' }] }],
    ['a sequence with an alternative step', { sequence: [{ alternative: ['p', 'q'] }, 'r'] }],
    ['a sequence with a zero-or-one step', { sequence: ['q', { zeroOrOne: 'r' }] }],
    ['a sequence with a one-or-more step', { sequence: ['q', { oneOrMore: 'p' }] }],
    ['a sequence of three steps', { sequence: [{ inverse: 'p' }, 'p', 'q'] }],
    ['a sequence with a zero-or-more step', { sequence: ['q', { zeroOrMore: 'p' }] }],
  ])('%s', async (_form, path) => {
    const expected = values(path, new Set([EX + 'x']));
    expect(expected.size).toBeGreaterThan(0);
    expect([...(await engineValues(path))].sort()).toEqual([...expected].sort());
  });
});

describe('the property paths that HD refuses, which the engine does not follow', () => {
  it.each<[string, Path, string]>([
    [
      'an inverse of an alternative',
      { inverse: { alternative: ['p', 'q'] } },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'an alternative with an inverse member',
      { alternative: [{ inverse: 'p' }, 'q'] },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'a zero-or-one of an inverse',
      { zeroOrOne: { inverse: 'p' } },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'a sequence with an alternative of an inverse',
      { sequence: ['r', { alternative: [{ inverse: 'p' }, 's'] }] },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'an inverse of a sequence',
      { inverse: { sequence: ['p', 'q'] } },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'a zero-or-more of a zero-or-more',
      { zeroOrMore: { zeroOrMore: 'p' } },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'a one-or-more of an inverse',
      { oneOrMore: { inverse: 'p' } },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'an alternative with a sequence member',
      { alternative: [{ sequence: ['p', 'q'] }, 'r'] },
      'a path operator or sequence where the engine evaluates only a predicate',
    ],
    [
      'a sequence inside a sequence',
      { sequence: ['p', { sequence: ['q', 'r'] }] },
      'a sequence inside a sequence',
    ],
  ])('%s', async (_form, path, reason) => {
    await expect(
      service.validate(
        dataset(
          `ex:S sh:targetNode ex:x; sh:property ex:P. ex:P sh:path ${turtle(path)}; sh:minCount 1. ${DATA}`,
        ),
      ),
    ).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph', message: 'Unsupported SHACL path: ' + reason },
    });
  });

  it('refuses rdf:nil as the whole path, which the engine reads as an empty sequence', async () => {
    await expect(
      service.validate(
        dataset(
          `ex:S sh:targetNode ex:x; sh:property ex:P. ex:P sh:path rdf:nil; sh:minCount 1. ${DATA}`,
        ),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'InvalidShapesGraph',
        message: 'Unsupported SHACL path: rdf:nil, which the engine reads as an empty sequence',
      },
    });
  });

  it('accepts rdf:nil as a step, which the engine evaluates as a predicate', async () => {
    const result = await service.validate(
      dataset(
        `ex:S sh:targetNode ex:x; sh:property ex:P. ex:P sh:path (ex:p rdf:nil); sh:minCount 1. ${DATA}`,
      ),
    );
    expect(result.errors.map((error) => error.code)).toEqual(['MinCountViolation']);
  });

  // The steps of the issue, with IRIs for the path nodes: the constraint would otherwise not be checked.
  it('refuses the shapes of the issue, whose constraint the engine did not check', async () => {
    const shapes =
      'ex:S a sh:NodeShape; sh:targetClass ex:T; sh:property ex:P. ex:P sh:path ex:inv; sh:maxCount 0. ex:inv sh:inversePath ex:alt. ex:alt sh:alternativePath ex:l1. ex:l1 rdf:first ex:p; rdf:rest ex:l2. ex:l2 rdf:first ex:q; rdf:rest rdf:nil.';
    await expect(
      service.validate(dataset(shapes + ' ex:t1 a ex:T. ex:a ex:p ex:t1.')),
    ).rejects.toMatchObject({ response: { code: 'InvalidShapesGraph' } });
  });
});

describe('the capabilities', () => {
  it('list the property paths HD refuses', () => {
    expect(service.capabilities().unsupported).toContain(
      'property paths with an operator around another operator or a sequence, a sequence inside a sequence, or rdf:nil as the whole path',
    );
  });
});
