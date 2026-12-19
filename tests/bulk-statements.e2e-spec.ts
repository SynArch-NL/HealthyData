import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService, type QueryExecutor } from '../src/infrastructure/db/database.service';
import { TripleRepository } from '../src/infrastructure/onedb-triples/triple.repository';
import { resolveOneDbWriteMapping } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import { OneDbValueRepository } from '../src/infrastructure/onedb-values/one-db-value.repository';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { ValueLookupService } from '../src/infrastructure/onedb-values/value-lookup.service';
import { ValueReadService } from '../src/infrastructure/onedb-values/value-read.service';
import { CoreDatasetRepository, type CoreTerm } from '../src/validation/shacl/core-dataset';
import { OneDbSubjectGraphRepository } from '../src/validation/shacl/onedb-subject-graph.repository';
import { ShapeRepository } from '../src/validation/shacl/shape.repository';
import { parseEnv } from '../src/config/env.schema';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';
import { loadSource, sqlHolders } from './source-rules.helper';

// PostgreSQL takes at most 65,535 parameters per statement, so a list goes in as one array parameter
// (AGENTS.md, "Rules"; #154). Each method that holds a statement for a list runs here against the
// database, with one input and with a thousand: the text of its statements may not depend on the number
// of inputs. Any other method, function or constant with SQL is listed too, so a new one fails the last
// test until it is here.

const MANY = 1_000;
const EX = 'https://generic.test/bulk/',
  SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

/** What holds SQL or runs it, and takes no list: one id, one value or one page. */
const WITHOUT_A_LIST = [
  'TripleRepository.insertTriple',
  'TripleRepository.findTripleById',
  'TripleRepository.findBySubject',
  'TripleRepository.findBySubjectAndPredicate',
  'OneDbValueRepository.insertValueList',
  'OneDbValueRepository.findValueListByIdInExecutor',
  'OneDbValueRepository.findValueListByDataTypeAndValueId',
  'OneDbValueRepository.findValueListIdsByExactValue',
  'OneDbValueRepository.findStoredValueIdsByExactValue',
  'CoreDatasetRepository.read',
  'CoreDatasetRepository.count',
  'CoreDatasetRepository.lastTripleId',
  'CoreDatasetRepository.shapeFingerprint',
  'OneDbSubjectGraphRepository.readSubjectGraph',
  // The statements of a transaction, the validation lock and /health, and the call that runs any statement.
  'DatabaseService.checkHealth',
  'DatabaseService.exclusiveTransaction',
  'DatabaseService.executeQuery',
  'DatabaseService.replacePool',
  'DatabaseService.rollbackQuietly',
  'DatabaseService.transactionOn',
  'ATTRIBUTION_SQL',
  'LOCK_TIMEOUT_SQL',
  'RESET_LOCK_TIMEOUT_SQL',
  'validationLock',
];
/** Parts of the statements of the methods below, which run with them. */
const PARTS = [
  'SELECT_ROWS',
  'TripleRepository.findMany',
  'appendSubjectGraphPatternClause',
  'qualifierCondition',
  'qualifierJoin',
  'valueMatch',
];

/** One kind of value per form of statement: the tables without and with a qualifier, and those that compare a hash. */
const KINDS: Record<string, (i: number) => ValueStorageInput> = {
  iri: (i) => ({ type: 'uri', value: `${EX}${i}` }),
  integer: (i) => ({ type: 'integer', value: i }),
  typedLiteral: (i) => ({
    type: 'typedLiteral',
    value: `${EX}${i}`,
    datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
  }),
  langString: (i) => ({ type: 'langString', value: `text ${i}`, language: i % 2 ? 'nl' : 'en' }),
};

describe('Statements for a list of inputs', () => {
  let moduleRef: TestingModule;
  let database: DatabaseService;
  /** The statements that ran through `recorded`. */
  let statements = new Set<string>();
  const recorded = {
    query: (text: string, params?: readonly unknown[]) => {
      statements.add(text);
      return database.query(text, params);
    },
  } as QueryExecutor;
  const values = new OneDbValueRepository(recorded as DatabaseService),
    triples = new TripleRepository(recorded as DatabaseService);
  const read = new ValueReadService(values),
    lookup = new ValueLookupService(values);
  const dataset = new CoreDatasetRepository(recorded as DatabaseService, read, lookup),
    shapes = new ShapeRepository(recorded as DatabaseService, lookup, read);
  /** The valueList ids of the IRIs 0 to MANY, and the ids of the triples of `rows(MANY)`. */
  let iris: string[], stored: string[];

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(), DatabaseModule],
    }).compile();
    database = moduleRef.get(DatabaseService);
    await ensureOneDbTestSchema(database);
    await resetOneDbTestData(database);

    const ids = [];
    for (const kind of Object.values(KINDS))
      ids.push(await store(Array.from({ length: MANY + 1 }, (_, i) => kind(i))));
    iris = ids[0]!;
    stored = (await triples.insertTriples(rows(MANY))).map((triple) => triple.id);
  }, 60_000);
  afterAll(async () => {
    await moduleRef?.close();
  });

  /** n triples: IRI i, IRI 0, IRI i + 1. */
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      subjectValueListId: iris[i]!,
      predicateValueListId: iris[0]!,
      objectValueListId: iris[i + 1]!,
    }));
  const typed = (inputs: ValueStorageInput[]) => {
    const resolved = inputs.map((input) => resolveOneDbWriteMapping(input));
    return {
      mapping: resolved[0]!.mapping,
      writes: resolved.map(({ rawValue, qualifier }) => ({
        rawValue,
        ...(qualifier !== undefined ? { qualifier } : {}),
      })),
    };
  };
  async function store(inputs: ValueStorageInput[]): Promise<string[]> {
    const { mapping, writes } = typed(inputs);
    const valueIds = (await values.insertTypedValues(recorded, mapping, writes)).map(
      (row) => row.id,
    );
    const listed = new Map(
      (await values.insertValueLists(recorded, mapping.dataTypeId, valueIds)).map((row) => [
        row.valueId,
        row.id,
      ]),
    );
    return valueIds.map((id) => listed.get(id)!);
  }
  const iriTerms = (n: number): CoreTerm[] =>
    Array.from({ length: n }, (_, i) => ({ type: 'iri', value: `${EX}${i}` }));
  const literalTerms = (n: number): CoreTerm[] =>
    Array.from({ length: n }, (_, i) => ({
      type: 'literal',
      value: `text ${i}`,
      datatype: RDF + 'langString',
      language: i % 2 ? 'nl' : 'en',
    }));
  const terms = (n: number): CoreTerm[] => [...iriTerms(n), ...literalTerms(n)];

  /** Each method with a statement for a list, called with n inputs. */
  const FOR_A_LIST: Record<string, (n: number) => Promise<unknown>> = {
    'TripleRepository.insertTriples': (n) => triples.insertTriples(rows(n)),
    // Ids that no triple has, so that the triples of the other methods stay.
    'TripleRepository.deleteTriples': (n) =>
      triples.deleteTriples(
        Array.from({ length: n }, (_, i) => String(1_000_000_000 + i)),
        recorded,
      ),
    'TripleRepository.findByIds': (n) => triples.findByIds(stored.slice(0, n)),
    'TripleRepository.findBySubjects': (n) => triples.findBySubjects(iris.slice(0, n)),
    'TripleRepository.findByFilters': (n) =>
      triples.findByFilters({
        subjectValueListIds: iris.slice(0, n),
        predicateValueListIds: iris.slice(0, n),
        objectValueListIds: iris.slice(0, n),
        limit: 10,
        offset: 0,
      }),
    // The objects of a pattern; the number of patterns has a test of its own.
    'TripleRepository.findSubjectIdsMatchingPatterns': (n) =>
      triples.findSubjectIdsMatchingPatterns(
        [{ predicateValueListIds: iris.slice(0, n), objectValueListIds: iris.slice(0, n) }],
        10,
      ),
    ...Object.fromEntries(
      Object.entries(KINDS).flatMap(([kind, input]) => {
        const inputs = (n: number) => typed(Array.from({ length: n }, (_, i) => input(i)));
        return [
          [
            `OneDbValueRepository.insertTypedValues (${kind})`,
            (n: number) => values.insertTypedValues(recorded, inputs(n).mapping, inputs(n).writes),
          ],
          [
            `OneDbValueRepository.findValueListIdsByExactValues (${kind})`,
            (n: number) =>
              values.findValueListIdsByExactValues(inputs(n).mapping, inputs(n).writes),
          ],
          [
            `OneDbValueRepository.findStoredValuesByIds (${kind})`,
            (n: number) => values.findStoredValuesByIds(inputs(n).mapping, iris.slice(0, n)),
          ],
        ];
      }),
    ),
    'OneDbValueRepository.readBackReals': (n) =>
      values.readBackReals(
        recorded,
        Array.from({ length: n }, (_, i) => i),
      ),
    'OneDbValueRepository.insertValueLists': (n) =>
      values.insertValueLists(
        recorded,
        typed([KINDS.iri!(0)]).mapping.dataTypeId,
        iris.slice(0, n),
      ),
    'OneDbValueRepository.findValueListsByIds': (n) => values.findValueListsByIds(iris.slice(0, n)),
    'CoreDatasetRepository.readByIds': (n) => dataset.readByIds(recorded, stored.slice(0, n)),
    'CoreDatasetRepository.reader': async (n) => {
      const reader = dataset.reader();
      expect(await reader.triplesOfSubjects(terms(n))).toHaveLength(n);
      expect(
        await reader.triplesWithObjects(
          iriTerms(n).map((term) => term.value),
          [...terms(n), { type: 'iri', value: `${EX}${n}` }],
        ),
      ).toHaveLength(n);
    },
    'CoreDatasetRepository.storedIris': (n) => dataset.reader().triplesOfSubjects(iriTerms(n)),
    'CoreDatasetRepository.touchesStoredShapes': (n) =>
      dataset.touchesStoredShapes(
        recorded,
        iriTerms(n).map((term) => term.value),
        iriTerms(n).map((term) => term.value),
      ),
  };
  /** Those that read the stored shapes, so the number of shapes is the number of inputs. */
  const FOR_STORED_SHAPES: Record<string, () => Promise<unknown>> = {
    'CoreDatasetRepository.readShapeTriples': () => dataset.readShapeTriples(1_000_000, recorded),
    'ShapeRepository.findTriplesBySubjects': () => shapes.getShapeDefinitions(),
    'ShapeRepository.findTriplesByPredicateAndObject': () => shapes.getShapeDefinitions(),
  };

  async function statementsOf(run: () => Promise<unknown>): Promise<string[]> {
    statements = new Set();
    await run();
    return [...statements].sort();
  }
  const placeholders = (statement: string) => new Set(statement.match(/\$\d+/g)).size;

  it.each(Object.keys(FOR_A_LIST))(
    '%s has the same statements for 1 and for 1,000 inputs',
    async (name) => {
      const one = await statementsOf(() => FOR_A_LIST[name]!(1));
      expect(one.length).toBeGreaterThan(0);
      expect(await statementsOf(() => FOR_A_LIST[name]!(MANY))).toEqual(one);
    },
  );

  it('the reads of the stored shapes have the same statements for 1 and for 1,000 shapes', async () => {
    const [type, nodeShape, targetClass, property, path, ...nodes] = await store(
      [
        RDF + 'type',
        SH + 'NodeShape',
        SH + 'targetClass',
        SH + 'property',
        SH + 'path',
        ...Array.from({ length: MANY }, (_, i) => `${EX}shape/${i}`),
      ].map((value) => ({ type: 'uri', value })),
    );
    const seen: Record<string, string[][]> = {};
    for (const n of [1, MANY]) {
      // Shape i is a node shape and the property shape of the shape before it.
      await triples.insertTriples(
        Array.from({ length: n }, (_, i) =>
          [
            [type, nodeShape],
            [targetClass, nodeShape],
            [property, nodes[(i + 1) % n]],
            [path, type],
          ].map(([predicate, object]) => ({
            subjectValueListId: nodes[i]!,
            predicateValueListId: predicate!,
            objectValueListId: object!,
          })),
        ).flat(),
      );
      for (const [name, read] of Object.entries(FOR_STORED_SHAPES))
        (seen[name] ??= []).push(await statementsOf(read));
    }
    for (const [name, [one, many]] of Object.entries(seen)) {
      expect(one!.length, name).toBeGreaterThan(0);
      expect(many, name).toEqual(one);
    }
  });

  it('the subject search adds two array parameters for a pattern, of which a request has at most 50', async () => {
    const pattern = { predicateValueListIds: [iris[0]!], objectValueListIds: [iris[1]!] };
    const of = async (n: number) =>
      (
        await statementsOf(() =>
          triples.findSubjectIdsMatchingPatterns(
            Array.from({ length: n }, () => pattern),
            10,
          ),
        )
      ).map(placeholders);
    expect(await of(1)).toEqual([3]);
    expect(await of(50)).toEqual([101]);
    // The largest value that the setting takes.
    expect(
      parseEnv({ ...process.env, TRIPLE_SEARCH_MAX_PATTERNS: '50' }).TRIPLE_SEARCH_MAX_PATTERNS,
    ).toBe(50);
    expect(() => parseEnv({ ...process.env, TRIPLE_SEARCH_MAX_PATTERNS: '51' })).toThrow(
      /TRIPLE_SEARCH_MAX_PATTERNS/,
    );
  });

  // The inserts leave a stored row alone (ON CONFLICT DO NOTHING, ADR 0008) and read its id with a
  // second statement: written again, a value, a valueList row and a triple keep their ids.
  it('returns the ids of stored rows when values, valueList rows and triples are written again', async () => {
    const { mapping, writes } = typed([KINDS.iri!(0)]);
    const [value] = await values.insertTypedValues(database, mapping, writes);
    expect(await values.insertValueList(database, mapping.dataTypeId, value!.id)).toBe(iris[0]);
    expect(
      await values.insertValueLists(database, mapping.dataTypeId, [value!.id, value!.id]),
    ).toEqual([{ id: iris[0], valueId: value!.id }]);
    const [first] = rows(1);
    expect(
      await triples.insertTriple(
        first!.subjectValueListId,
        first!.predicateValueListId,
        first!.objectValueListId,
        database,
      ),
    ).toBe(stored[0]);
    expect((await triples.insertTriples(rows(3), database)).map((triple) => triple.id)).toEqual(
      stored.slice(0, 3),
    );
  });

  it('everything in src/ that holds SQL is listed here', () => {
    const listed = [
      ...Object.keys(FOR_A_LIST).map((name) => name.split(' ')[0]!),
      ...Object.keys(FOR_STORED_SHAPES),
      ...WITHOUT_A_LIST,
      ...PARTS,
    ];
    expect([...new Set(listed)].sort()).toEqual(sqlHolders(loadSource()));
  }, 60_000);
});
