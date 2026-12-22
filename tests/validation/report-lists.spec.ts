import { Parser, type Term as N3Term } from 'n3';
import { describe, expect, it, vi } from 'vitest';

import type { CoreTerm, CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  type EngineReport,
  type EngineResult,
  factory,
  type Term,
} from '../../src/validation/shacl/worker/engine';
import type { WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import * as report from '../../src/validation/shacl/worker/report';
import {
  inOrder,
  runResults,
  share,
  type Validation,
} from '../../src/validation/shacl/worker/report';
import { validate } from '../../src/validation/shacl/worker/validate';

// How the report reads the results of a run (#102). For each validation of a root shape at a
// target, it has the distinct results that the validation reaches; a validation that more than one
// of those reaches gives its results for each, and the report lists it once. It reads the details
// of a result as far as it keeps them, and a test that passes builds none.

// The validations that the worker's own results read after they have ended, counted: every read of
// the results, parts or places of a validation that has results or parts.
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../src/validation/shacl/worker/report', async (importOriginal) => {
  const original = await importOriginal<typeof report>();
  return {
    ...original,
    settle(engineReport: EngineReport): Validation {
      const validation = original.settle(engineReport);
      if (validation.results.length === 0 && validation.parts.length === 0) return validation;
      const read = <T>(value: T) => {
        reads.count++;
        return value;
      };
      return {
        get results() {
          return read(validation.results);
        },
        get parts() {
          return read(validation.parts);
        },
        get at() {
          return read(validation.at);
        },
        conforms: validation.conforms,
      };
    },
  };
});

const EX = 'https://lists.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function parse(turtle: string): CoreTriple[] {
  const term = (value: N3Term): CoreTerm =>
    value.termType === 'Literal'
      ? { type: 'literal', value: value.value, datatype: value.datatype.value }
      : {
          type: 'iri',
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({
    id: String(index + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

async function run(turtle: string, maxResults: number): Promise<WorkerResponse> {
  let response: WorkerResponse | undefined;
  await validate(
    {
      triples: parse(turtle),
      explicitShapes: undefined,
      subject: undefined,
      inspect: false,
      focus: undefined,
      maxResults,
      maxPathEdges: 2_000_000,
    },
    (answer) => (response = answer),
  );
  return response!;
}

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** A result as the report orders it: by focus node, shape, component and value. */
function result(focusNode: string, shape: string, value: string, violation: boolean): EngineResult {
  return {
    focusNode: { term: factory.namedNode(EX + focusNode) },
    shape: { ptr: { term: factory.namedNode(EX + shape) } },
    path: null,
    constraintComponent: factory.namedNode(SH + 'ClassConstraintComponent'),
    value: { term: factory.namedNode(EX + value) },
    severity: factory.namedNode(SH + (violation ? 'Violation' : 'Warning')),
    args: {},
    message: [],
    results: [],
  } as unknown as EngineResult;
}
const keyOf = (r: EngineResult) =>
  [
    r.focusNode.term.value,
    r.shape.ptr.term.value,
    '',
    r.constraintComponent.value,
    ['NamedNode', (r.value!.term as Term).value, '', ''].join(' '),
  ].join(' ');

/** The results of the runs whose reports are `reports`, as the report lists them. */
function reported(reports: readonly EngineReport[], subject: string | undefined) {
  const results = runResults(subject);
  for (const one of reports) results.add(one);
  return results.lists();
}

/** A validation that has ended, with its parts. */
const validation = (results: EngineResult[], parts: Validation[]): Validation => ({
  results,
  parts,
  at: parts.map(() => results.length),
  conforms: false,
});

/**
 * The results of runs as the report has them, made the plain way: for each run its own results,
 * then for each validation of a root shape every validation that a walk from it reaches, once, in
 * the order of the walk, with their results. In the order of their keys, and for one key in that
 * order.
 */
function expected(
  runs: readonly { results: EngineResult[]; roots: Validation[] }[],
  subject?: string,
) {
  const all: EngineResult[] = [];
  for (const { results, roots } of runs) {
    all.push(...results);
    for (const root of roots) {
      const seen = new Set<Validation>(),
        next = [root];
      while (next.length > 0) {
        const one = next.pop()!;
        if (seen.has(one)) continue;
        seen.add(one);
        all.push(...one.results);
        for (let i = one.parts.length - 1; i >= 0; i--) next.push(one.parts[i]!);
      }
    }
  }
  const order = all
    .filter((r) => !subject || r.focusNode.term.value === subject)
    .map((r, rank) => ({ r, key: keyOf(r), rank }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.rank - b.rank))
    .map(({ r }) => r);
  const violation = (r: EngineResult) => r.severity.value === SH + 'Violation';
  return { violations: order.filter(violation), others: order.filter((r) => !violation(r)) };
}

describe('the lists of a report', () => {
  // Random graphs of validations: each part of a later one, some parts of more than one, roots that
  // are parts of others or listed twice, results with one key in several validations, and one run
  // or more, as an incremental validation has them.
  it('read as the walks from the validations of the root shapes, in the order of the report', () => {
    let lists = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const runs = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
        const size = 1 + Math.floor(next() * 14);
        const nodes: Validation[] = [];
        for (let i = size - 1; i >= 0; i--) {
          const later = nodes.slice();
          const parts = later.length
            ? Array.from({ length: Math.floor(next() * 4) }, () => pick(later))
            : [];
          const results = Array.from({ length: Math.floor(next() * 3) }, () =>
            result(pick(['a', 'b']), pick(['S', 'T']), pick(['x', 'y']), next() < 0.6),
          );
          nodes.unshift(validation(results, [...new Set(parts)]));
        }
        const roots = Array.from({ length: 1 + Math.floor(next() * 5) }, () => pick(nodes));
        const own = next() < 0.3 ? [result('a', 'R', 'x', true)] : [];
        return { results: own, roots };
      });
      const reports = runs.map(({ results, roots }) => {
        const engineReport = { results } as EngineReport;
        for (const root of roots) share(engineReport, root);
        return engineReport;
      });
      const ids = new Map<EngineResult, number>();
      const idsOf = (results: Iterable<EngineResult>) =>
        [...results].map((r) => ids.get(r) ?? ids.set(r, ids.size).size - 1);
      for (const subject of [undefined, EX + 'a']) {
        const listing = reported(reports, subject);
        const want = expected(runs, subject);
        expect({ seed, subject, violations: idsOf(inOrder(listing.violations)) }).toEqual({
          seed,
          subject,
          violations: idsOf(want.violations),
        });
        expect({ seed, subject, others: idsOf(inOrder(listing.others)) }).toEqual({
          seed,
          subject,
          others: idsOf(want.others),
        });
        lists += listing.violations.length + listing.others.length;
        // What the report knows of the results is of one validation, for one subject or all.
        report.endReport();
      }
    }
    expect(lists).toBeGreaterThan(3000);
  }, 60_000);

  // R validations of root shapes reach one validation P, which reaches 50 validations with a result
  // each; or two, P and P2, which both reach those 50. The report lists P once: what it reads of
  // the validations that the roots share, and the lists that it builds for them, do not grow with
  // R. A walk that has taken P lists of P2 only P2 itself, as the walk before it did.
  it('list a validation that the validations of many root shapes reach once', () => {
    const counted = (R: number, two: boolean) => {
      const read = { results: 0, parts: 0 };
      const counting = (one: Validation): Validation => ({
        get results() {
          read.results++;
          return one.results;
        },
        get parts() {
          read.parts++;
          return one.parts;
        },
        at: one.at,
        conforms: one.conforms,
      });
      const below = Array.from({ length: 50 }, (_, k) =>
        counting(validation([result('v' + k, 'Q', 'x', false)], [])),
      );
      const shared = [counting(validation([], below))];
      if (two) shared.push(counting(validation([], below)));
      const engineReport = { results: [] } as unknown as EngineReport;
      for (let i = 0; i < R; i++)
        share(engineReport, validation([result('a', 'R' + i, 'x', true)], shared));
      const listing = reported([engineReport], undefined);
      expect([...inOrder(listing.others)]).toHaveLength(50 * R);
      report.endReport();
      return { read, lists: listing.others.length };
    };
    const few = counted(4, false),
      many = counted(40, false);
    expect(many.read).toEqual(few.read);
    expect(many.lists).toBeLessThanOrEqual(41);
    // P2's own results are read once for each root, as they are listed for each.
    const fewTwo = counted(4, true),
      manyTwo = counted(40, true);
    expect(manyTwo.read).toEqual({ ...fewTwo.read, results: fewTwo.read.results + 36 });
    expect(manyTwo.lists).toBeLessThanOrEqual(41);
  });

  // Two validations of root shapes, each with b parts of its own, each of which has one of b
  // validations that both share as its part: a walk takes those b as blocks whose numbers are
  // apart. In the second case each also has b more parts, each with one of b more shared
  // validations, which have one of the first b and one of their own as parts: blocks that a walk
  // cannot take, as it has taken some of what they reach. What the report's lists add to arrays
  // grows as b does: a walk keeps what it has taken without copying it for each block.
  it('keep what a walk has taken without copying it for each block', () => {
    const added = (b: number, overlapping: boolean) => {
      const shared = Array.from({ length: b }, (_, h) =>
        validation([result('z' + h, 'Z', 'x', false)], []),
      );
      if (overlapping)
        for (let h = 0; h < b; h++)
          shared.push(
            validation(
              [result('w' + h, 'W', 'x', false)],
              [shared[h]!, validation([result('u' + h, 'U', 'x', false)], [])],
            ),
          );
      const engineReport = { results: [] } as unknown as EngineReport;
      const root = () =>
        validation(
          [],
          shared.map((one) => validation([], [one])),
        );
      share(engineReport, root());
      share(engineReport, root());
      const results = runResults(undefined);
      const push = Array.prototype.push;
      let count = 0;
      Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
        count += items.length;
        return push.apply(this, items);
      };
      try {
        results.add(engineReport);
      } finally {
        Array.prototype.push = push;
      }
      expect([...inOrder(results.lists().others)]).toHaveLength((overlapping ? 6 : 2) * b);
      report.endReport();
      return count;
    };
    // For four times the blocks, about four times as many; with a copy for each block, sixteen.
    const growth = [false, true].map((overlapping) => ({
      overlapping,
      factor: Math.round(added(1000, overlapping) / added(250, overlapping)),
    }));
    expect(growth.filter(({ factor }) => factor >= 6)).toEqual([]);
  });

  // A result whose details hold 500 results, in a report of 10: the report reads 9 of them, and
  // the one that no longer fits.
  it('read the details of a result as far as the report keeps them', async () => {
    let shapes = 'ex:S sh:targetNode ex:x; sh:node ex:N. ex:N sh:property ex:X. ';
    shapes += 'ex:X sh:path ex:p; sh:datatype <http://www.w3.org/2001/XMLSchema#integer>. ';
    for (let k = 0; k < 500; k++) shapes += `ex:x ex:p "v${k}". `;
    const generators = inOrder.prototype as object;
    const next = Object.getPrototypeOf(generators).next as (...args: unknown[]) => unknown;
    let steps = 0;
    Object.defineProperty(generators, 'next', {
      configurable: true,
      value(this: unknown, ...args: unknown[]) {
        steps++;
        return next.apply(this, args);
      },
    });
    try {
      const response = await run(shapes, 10);
      expect(response.result!.errors).toHaveLength(1);
      expect(response.result!.errors[0]!.details).toHaveLength(9);
      expect(response.result!.truncated).toBe(true);
    } finally {
      delete (generators as { next?: unknown }).next;
    }
    expect(steps).toBeGreaterThan(10);
    expect(steps).toBeLessThan(50);
  });

  // F focus nodes share a value v, at which ex:Q fails with K results and ex:L conforms with K
  // results of a severity that is none of SHACL's. A qualified count, sh:node, sh:not and sh:or that
  // pass build no details: nothing reads the validations of ex:Q and ex:L after they have ended.
  it('build no details for a test that passes', async () => {
    const constraints = [
      '[sh:path ex:p; sh:qualifiedValueShape ex:Q; sh:qualifiedMaxCount 5]',
      '[sh:path ex:p; sh:node ex:L]',
      '[sh:path ex:p; sh:not ex:Q]',
      '[sh:path ex:p; sh:or (ex:Q ex:I)]',
    ];
    for (const constraint of constraints) {
      let turtle = `ex:S sh:targetClass ex:A; sh:property ${constraint}. ex:I sh:nodeKind sh:IRI. `;
      turtle += 'ex:Q sh:property [sh:path ex:r; sh:datatype ex:Integer]. ';
      turtle += 'ex:L sh:property [sh:path ex:r; sh:datatype ex:Integer; sh:severity ex:Note]. ';
      for (let k = 0; k < 20; k++) turtle += `ex:a${k} a ex:A; ex:p ex:v. `;
      for (let k = 0; k < 10; k++) turtle += `ex:v ex:r "v${k}". `;
      reads.count = 0;
      const response = await run(turtle, 1000);
      expect({ constraint, valid: response.result?.conforms }).toEqual({ constraint, valid: true });
      expect({ constraint, reads: reads.count }).toEqual({ constraint, reads: 0 });
    }
  });
});
