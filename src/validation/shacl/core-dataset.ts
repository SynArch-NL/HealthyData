import { createHash } from 'node:crypto';
import { Injectable, Inject } from '@nestjs/common';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import { ValueLookupService } from '../../infrastructure/onedb-values/value-lookup.service';
import { resolveOneDbWriteMapping } from '../../infrastructure/onedb-values/one-db-value.mapping';
import type { ValueStorageInput } from '../../infrastructure/onedb-values/one-db-value.types';
import { defaultRdfSemanticsForDatatype } from '../../domain/rdf/rdf-term-semantics';
import { inferRdfSemanticsFromStoredValue } from '../../infrastructure/onedb-values/stored-value-semantics';
import { rdfDatatypeToIri } from '../../domain/rdf/rdf-datatype-registry';
import {
  TRIPLE_RAW_DATATYPES,
  type TripleCreateInput,
  type TripleRawDatatype,
} from '../../domain/triples/triple-values';
import { termKey, UnreadableNode, type GraphReader } from './core-incremental';
import { RDF_FIRST, RDF_REST, SHACL_NAMESPACE } from './core-read-patterns';
import {
  SHACL_CORE_PARAMETERS,
  SHACL_EXTENSION_ROOTS,
  SHACL_REFUSED_CLASSES,
} from './shacl-core-parameters';
import { validationUnavailable } from './validation-errors';

/** An RDF term; `language` is the lower-case tag of an `rdf:langString` literal. */
export type CoreTerm = {
  type: 'iri' | 'literal';
  value: string;
  datatype?: string;
  language?: string;
};
export type CoreTriple = { id: string; subject: CoreTerm; predicate: CoreTerm; object: CoreTerm };
export const validationLock = 'SELECT pg_advisory_xact_lock(184702, 1)';

type TripleRow = { id: string; subjectId: string; predicateId: string; objectId: string };
type StoredValue = Awaited<ReturnType<ValueReadService['readValue']>>;

const SH = 'http://www.w3.org/ns/shacl#';
const STRING_DATATYPE = 'http://www.w3.org/2001/XMLSchema#string';
/** Predicates whose triples belong to shapes or their ontology, besides the sh: terms. */
const SHAPE_PREDICATES = [
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#first',
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest',
  'http://www.w3.org/2000/01/rdf-schema#subClassOf',
  'http://www.w3.org/2002/07/owl#imports',
];
const SELECT_ROWS =
  'SELECT "id"::text, "subjectId"::text, "predicateId"::text, "objectId"::text FROM "Triples"';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDF_NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil';
const RDFS_SUBCLASS_OF = 'http://www.w3.org/2000/01/rdf-schema#subClassOf';
/** SHACL parameters whose object is a shape. */
const SHAPE_REFERENCES = ['property', 'node', 'not', 'qualifiedValueShape'].map(
  (name) => SH + name,
);
/** SHACL parameters whose object is an RDF list; for the logical ones its members are shapes. */
const LIST_PARAMETERS = ['and', 'or', 'xone', 'in', 'languageIn', 'ignoredProperties'].map(
  (name) => SH + name,
);
const LOGICAL_PARAMETERS = new Set(['and', 'or', 'xone'].map((name) => SH + name));
const PATH_OPERATORS = [
  'inversePath',
  'alternativePath',
  'zeroOrMorePath',
  'oneOrMorePath',
  'zeroOrOnePath',
].map((name) => SH + name);
/**
 * The predicates that make their subject a shape for the validation worker, and its two shape
 * classes.
 */
const SHAPE_PARAMETERS = new Set(
  [...SHACL_CORE_PARAMETERS, ...SHACL_EXTENSION_ROOTS].map((name) => SH + name),
);
const SHAPE_CLASSES = [SH + 'NodeShape', SH + 'PropertyShape'];
/**
 * Declarations the worker refuses wherever they are stored; their triples are returned as they are.
 */
const REFUSED_CLASSES = SHACL_REFUSED_CLASSES.map((name) => SH + name);
const OWL_IMPORTS = 'http://www.w3.org/2002/07/owl#imports';

/** What a node is to the shapes; a node can be several of these at once, and is walked as each. */
type Role = 'shape' | 'path' | 'list' | 'shape list' | 'path list';

/**
 * The subjects whose triples make up the shapes, from the triples with SHACL, list and subclass
 * predicates: the closure the validation worker's shape check walks (core-worker-source.ts). The
 * roots are the worker's: a subject with a SHACL Core parameter or a predicate of an unsupported
 * extension, or typed `sh:NodeShape` or `sh:PropertyShape`. Each node is walked once per role,
 * whatever the order of the triples, and with a work list rather than recursion, so deep paths and
 * long lists do not exhaust the stack. The subjects of `owl:imports` and of the SHACL classes the
 * worker refuses (`SHACL_REFUSED_CLASSES`) are returned with their triples, not walked: the worker
 * refuses a store that holds them. IRIs only: the worker also counts a literal subject with a SHACL
 * parameter as a shape, which names no node of the store.
 */
export function shapeNodes(structure: readonly CoreTriple[]): Set<string> {
  const bySubject = new Map<string, CoreTriple[]>();
  for (const triple of structure) {
    if (triple.subject.type !== 'iri') continue;
    const list = bySubject.get(triple.subject.value);
    if (list) list.push(triple);
    else bySubject.set(triple.subject.value, [triple]);
  }
  const objects = (node: string, predicate: string) =>
    (bySubject.get(node) ?? [])
      .filter((t) => t.predicate.value === predicate && t.object.type === 'iri')
      .map((t) => t.object.value);

  const result = new Set<string>();
  const walked = new Map<Role, Set<string>>();
  const work: Array<[Role, string]> = [];
  const add = (role: Role, node: string) => {
    const seen = walked.get(role) ?? walked.set(role, new Set()).get(role)!;
    if (!seen.has(node)) {
      seen.add(node);
      work.push([role, node]);
    }
  };
  const walkList = (head: string, member: Role | undefined) => {
    const seen = new Set<string>();
    for (
      let node: string | undefined = head;
      node !== undefined && node !== RDF_NIL && !seen.has(node);
      node = objects(node, RDF_REST)[0]
    ) {
      seen.add(node);
      result.add(node);
      if (member) for (const first of objects(node, RDF_FIRST)) add(member, first);
    }
  };

  for (const triple of structure) {
    if (triple.subject.type !== 'iri') continue;
    const predicate = triple.predicate.value;
    if (predicate === RDFS_SUBCLASS_OF || predicate === OWL_IMPORTS)
      result.add(triple.subject.value);
    else if (
      predicate === RDF_TYPE &&
      triple.object.type === 'iri' &&
      REFUSED_CLASSES.includes(triple.object.value)
    )
      result.add(triple.subject.value);
    else if (predicate.startsWith(SH) && SHAPE_PARAMETERS.has(predicate))
      add('shape', triple.subject.value);
    else if (
      predicate === RDF_TYPE &&
      triple.object.type === 'iri' &&
      SHAPE_CLASSES.includes(triple.object.value)
    )
      add('shape', triple.subject.value);
  }

  for (let next = work.pop(); next; next = work.pop()) {
    const [role, node] = next;
    if (role === 'list') walkList(node, undefined);
    else if (role === 'shape list') walkList(node, 'shape');
    else if (role === 'path list') walkList(node, 'path');
    else if (role === 'path') {
      // An IRI without path triples is a predicate path; a node with rdf:first is a sequence.
      if (objects(node, RDF_FIRST).length > 0) {
        add('path list', node);
        continue;
      }
      const operator = (bySubject.get(node) ?? []).find(
        (t) => PATH_OPERATORS.includes(t.predicate.value) && t.object.type === 'iri',
      );
      if (!operator) continue;
      result.add(node);
      add(
        operator.predicate.value === SH + 'alternativePath' ? 'path list' : 'path',
        operator.object.value,
      );
    } else {
      result.add(node);
      for (const triple of bySubject.get(node) ?? []) {
        if (triple.object.type !== 'iri') continue;
        const predicate = triple.predicate.value;
        if (SHAPE_REFERENCES.includes(predicate)) add('shape', triple.object.value);
        else if (LIST_PARAMETERS.includes(predicate))
          add(LOGICAL_PARAMETERS.has(predicate) ? 'shape list' : 'list', triple.object.value);
        else if (predicate === SH + 'path') add('path', triple.object.value);
      }
    }
  }
  return result;
}

@Injectable()
export class CoreDatasetRepository {
  /** The valueList data type of the IRI table. */
  private readonly iriDataTypeId = resolveOneDbWriteMapping({
    type: 'uri',
    value: 'urn:healthydata:iri',
  }).mapping.dataTypeId;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ValueReadService) private readonly values: ValueReadService,
    @Inject(ValueLookupService) private readonly lookup: ValueLookupService,
  ) {}

  /** The whole dataset. */
  async read(executor: QueryExecutor = this.database, limit = 250000): Promise<CoreTriple[]> {
    const { rows } = await executor.query<TripleRow>(`${SELECT_ROWS} ORDER BY "id" LIMIT $1`, [
      limit + 1,
    ]);
    if (rows.length > limit)
      throw validationUnavailable('ValidationResourceLimit', 'SHACL dataset triple limit exceeded');
    return this.toCoreTriples(rows, executor);
  }

  /** The number of stored triples, as a full read counts them. */
  async count(executor: QueryExecutor = this.database): Promise<number> {
    const { rows } = await executor.query<{ count: string }>(
      'SELECT count(*)::text AS "count" FROM "Triples"',
    );
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * The last value of the identity of `Triples`: a write's new triples get higher IDs, so a write
   * that reads it under the validation lock before it inserts can tell its new triples from stored
   * ones that it sent again (the insert returns the stored ID of a triple that exists).
   */
  async lastTripleId(executor: QueryExecutor): Promise<string> {
    const { rows } = await executor.query<{ id: string }>(
      `SELECT coalesce(pg_sequence_last_value(pg_get_serial_sequence('"Triples"', 'id')::regclass), 0)::text AS "id"`,
    );
    return rows[0]?.id ?? '0';
  }

  /** The stored triples with the given IDs. */
  async readByIds(executor: QueryExecutor, ids: readonly string[]): Promise<CoreTriple[]> {
    if (ids.length === 0) return [];
    const { rows } = await executor.query<TripleRow>(
      `${SELECT_ROWS} WHERE "id" = ANY($1::bigint[]) ORDER BY "id"`,
      [[...ids]],
    );
    return this.toCoreTriples(rows, executor);
  }

  /**
   * Reads the stored dataset by subject and by object, for incremental validation. A node is found
   * by its term: an IRI by its IRI, a literal by the value that the storage mapping writes for it,
   * as a write looks it up to reuse it (see {@link literalStorageInput}). The triples are then kept
   * by term, because the database compares some values more loosely than RDF compares terms.
   */
  reader(executor: QueryExecutor = this.database): GraphReader {
    return {
      triplesOfSubjects: async (nodes) => {
        const iris = nodes.filter((node) => node.type === 'iri').map((node) => node.value);
        const ids = [
          ...(await this.storedIris(executor, iris)).map((iri) => iri.id),
          ...(await this.literalIds(executor, nodes)),
        ];
        if (ids.length === 0) return [];
        const { rows } = await executor.query<TripleRow>(
          `${SELECT_ROWS} WHERE "subjectId" = ANY($1::bigint[]) ORDER BY "id"`,
          [ids],
        );
        const wanted = new Set(nodes.map(termKey));
        return (await this.toCoreTriples(rows, executor)).filter((triple) =>
          wanted.has(termKey(triple.subject)),
        );
      },
      triplesWithObjects: async (predicates, nodes) => {
        if (predicates.length === 0 || nodes.length === 0) return [];
        // One lookup for the predicates and the IRI nodes together, then one per value table of the
        // literal nodes: the executor can be a transaction's client, which runs one query at a
        // time.
        const iriNodes = nodes.filter((node) => node.type === 'iri').map((node) => node.value);
        const stored = await this.storedIris(executor, [...predicates, ...iriNodes]);
        const wantedPredicates = new Set(predicates),
          wantedIris = new Set(iriNodes);
        const predicateIds = stored
          .filter((iri) => wantedPredicates.has(iri.value))
          .map((iri) => iri.id);
        const objectIds = [
          ...stored.filter((iri) => wantedIris.has(iri.value)).map((iri) => iri.id),
          ...(await this.literalIds(executor, nodes)),
        ];
        if (predicateIds.length === 0 || objectIds.length === 0) return [];
        const { rows } = await executor.query<TripleRow>(
          `${SELECT_ROWS} WHERE "predicateId" = ANY($1::bigint[]) AND "objectId" = ANY($2::bigint[]) ORDER BY "id"`,
          [predicateIds, objectIds],
        );
        const wanted = new Set(nodes.map(termKey));
        return (await this.toCoreTriples(rows, executor)).filter((triple) =>
          wanted.has(termKey(triple.object)),
        );
      },
    };
  }

  /**
   * A fingerprint of the triples that make up shapes and their ontology: SHACL terms as predicate
   * or object, RDF lists, `rdfs:subClassOf` and `owl:imports`. Stored triples are never changed in
   * place and new ones get higher IDs, so any change to them changes the count or the highest ID.
   */
  async shapeFingerprint(executor: QueryExecutor = this.database): Promise<string> {
    const { rows } = await executor.query<{ count: string; max: string }>(
      `WITH "terms" AS (
         SELECT "v"."id" FROM "valueList" AS "v" INNER JOIN "dtIri" AS "s" ON "s"."id" = "v"."valueId"
         WHERE "v"."dataTypeId" = $1 AND ("s"."value" LIKE $2 OR "s"."value" = ANY($3::text[])))
       SELECT count(*)::text AS "count", coalesce(max("t"."id"), 0)::text AS "max" FROM "Triples" AS "t"
       WHERE "t"."predicateId" IN (SELECT "id" FROM "terms") OR "t"."objectId" IN (SELECT "id" FROM "terms")`,
      [this.iriDataTypeId, SH + '%', SHAPE_PREDICATES],
    );
    return `${rows[0]?.count ?? '0'}:${rows[0]?.max ?? '0'}`;
  }

  /**
   * Whether one of the subjects is part of the stored shapes, for the `shapes:write` scope: it has
   * a triple with a SHACL predicate or SHACL IRI object (a shape, a path node), or it is a node of
   * an RDF list that hangs, directly or through enclosing lists, from a triple with a SHACL
   * predicate: the list of `sh:in` or `sh:and`, a sequence `sh:path`, the list under
   * `sh:inversePath` or `sh:alternativePath`, a sequence nested in a sequence. The lists are walked
   * back over `rdf:rest` (to the head) and `rdf:first` (to the enclosing list). A subject counts as
   * a list node when it has a stored `rdf:first` or `rdf:rest`, or when it is in `listSubjects`
   * (list nodes of the change). A class or a property that a shape names is not part of it. Only an
   * IRI object counts: the IRI table holds IRIs alone, so the string literal
   * "http://www.w3.org/ns/shacl#NodeShape" does not make its subject a shape. Reads the triples of
   * the subjects and the list chains behind their list nodes, through the indexes on the `Triples`
   * columns.
   */
  async touchesStoredShapes(
    executor: QueryExecutor,
    subjects: readonly string[],
    listSubjects: readonly string[] = [],
  ): Promise<boolean> {
    if (subjects.length === 0) return false;
    const { rows } = await executor.query<{ touches: boolean }>(
      `WITH RECURSIVE
         "listPredicates" AS (
           SELECT v."id" FROM "valueList" AS v INNER JOIN "dtIri" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" = ANY($4::text[])),
         "nodes" AS (
           SELECT v."id" FROM "valueList" AS v INNER JOIN "dtIri" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" = ANY($2::text[])),
         "listNodes" AS (
           SELECT v."id" FROM "valueList" AS v INNER JOIN "dtIri" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" = ANY($3::text[])
           UNION
           SELECT t."subjectId" FROM "Triples" AS t
           WHERE t."subjectId" IN (SELECT "id" FROM "nodes") AND t."predicateId" IN (SELECT "id" FROM "listPredicates")),
         "chain" ("node") AS (
           SELECT "id" FROM "listNodes"
           UNION
           SELECT t."subjectId" FROM "chain" AS c INNER JOIN "Triples" AS t ON t."objectId" = c."node"
           WHERE t."predicateId" IN (SELECT "id" FROM "listPredicates"))
       SELECT (
         EXISTS (
           SELECT 1 FROM "Triples" AS t
           INNER JOIN "valueList" AS v ON v."id" = t."predicateId" INNER JOIN "dtIri" AS s ON s."id" = v."valueId"
           WHERE t."subjectId" IN (SELECT "id" FROM "nodes") AND v."dataTypeId" = $1 AND s."value" LIKE $5)
         OR EXISTS (
           SELECT 1 FROM "Triples" AS t
           INNER JOIN "valueList" AS v ON v."id" = t."objectId" INNER JOIN "dtIri" AS s ON s."id" = v."valueId"
           WHERE t."subjectId" IN (SELECT "id" FROM "nodes") AND v."dataTypeId" = $1 AND s."value" LIKE $5)
         OR EXISTS (
           SELECT 1 FROM "Triples" AS t
           INNER JOIN "valueList" AS v ON v."id" = t."predicateId" INNER JOIN "dtIri" AS s ON s."id" = v."valueId"
           WHERE t."objectId" IN (SELECT "node" FROM "chain") AND v."dataTypeId" = $1 AND s."value" LIKE $5)
       ) AS "touches"`,
      [
        this.iriDataTypeId,
        [...new Set(subjects)],
        [...new Set(listSubjects)],
        [RDF_FIRST, RDF_REST],
        SHACL_NAMESPACE + '%',
      ],
    );
    return rows[0]?.touches === true;
  }

  /**
   * The triples of the stored shapes, as the validation worker collects them, without validating:
   * all triples of every shape (a subject with a SHACL Core parameter, or typed `sh:NodeShape` or
   * `sh:PropertyShape`), of the shapes they name (`sh:property`, `sh:node`, `sh:not`,
   * `sh:qualifiedValueShape`, the members of `sh:and`, `sh:or`, `sh:xone`), of the nodes of their
   * RDF lists and of their path nodes, and every `rdfs:subClassOf` triple with all triples of its
   * subject (see `shapeNodes`, which also names the one difference with the worker). Reads the
   * triples with those predicates first, at most `limit` (SHACL_MAX_DATA_TRIPLES, as a full read;
   * 503 ValidationResourceLimit above it), then the triples of the nodes found; without an
   * executor, both in one read-only snapshot. Only the first read is capped: the second reads the
   * triples of the shape nodes, a part of a store that validated writes keep below the same limit.
   */
  async readShapeTriples(limit: number, executor?: QueryExecutor): Promise<CoreTriple[]> {
    // Two phases, so one snapshot: a shape write that commits in between must not mix two states.
    if (!executor)
      return this.database.transaction((snapshot) => this.readShapeTriples(limit, snapshot), {
        readOnlySnapshot: true,
      });
    const { rows } = await executor.query<TripleRow>(
      `WITH "structure" AS (
         SELECT "v"."id", "s"."value" FROM "valueList" AS "v" INNER JOIN "dtIri" AS "s" ON "s"."id" = "v"."valueId"
         WHERE "v"."dataTypeId" = $1 AND ("s"."value" LIKE $2 OR "s"."value" = ANY($3::text[])))
       ${SELECT_ROWS} AS "t"
       WHERE "t"."predicateId" IN (SELECT "id" FROM "structure" WHERE "value" <> $4)
          OR ("t"."predicateId" IN (SELECT "id" FROM "structure" WHERE "value" = $4)
              AND "t"."objectId" IN (SELECT "id" FROM "structure" WHERE "value" = ANY($5::text[])))
       ORDER BY "t"."id" LIMIT $6`,
      [
        this.iriDataTypeId,
        SH + '%',
        [...SHAPE_PREDICATES, RDF_TYPE],
        RDF_TYPE,
        [...SHAPE_CLASSES, ...REFUSED_CLASSES],
        limit + 1,
      ],
    );
    // Lists and class hierarchies of data are read too, so the read is bounded as a full read is.
    if (rows.length > limit)
      throw validationUnavailable('ValidationResourceLimit', 'SHACL dataset triple limit exceeded');
    const structure = await this.toCoreTriples(
      rows.map((row) => ({ ...row })),
      executor,
    );
    const nodes = shapeNodes(structure);
    const triples = new Map<string, CoreTriple>();
    for (const triple of await this.reader(executor).triplesOfSubjects(
      [...nodes].map((value) => ({ type: 'iri' as const, value })),
    ))
      triples.set(triple.id, triple);
    return [...triples.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  }

  /** The valueList IDs of the stored literals among `nodes`; the IRIs among them are skipped. */
  private async literalIds(executor: QueryExecutor, nodes: readonly CoreTerm[]): Promise<string[]> {
    const literals = nodes.filter((node) => node.type === 'literal');
    if (literals.length === 0) return [];
    return (
      await this.lookup.findMatchingValueListIdsOfEach(literals.map(literalStorageInput), executor)
    ).flat();
  }

  /** The valueList IDs of the stored IRIs among `iris`, each with its IRI. */
  private async storedIris(
    executor: QueryExecutor,
    iris: readonly string[],
  ): Promise<Array<{ id: string; value: string }>> {
    if (iris.length === 0) return [];
    const { rows } = await executor.query<{ id: string; value: string }>(
      'SELECT "v"."id"::text AS "id", "s"."value" FROM "valueList" AS "v" INNER JOIN "dtIri" AS "s" ON "s"."id" = "v"."valueId" WHERE "v"."dataTypeId" = $1 AND "s"."value" = ANY($2::text[])',
      [this.iriDataTypeId, [...new Set(iris)]],
    );
    return rows;
  }

  /** The terms of rows: the table that holds a value decides its term kind and datatype. */
  private async toCoreTriples(rows: TripleRow[], executor: QueryExecutor): Promise<CoreTriple[]> {
    if (rows.length === 0) return [];
    const ids = [...new Set(rows.flatMap((row) => [row.subjectId, row.predicateId, row.objectId]))];
    const values = new Map<string, StoredValue>();
    for (let offset = 0; offset < ids.length; offset += 10000) {
      for (const value of await this.values.readValues(ids.slice(offset, offset + 10000), executor))
        values.set(value.valueListId, value);
    }
    const term = (id: string): CoreTerm => storedTerm(values.get(id)!);
    return rows.map((row) => ({
      id: row.id,
      subject: term(row.subjectId),
      predicate: term(row.predicateId),
      object: term(row.objectId),
    }));
  }
}

/**
 * The term of a stored value: the table that holds it decides its term kind and datatype. A dry run
 * builds its planned terms the same way (`plannedReadValue`), so both judge one form.
 */
export function storedTerm(value: StoredValue): CoreTerm {
  const semantics = inferRdfSemanticsFromStoredValue(value);
  const datatype =
    value.datatype ?? (semantics.rdfDatatype ? rdfDatatypeToIri(semantics.rdfDatatype) : undefined);
  return {
    type: semantics.rdfTermType,
    value: String(value.rawValue),
    ...(semantics.rdfTermType === 'literal' && datatype ? { datatype } : {}),
    ...(semantics.language !== undefined ? { language: semantics.language } : {}),
  };
}

/** The legacy datatype of each literal datatype that has a value table of its own. */
const STORAGE_TYPES = new Map<string, TripleRawDatatype>();
for (const type of TRIPLE_RAW_DATATYPES) {
  const { rdfDatatype } = defaultRdfSemanticsForDatatype(type);
  if (rdfDatatype && !STORAGE_TYPES.has(rdfDatatypeToIri(rdfDatatype)))
    STORAGE_TYPES.set(rdfDatatypeToIri(rdfDatatype), type);
}

/**
 * The storage input of a literal term, the inverse of {@link storedTerm}: a language-tagged literal
 * goes to its table with its language, a literal of a datatype with a table of its own to that
 * table, any other literal is a typed literal. A value that the mapping refuses throws
 * {@link UnreadableNode}. Stored literals can read back in such a form: a float that an earlier
 * version stored as infinity reads back as "INF", which the mapping refuses; a dateTime after the
 * year 9999 that an older version wrote, or a date before the common era that SQL outside the API
 * wrote, have no form the mapping takes.
 */
export function literalStorageInput(term: CoreTerm): ValueStorageInput {
  const datatype = term.datatype ?? STRING_DATATYPE;
  const type = STORAGE_TYPES.get(datatype);
  let input: ValueStorageInput | undefined;
  if (term.language) input = { type: 'langString', value: term.value, language: term.language };
  else if (type === undefined) input = { type: 'typedLiteral', value: term.value, datatype };
  // A stored boolean reads back as true or false.
  else if (type === 'boolean')
    input =
      term.value === 'true' || term.value === 'false'
        ? { type, value: term.value === 'true' }
        : undefined;
  else input = { type, value: term.value } as ValueStorageInput;
  try {
    if (input !== undefined) resolveOneDbWriteMapping(input);
  } catch {
    input = undefined;
  }
  if (input === undefined)
    throw new UnreadableNode('A literal has no form that the storage mapping accepts');
  return input;
}

/**
 * The terms of a triple as given, before the storage mapping: enough to see which namespaces it
 * touches. A dry run validates `TripleService.planInserts` instead, the terms as stored.
 */
export function inputTriple(input: TripleCreateInput, id: string): CoreTriple {
  const term = (value: TripleCreateInput['object']): CoreTerm => ({
    type: value.rdfTermType,
    value: String(value.value),
    ...(value.rdfDatatype ? { datatype: rdfDatatypeToIri(value.rdfDatatype) } : {}),
    ...(value.language !== undefined ? { language: value.language } : {}),
  });
  return {
    id,
    subject: term(input.subject),
    predicate: term(input.predicate),
    object: term(input.object),
  };
}

/**
 * Hash exact, ordered stored triples of all touched subjects (including empty graphs). A subject is
 * a term: an IRI and a literal of the same spelling have two graphs, in both validation modes. The
 * hash names the subjects by value, so that of IRI subjects does not depend on how they were
 * selected.
 */
export function stateHash(triples: CoreTriple[], subjects: readonly CoreTerm[]): string {
  const touched = [...new Set(subjects.map((subject) => subject.value))].sort();
  const keys = new Set(subjects.map(termKey));
  const selected = triples
    .filter((triple) => keys.has(termKey(triple.subject)))
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify({ subjects: touched, triples: selected }))
    .digest('hex');
}
