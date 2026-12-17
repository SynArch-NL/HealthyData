import { readdirSync } from 'node:fs';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';
import { SQL_FILES } from './source-rules.helper';

// PostgreSQL takes at most 65,535 parameters per statement, so a list goes in as one array parameter
// (AGENTS.md, "Rules"; #154). Each method that holds a statement runs here against the database, with
// one input and with a thousand: the text of its statements may not depend on the number of inputs. A
// new method or repository with a statement fails the last two tests until it is listed.

const MANY = 1_000;
const EX = 'https://generic.test/bulk/', SH = 'http://www.w3.org/ns/shacl#', RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

/** The classes with statements, by their file. */
const REPOSITORIES = {
  'src/infrastructure/onedb-triples/triple.repository.ts': TripleRepository,
  'src/infrastructure/onedb-values/one-db-value.repository.ts': OneDbValueRepository,
  'src/validation/shacl/core-dataset.ts': CoreDatasetRepository,
  'src/validation/shacl/onedb-subject-graph.repository.ts': OneDbSubjectGraphRepository,
  'src/validation/shacl/shape.repository.ts': ShapeRepository,
};

/** The methods with a statement that take no list: one id, one value or one page. */
const WITHOUT_A_LIST = [
  'TripleRepository.insertTriple', 'TripleRepository.findTripleById',
  'OneDbValueRepository.insertValueList', 'OneDbValueRepository.findValueListByIdInExecutor', 'OneDbValueRepository.findValueListByDataTypeAndValueId',
  'OneDbValueRepository.findValueListIdsByExactValue', 'OneDbValueRepository.findStoredValueIdsByExactValue',
  'CoreDatasetRepository.read', 'CoreDatasetRepository.count', 'CoreDatasetRepository.lastTripleId', 'CoreDatasetRepository.shapeFingerprint',
  'OneDbSubjectGraphRepository.readSubjectGraph',
];

/** One kind of value per form of statement: the tables without and with a qualifier, and those that compare a hash. */
const KINDS: Record<string, (i: number) => ValueStorageInput> = {
  iri: (i) => ({ type: 'uri', value: `${EX}${i}` }),
  integer: (i) => ({ type: 'integer', value: i }),
  typedLiteral: (i) => ({ type: 'typedLiteral', value: `${EX}${i}`, datatype: 'http://www.w3.org/2001/XMLSchema#anyURI' }),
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
  const values = new OneDbValueRepository(recorded as DatabaseService), triples = new TripleRepository(recorded as DatabaseService);
  const read = new ValueReadService(values), lookup = new ValueLookupService(values);
  const dataset = new CoreDatasetRepository(recorded as DatabaseService, read, lookup), shapes = new ShapeRepository(recorded as DatabaseService, lookup, read);
  /** The valueList ids of the IRIs 0 to MANY, and the ids of the triples of `rows(MANY)`. */
  let iris: string[], stored: string[];

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    moduleRef = await Test.createTestingModule({ imports: [DatabaseModule] }).compile();
    database = moduleRef.get(DatabaseService);
    await ensureOneDbTestSchema(database);
    await resetOneDbTestData(database);

    const ids = [];
    for (const kind of Object.values(KINDS)) ids.push(await store(Array.from({ length: MANY + 1 }, (_, i) => kind(i))));
    iris = ids[0]!;
    stored = (await triples.insertTriples(rows(MANY))).map((triple) => triple.id);
  }, 60_000);
  afterAll(async () => { await moduleRef?.close(); });

  /** n triples: IRI i, IRI 0, IRI i + 1. */
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ subjectValueListId: iris[i]!, predicateValueListId: iris[0]!, objectValueListId: iris[i + 1]! }));
  const typed = (inputs: ValueStorageInput[]) => {
    const resolved = inputs.map((input) => resolveOneDbWriteMapping(input));
    return { mapping: resolved[0]!.mapping, writes: resolved.map(({ rawValue, qualifier }) => ({ rawValue, ...(qualifier !== undefined ? { qualifier } : {}) })) };
  };
  async function store(inputs: ValueStorageInput[]): Promise<string[]> {
    const { mapping, writes } = typed(inputs);
    const valueIds = (await values.insertTypedValues(recorded, mapping, writes)).map((row) => row.id);
    const listed = new Map((await values.insertValueLists(recorded, mapping.dataTypeId, valueIds)).map((row) => [row.valueId, row.id]));
    return valueIds.map((id) => listed.get(id)!);
  }
  const iriTerms = (n: number): CoreTerm[] => Array.from({ length: n }, (_, i) => ({ type: 'iri', value: `${EX}${i}` }));
  const literalTerms = (n: number): CoreTerm[] => Array.from({ length: n }, (_, i) => ({ type: 'literal', value: `text ${i}`, datatype: RDF + 'langString', language: i % 2 ? 'nl' : 'en' }));
  const terms = (n: number): CoreTerm[] => [...iriTerms(n), ...literalTerms(n)];

  /** Each method with a statement for a list, called with n inputs. */
  const FOR_A_LIST: Record<string, (n: number) => Promise<unknown>> = {
    'TripleRepository.insertTriples': (n) => triples.insertTriples(rows(n)),
    'TripleRepository.findMany': async (n) => {
      const ids = iris.slice(0, n);
      await triples.findByIds(stored.slice(0, n));
      await triples.findBySubjects(ids);
      await triples.findByFilters({ subjectValueListIds: ids, predicateValueListIds: ids, objectValueListIds: ids, limit: 10, offset: 0 });
    },
    // The objects of a pattern; the number of patterns has a test of its own.
    'TripleRepository.findSubjectIdsMatchingPatterns': (n) => triples.findSubjectIdsMatchingPatterns([{ predicateValueListIds: iris.slice(0, n), objectValueListIds: iris.slice(0, n) }], 10),
    ...Object.fromEntries(Object.entries(KINDS).flatMap(([kind, input]) => {
      const inputs = (n: number) => typed(Array.from({ length: n }, (_, i) => input(i)));
      return [
        [`OneDbValueRepository.insertTypedValues (${kind})`, (n: number) => values.insertTypedValues(recorded, inputs(n).mapping, inputs(n).writes)],
        [`OneDbValueRepository.findValueListIdsByExactValues (${kind})`, (n: number) => values.findValueListIdsByExactValues(inputs(n).mapping, inputs(n).writes)],
        [`OneDbValueRepository.findStoredValuesByIds (${kind})`, (n: number) => values.findStoredValuesByIds(inputs(n).mapping, iris.slice(0, n))],
      ];
    })),
    'OneDbValueRepository.readBackReals': (n) => values.readBackReals(recorded, Array.from({ length: n }, (_, i) => i)),
    'OneDbValueRepository.insertValueLists': (n) => values.insertValueLists(recorded, typed([KINDS.iri!(0)]).mapping.dataTypeId, iris.slice(0, n)),
    'OneDbValueRepository.findValueListsByIds': (n) => values.findValueListsByIds(iris.slice(0, n)),
    'CoreDatasetRepository.readByIds': (n) => dataset.readByIds(recorded, stored.slice(0, n)),
    'CoreDatasetRepository.reader': async (n) => {
      const reader = dataset.reader();
      expect(await reader.triplesOfSubjects(terms(n))).toHaveLength(n);
      expect(await reader.triplesWithObjects(iriTerms(n).map((term) => term.value), [...terms(n), { type: 'iri', value: `${EX}${n}` }])).toHaveLength(n);
    },
    'CoreDatasetRepository.storedIris': (n) => dataset.reader().triplesOfSubjects(iriTerms(n)),
    'CoreDatasetRepository.touchesStoredShapes': (n) => dataset.touchesStoredShapes(recorded, iriTerms(n).map((term) => term.value), iriTerms(n).map((term) => term.value)),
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

  it.each(Object.keys(FOR_A_LIST))('%s has the same statements for 1 and for 1,000 inputs', async (name) => {
    const one = await statementsOf(() => FOR_A_LIST[name]!(1));
    expect(one.length).toBeGreaterThan(0);
    expect(await statementsOf(() => FOR_A_LIST[name]!(MANY))).toEqual(one);
  });

  it('the reads of the stored shapes have the same statements for 1 and for 1,000 shapes', async () => {
    const [type, nodeShape, targetClass, property, path] = await store([RDF + 'type', SH + 'NodeShape', SH + 'targetClass', SH + 'property', SH + 'path'].map((value) => ({ type: 'uri', value })));
    const seen: Record<string, string[][]> = {};
    for (const n of [1, MANY]) {
      // Shape i is a node shape and the property shape of the shape before it.
      await triples.insertTriples(Array.from({ length: n }, (_, i) => [[type, nodeShape], [targetClass, iris[0]], [property, iris[(i + 1) % n]], [path, iris[0]]]
        .map(([predicate, object]) => ({ subjectValueListId: iris[i]!, predicateValueListId: predicate!, objectValueListId: object! }))).flat());
      for (const [name, read] of Object.entries(FOR_STORED_SHAPES)) (seen[name] ??= []).push(await statementsOf(read));
    }
    for (const [name, [one, many]] of Object.entries(seen)) {
      expect(one!.length, name).toBeGreaterThan(0);
      expect(many, name).toEqual(one);
    }
  });

  it('the subject search adds two array parameters for a pattern, of which it takes at most TRIPLE_SEARCH_MAX_PATTERNS', async () => {
    const pattern = { predicateValueListIds: [iris[0]!], objectValueListIds: [iris[1]!] };
    const of = async (n: number) => (await statementsOf(() => triples.findSubjectIdsMatchingPatterns(Array.from({ length: n }, () => pattern), 10))).map(placeholders);
    expect(await of(1)).toEqual([3]);
    expect(await of(50)).toEqual([101]);
  });

  it('every method with a statement is listed here', () => {
    const methods = Object.values(REPOSITORIES).flatMap((repository) => Object.entries(Object.getOwnPropertyDescriptors(repository.prototype))
      .filter(([, { value }]) => typeof value === 'function' && /\.query\s*(<[^(]*>)?\(/.test(String(value)))
      .map(([name]) => `${repository.name}.${name}`)).filter((name) => !name.endsWith('.constructor'));
    const listed = [...Object.keys(FOR_A_LIST).map((name) => name.split(' ')[0]!), ...Object.keys(FOR_STORED_SHAPES), ...WITHOUT_A_LIST];
    expect([...new Set(listed)].sort()).toEqual(methods.sort());
  });

  it('every file with statements is listed here', () => {
    const files = (readdirSync('src', { recursive: true, encoding: 'utf8' })).map((path) => `src/${path.replaceAll('\\', '/')}`).filter((path) => SQL_FILES.test(path));
    expect(files.sort()).toEqual([
      ...Object.keys(REPOSITORIES),
      // Runs the statements of the others, and its own for a transaction and /health; it takes no list.
      'src/infrastructure/db/database.service.ts',
      // The port that onedb-subject-graph.repository.ts implements: an interface.
      'src/validation/shacl/subject-graph.repository.ts',
    ].sort());
  });
});
