import type { BinaryToTextEncoding } from 'node:crypto';
import type { QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import type { ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';
import {
  type CoreTerm,
  CoreDatasetRepository,
  type CoreTriple,
} from '../../src/validation/shacl/core-dataset';
import {
  type GraphReader,
  affectedFocusNodes,
  focusSubgraph,
  plannedReader,
  termKey,
  uniqueTerms,
  ReadBudget,
} from '../../src/validation/shacl/core-incremental';
import type { ReadModel } from '../../src/validation/shacl/core-read-patterns';
import { XSD_STRING } from '../../src/validation/shacl/shacl.constants';
import { VALUE_KEY_MAX_LENGTH, ValueSet } from '../../src/validation/shacl/value-set';
import { keysOf, keysOfAsync, longest } from './map-keys.helper';

/** Reads that nothing ends. */
const UNBOUNDED = new ReadBudget(Infinity);

// While `digests.same` is set, every string has one digest, so that the strings under a digest
// must be told apart by themselves.
const digests = vi.hoisted(() => ({ same: false, made: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return {
    ...crypto,
    createHash: (algorithm: string) => {
      digests.made += 1;
      if (!digests.same) return crypto.createHash(algorithm);
      const empty = crypto.createHash(algorithm);
      const same = {
        update: () => same,
        digest: (encoding: BinaryToTextEncoding) => empty.digest(encoding),
      };
      return same;
    },
  };
});

const EX = 'https://value-set.test/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
/** A value of 20,000 characters for each `index`. */
const long = (index: number) => `${EX}${'x'.repeat(20_000)}${index}`;

describe('a set of values', () => {
  it('numbers its values in the order in which they are first added, and iterates them so', () => {
    const set = new ValueSet(['b', long(1), 'a', 'b', long(1), long(2)]);
    expect([...set]).toEqual(['b', long(1), 'a', long(2)]);
    expect(set.size).toBe(4);
    expect([set.find('a'), set.find(long(2)), set.find('c'), set.find(long(3))]).toEqual([
      2,
      3,
      undefined,
      undefined,
    ]);
    expect(set.add(long(1))).toBe(1);
    expect([set.has(long(2)), set.has(long(3)), set.at(3)]).toEqual([true, false, long(2)]);
  });

  it('keys its maps by no value longer than VALUE_KEY_MAX_LENGTH characters', () => {
    const values = Array.from({ length: 100 }, (_, index) => long(index));
    const { keys, result } = keysOf(() => new ValueSet(values));
    expect([...result]).toEqual(values);
    expect(keys).toHaveLength(values.length);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
    const longestShort = 'y'.repeat(VALUE_KEY_MAX_LENGTH);
    expect(keysOf(() => new ValueSet([longestShort])).keys).toEqual([longestShort]);
  });

  it('tells apart the values under one digest', () => {
    digests.same = true;
    try {
      const set = new ValueSet([long(1), long(2), long(1)]);
      expect([...set]).toEqual([long(1), long(2)]);
      expect([set.find(long(2)), set.find(long(3))]).toEqual([1, undefined]);
    } finally {
      digests.same = false;
    }
  });
});

describe('the key of a term', () => {
  const value = long(0);

  it('is the JSON of the term while that has at most VALUE_KEY_MAX_LENGTH characters', () => {
    expect(termKey({ type: 'iri', value: 'urn:a' })).toBe('["iri","urn:a"]');
    expect(termKey({ type: 'literal', value: 'a', language: 'en' })).toBe('["literal","a","@en"]');
  });

  it('has at most VALUE_KEY_MAX_LENGTH characters and tells terms apart as before', () => {
    const terms: CoreTerm[] = [
      { type: 'iri', value },
      { type: 'literal', value },
      { type: 'literal', value, datatype: XSD + 'anyURI' },
      { type: 'literal', value, language: 'en' },
      { type: 'iri', value: long(1) },
    ];
    const keys = terms.map(termKey);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
    expect(new Set(keys).size).toBe(terms.length);
    // A literal without a datatype is an xsd:string, as the validation worker builds it.
    expect(termKey({ type: 'literal', value, datatype: XSD_STRING })).toBe(keys[1]);
    expect(termKey({ type: 'iri', value: long(0) })).toBe(keys[0]);
  });

  it('keys the terms without repeats', () => {
    const terms = Array.from(
      { length: 50 },
      (_, index): CoreTerm => ({
        type: 'iri',
        value: long(index),
      }),
    );
    const { keys, result } = keysOf(() => uniqueTerms([...terms, ...terms]));
    expect(result).toEqual(terms);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
  });
});

describe('the readers of incremental validation', () => {
  const nodes = Array.from(
    { length: 20 },
    (_, index): CoreTerm => ({
      type: 'iri',
      value: long(index),
    }),
  );
  const predicate = long(100);
  const triple = (subject: CoreTerm, index: number): CoreTriple => ({
    id: String(index + 1),
    subject,
    predicate: { type: 'iri', value: predicate },
    object: nodes[(index + 1) % nodes.length]!,
  });

  it('key the dataset after a change by short keys', async () => {
    const stored: GraphReader = {
      triplesOfSubjects: async () => [],
      triplesWithObjects: async () => [],
    };
    const inserted = nodes.map(triple);
    const reader = plannedReader(stored, { deleted: [], inserted });
    const { keys, result } = await keysOfAsync(async () => [
      await reader.triplesOfSubjects(nodes.slice(0, 10)),
      await reader.triplesWithObjects([predicate], nodes.slice(0, 10)),
    ]);
    // In the order of the nodes that were asked for.
    expect(result).toEqual([inserted.slice(0, 10), [inserted.at(-1), ...inserted.slice(0, 9)]]);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
  });

  it('follow the read patterns by short keys', async () => {
    const steps = nodes.map((node) => ({ predicate: node.value, inverse: false }));
    const model: ReadModel = {
      incremental: true,
      patterns: steps.flatMap((step) =>
        [false, true].map((inverse) => ({ steps: [step], predicate, inverse })),
      ),
      shapeSubjects: new ValueSet(),
    };
    const stored = nodes.map(triple);
    const reader = plannedReader(
      { triplesOfSubjects: async () => [], triplesWithObjects: async () => [] },
      { deleted: [], inserted: stored },
    );
    const { keys } = await keysOfAsync(async () => {
      await affectedFocusNodes(model, { deleted: [], inserted: stored }, reader, UNBOUNDED);
      await focusSubgraph(model, nodes, reader, UNBOUNDED);
    });
    expect(keys.length).toBeGreaterThan(0);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
  });

  // Six levels of two properties each, and a node that has them all, at itself, with long literals and
  // a long predicate that no shape has: a walk comes along its triples at each of 63 places, and looks
  // each of these values up once.
  it('look a long value up once, at however many places it is read', async () => {
    const names = [1, 2, 3, 4, 5, 6].flatMap((level) => [`a${level}`, `b${level}`]);
    const ways = (levels: number): string[][] =>
      levels === 0
        ? [[]]
        : ways(levels - 1).flatMap((way) => ['a', 'b'].map((name) => [...way, name + levels]));
    const model: ReadModel = {
      incremental: true,
      patterns: [
        ...ways(6).map((way) => ({
          steps: way.map((name) => ({ predicate: EX + name, inverse: false })),
          predicate: undefined,
          inverse: false,
        })),
      ],
      shapeSubjects: new ValueSet(),
    };
    const node: CoreTerm = { type: 'iri', value: long(0) };
    const stored = names.flatMap((name, index) =>
      [node, { type: 'literal' as const, value: long(index + 1) }].map((object, at) => ({
        id: `${name} ${at}`,
        subject: node,
        predicate: { type: 'iri' as const, value: EX + name },
        object,
      })),
    );
    stored.push({
      id: 'no shape',
      subject: node,
      predicate: { type: 'iri' as const, value: long(100) },
      object: { type: 'literal' as const, value: 'short' },
    });
    const before = digests.made;
    const subgraph = await focusSubgraph(
      model,
      [node],
      { triplesOfSubjects: async () => stored, triplesWithObjects: async () => [] },
      UNBOUNDED,
    );
    expect(subgraph).toHaveLength(stored.length);
    // One for each term: the node, the literals and the predicate.
    expect(digests.made - before).toBeLessThanOrEqual(1 + names.length + 1);
  });

  it('key the stored dataset by short keys, and look each IRI up once', async () => {
    const lookups: unknown[] = [];
    const executor: QueryExecutor = {
      query: async <T extends QueryResultRow>(sql: string, params: readonly unknown[] = []) => {
        // Every IRI asked for is stored, and no triple.
        const iris = sql.includes('"dtIri"') ? (params[1] as string[]) : [];
        if (iris.length > 0) lookups.push(iris);
        const rows = iris.map((value, index) => ({ id: String(index + 1), value }));
        return { rows, rowCount: rows.length } as unknown as QueryResult<T>;
      },
    };
    const reader = new CoreDatasetRepository(
      {} as DatabaseService,
      {} as ValueReadService,
      {} as ValueLookupService,
    ).reader(executor);
    const { keys, result } = await keysOfAsync(async () => [
      await reader.triplesOfSubjects([...nodes, ...nodes]),
      await reader.triplesWithObjects([predicate], [...nodes, ...nodes]),
    ]);
    expect(result).toEqual([[], []]);
    const iris = nodes.map((node) => node.value);
    expect(lookups).toEqual([iris, [predicate, ...iris]]);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
  });
});
