import { NotFoundException } from '@nestjs/common';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { TripleRepository } from '../../src/infrastructure/onedb-triples/triple.repository';
import { TripleService } from '../../src/infrastructure/onedb-triples/triple.service';
import type { TripleRecord } from '../../src/infrastructure/onedb-triples/triple.types';
import { resolveOneDbWriteMapping } from '../../src/infrastructure/onedb-values/one-db-value.mapping';
import type {
  ValueReadResult,
  ValueStorageInput,
} from '../../src/infrastructure/onedb-values/one-db-value.types';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import {
  plannedReadValue,
  type ValueReadService,
} from '../../src/infrastructure/onedb-values/value-read.service';
import type { ValueStorageService } from '../../src/infrastructure/onedb-values/value-storage.service';
import { parseEnv } from '../../src/validation/env.schema';
import {
  type CoreDatasetRepository,
  type CoreTriple,
  shapeNodes,
  storedTerm,
  validationLock,
} from '../../src/validation/shacl/core-dataset';
import { termKey } from '../../src/validation/shacl/core-incremental';
import { SHACL_NAMESPACE } from '../../src/validation/shacl/core-read-patterns';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';

type Triple = Pick<
  TripleRecord,
  'subjectValueListId' | 'predicateValueListId' | 'objectValueListId'
>;

/** The predicates of `CoreDatasetRepository.shapeFingerprint` besides the SHACL terms. */
const SHAPE_PREDICATES = [
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#first',
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest',
  'http://www.w3.org/2000/01/rdf-schema#subClassOf',
  'http://www.w3.org/2002/07/owl#imports',
];
const DELETE_TRIPLES = 'DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])';

/**
 * A collaborator with some methods of the real class, which the type checker compares with that class. A
 * member that is not given fails the test by its name, so code cannot ask whether it is there.
 */
function collaborator<T extends object>(name: string, methods: Partial<T>): T {
  return new Proxy(methods, {
    get(target, member) {
      if (!(member in target))
        throw new Error(`${name}.${String(member)} is not part of the store in memory`);
      return Reflect.get(target, member) as unknown;
    },
  }) as T;
}

/**
 * `TripleService` with the real `CoreValidationService` and its worker, over a store in memory in place
 * of PostgreSQL. A transaction that throws is undone, as a `ROLLBACK` does, and a write outside the
 * transaction that holds the validation lock fails. The values go through the real storage mapping.
 */
export class InMemoryOneDb {
  /** `lock`, `commit` and `rollback`, in the order in which the transactions gave them. */
  readonly transactions: string[] = [];
  readonly triples: TripleRepository;
  readonly values: ValueReadService;
  readonly lookup: ValueLookupService;
  readonly core: CoreValidationService;
  readonly service: TripleService;
  private stored = new Map<string, ValueReadResult>();
  private rows: TripleRecord[] = [];
  private lastValueListId = 100;
  private lastTripleId = 0;
  private executor: QueryExecutor | undefined;

  constructor(incremental = false) {
    const record = (id: string) => this.rows.filter((row) => row.id === id);
    this.triples = collaborator<TripleRepository>('TripleRepository', {
      insertTriple: async (subject, predicate, object, executor) => {
        this.expectTransaction(executor);
        return this.insert({
          subjectValueListId: String(subject),
          predicateValueListId: String(predicate),
          objectValueListId: String(object),
        }).id;
      },
      // ON CONFLICT DO NOTHING stores a triple that the list names twice once, and the second
      // statement reads it for each input.
      insertTriples: async (triples, executor) => {
        this.expectTransaction(executor);
        return triples.map((triple) => this.insert(triple));
      },
      findTripleById: async (id) => record(String(id))[0] ?? null,
      findByIds: async (ids) => this.rows.filter((row) => ids.map(String).includes(row.id)),
      findBySubject: async (subject, page) =>
        pageOf(
          this.rows.filter((row) => row.subjectValueListId === String(subject)),
          page,
        ),
      findBySubjects: async (subjects) =>
        this.rows.filter((row) => subjects.map(String).includes(row.subjectValueListId)),
      findBySubjectAndPredicate: async (subject, predicate, page) =>
        pageOf(
          this.rows.filter(
            (row) =>
              row.subjectValueListId === String(subject) &&
              row.predicateValueListId === String(predicate),
          ),
          page,
        ),
      findByFilters: async (filters) => {
        const within = (ids: string[] | undefined, id: string) =>
          ids === undefined || ids.includes(id);
        const matching = this.rows.filter(
          (row) =>
            within(filters.tripleId ? [filters.tripleId] : undefined, row.id) &&
            within(filters.subjectValueListIds, row.subjectValueListId) &&
            within(filters.predicateValueListIds, row.predicateValueListId) &&
            within(filters.objectValueListIds, row.objectValueListId) &&
            (filters.cursor === undefined || Number(row.id) > Number(filters.cursor)),
        );
        const start = filters.cursor === undefined ? filters.offset : 0;
        return matching.slice(start, start + filters.limit);
      },
      findSubjectIdsMatchingPatterns: async (patterns, limit, cursor) => {
        const matches = (subject: string) =>
          patterns.every((pattern) =>
            this.rows.some(
              (row) =>
                row.subjectValueListId === subject &&
                pattern.predicateValueListIds.includes(row.predicateValueListId) &&
                pattern.objectValueListIds.includes(row.objectValueListId),
            ),
          );
        return [...new Set(this.rows.map((row) => row.subjectValueListId))]
          .filter(
            (subject) =>
              matches(subject) && (cursor === undefined || Number(subject) > Number(cursor)),
          )
          .sort((a, b) => Number(a) - Number(b))
          .slice(0, limit);
      },
    });
    const storage = collaborator<ValueStorageService>('ValueStorageService', {
      storeValueInTransaction: async (executor, input) => {
        this.expectTransaction(executor);
        return this.store(input);
      },
      storeValuesInTransaction: async (executor, inputs) => {
        this.expectTransaction(executor);
        return inputs.map((input) => this.store(input));
      },
    });
    this.lookup = collaborator<ValueLookupService>('ValueLookupService', {
      findMatchingValueListIds: async (input) => this.find(input),
      findMatchingValueListIdsOfEach: async (inputs) => inputs.map((input) => this.find(input)),
    });
    this.values = collaborator<ValueReadService>('ValueReadService', {
      readValues: async (ids) =>
        [...new Set(ids.map(String))].map((id) => {
          const value = this.stored.get(id);
          if (!value) throw new NotFoundException(`valueList record ${id} was not found`);
          return value;
        }),
      plannedReadValues: async (resolved) => resolved.map(plannedReadValue),
    });
    const datasets = collaborator<CoreDatasetRepository>('CoreDatasetRepository', {
      read: async () => this.dataset(),
      count: async () => this.rows.length,
      readByIds: async (_executor, ids) =>
        this.dataset().filter((triple) => ids.includes(triple.id)),
      lastTripleId: async (executor) => {
        this.expectTransaction(executor);
        return String(this.lastTripleId);
      },
      reader: () => ({
        triplesOfSubjects: async (nodes) => {
          const wanted = new Set(nodes.map(termKey));
          return this.dataset().filter((triple) => wanted.has(termKey(triple.subject)));
        },
        triplesWithObjects: async (predicates, nodes) => {
          const wanted = new Set(nodes.map(termKey));
          return this.dataset().filter(
            (triple) =>
              predicates.includes(triple.predicate.value) && wanted.has(termKey(triple.object)),
          );
        },
      }),
      shapeFingerprint: async () => {
        const ofShapes = (term: CoreTriple['object']) =>
          term.type === 'iri' &&
          (term.value.startsWith(SHACL_NAMESPACE) || SHAPE_PREDICATES.includes(term.value));
        const shapes = this.dataset().filter(
          (triple) => ofShapes(triple.predicate) || ofShapes(triple.object),
        );
        return `${shapes.length}:${shapes.at(-1)?.id ?? 0}`;
      },
      // The nodes the worker walks as shapes; `tests/auth.e2e-spec.ts` covers the query itself.
      touchesStoredShapes: async (_executor, subjects) => {
        const nodes = shapeNodes(this.dataset());
        return subjects.some((subject) => nodes.has(subject));
      },
    });
    const database = collaborator<DatabaseService>('DatabaseService', {
      exclusiveTransaction: async <T>(
        lock: string,
        callback: (executor: QueryExecutor) => Promise<T>,
      ): Promise<T> => {
        if (lock !== validationLock)
          throw new Error(`Another lock than the validation lock: ${lock}`);
        if (this.executor) throw new Error('A transaction inside a transaction');
        const before = { stored: new Map(this.stored), rows: [...this.rows] };
        const executor: QueryExecutor = {
          query: async (sql, params) => this.statement(sql, params) as never,
        };
        this.executor = executor;
        this.transactions.push('lock');
        try {
          const result = await callback(executor);
          this.transactions.push('commit');
          return result;
        } catch (error) {
          this.stored = before.stored;
          this.rows = before.rows;
          this.transactions.push('rollback');
          throw error;
        } finally {
          this.executor = undefined;
        }
      },
    });
    this.core = new CoreValidationService(
      datasets,
      database,
      parseEnv({
        DB_HOST: 'test',
        DB_NAME: 'test',
        DB_USER: 'test',
        DB_SSL_MODE: 'disable',
        NODE_ENV: 'test',
        TLS_MODE: 'off',
        AUTH_DISABLED: 'true',
        SHACL_INCREMENTAL_VALIDATION: String(incremental),
      }),
    );
    this.service = new TripleService(
      database,
      this.triples,
      storage,
      this.lookup,
      this.values,
      this.core,
    );
  }

  /** The stored triples with their terms. */
  dataset(): CoreTriple[] {
    const term = (id: string) => storedTerm(this.stored.get(id)!);
    return this.rows.map((row) => ({
      id: row.id,
      subject: term(row.subjectValueListId),
      predicate: term(row.predicateValueListId),
      object: term(row.objectValueListId),
    }));
  }

  /** Stops the validation worker. */
  async close(): Promise<void> {
    await this.core.onModuleDestroy();
  }

  private expectTransaction(executor: QueryExecutor | undefined): void {
    if (executor === undefined || executor !== this.executor)
      throw new Error('A write outside the transaction that holds the validation lock');
  }

  private statement(sql: string, params: readonly unknown[] = []) {
    if (sql !== DELETE_TRIPLES)
      throw new Error(`A statement the store in memory does not know: ${sql}`);
    const ids = params[0] as string[];
    this.rows = this.rows.filter((row) => !ids.includes(row.id));
    return { rows: [], rowCount: ids.length };
  }

  private insert(triple: Triple): TripleRecord {
    const same = this.rows.find(
      (row) =>
        row.subjectValueListId === triple.subjectValueListId &&
        row.predicateValueListId === triple.predicateValueListId &&
        row.objectValueListId === triple.objectValueListId,
    );
    if (same) return same;
    const row = { ...triple, id: String(++this.lastTripleId) };
    this.rows.push(row);
    return row;
  }

  private store(input: ValueStorageInput): string {
    const [existing] = this.find(input);
    if (existing !== undefined) return existing;
    const id = String(++this.lastValueListId);
    this.stored.set(id, { ...plannedReadValue(resolveOneDbWriteMapping(input)), valueListId: id });
    return id;
  }

  private find(input: ValueStorageInput): string[] {
    const wanted = plannedReadValue(resolveOneDbWriteMapping(input));
    return [...this.stored.values()]
      .filter(
        (value) =>
          value.dataTypeId === wanted.dataTypeId &&
          value.rawValue === wanted.rawValue &&
          value.datatype === wanted.datatype &&
          value.language === wanted.language,
      )
      .map((value) => value.valueListId);
  }
}

/** A page of rows in ascending id, as the repository reads it: `limit` rows after `cursor`. */
function pageOf<Row extends { id: string }>(
  rows: Row[],
  page: { limit: number; cursor?: string },
): Row[] {
  const after = BigInt(page.cursor ?? '0');

  return rows
    .filter((row) => BigInt(row.id) > after)
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    .slice(0, page.limit);
}
