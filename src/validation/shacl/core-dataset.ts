import { createHash } from 'node:crypto';
import { Injectable, Inject } from '@nestjs/common';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import { ValueLookupService } from '../../infrastructure/onedb-values/value-lookup.service';
import { resolveOneDbWriteMapping } from '../../infrastructure/onedb-values/one-db-value.mapping';
import type { ValueStorageInput } from '../../infrastructure/onedb-values/one-db-value.types';
import { IRI_TERMS, parseLiteralValue } from '../../domain/datatypes/literal-datatypes';
import { InvalidValueError } from '../../domain/invalid-value.error';
import { normalizeLanguageTag } from '../../domain/rdf/rdf-language-tag';
import { inferRdfSemanticsFromStoredValue } from '../../infrastructure/onedb-values/stored-value-semantics';
import {
  literalDatatypeOfIri,
  rdfDatatypeNameToIri,
  rdfDatatypeToIri,
} from '../../domain/rdf/rdf-datatype-registry';
import type { TripleCreateInput } from '../../domain/triples/triple-values';
import { termKey, UnreadableNode, type GraphReader } from './core-incremental';
import { listMembers, walkList, type ListGraph } from './rdf-list';
import {
  LIST_PARAMETERS,
  LOGICAL_PARAMETERS,
  PATH_OPERATORS,
  SHACL_CORE_PARAMETERS,
  SHACL_EXTENSION_ROOTS,
  SHACL_REFUSED_CLASSES,
  SHAPE_REFERENCES,
} from './shacl-constructs';
import {
  OWL_IMPORTS,
  RDF_FIRST,
  RDF_REST,
  RDF_TYPE,
  RDFS_SUBCLASS_OF,
  SH_NODE_SHAPE_URI,
  SH_PROPERTY_SHAPE_URI,
  SHACL_NAMESPACE,
  XSD_STRING,
} from './shacl.constants';
import { validationUnavailable } from './validation-errors';
import { ValueSet } from './value-set';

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

const SH = SHACL_NAMESPACE;
/** Predicates whose triples belong to shapes or their ontology, besides the sh: terms. */
const SHAPE_PREDICATES = [RDF_FIRST, RDF_REST, RDFS_SUBCLASS_OF, OWL_IMPORTS];
const SELECT_ROWS =
  'SELECT "id"::text, "subjectId"::text, "predicateId"::text, "objectId"::text FROM "Triples"';
const LOGICAL = new Set(LOGICAL_PARAMETERS);
/**
 * The predicates that make their subject a shape for the validation worker, and its two shape
 * classes.
 */
const SHAPE_PARAMETERS = new Set(
  [...SHACL_CORE_PARAMETERS, ...SHACL_EXTENSION_ROOTS].map((name) => SH + name),
);
const SHAPE_CLASSES = [SH_NODE_SHAPE_URI, SH_PROPERTY_SHAPE_URI];
/**
 * Declarations the worker refuses wherever they are stored; their triples are returned as they are.
 */
const REFUSED_CLASSES = SHACL_REFUSED_CLASSES.map((name) => SH + name);
/**
 * The terms of the triples that make up shapes and their ontology, which the fingerprint of the
 * stored shapes counts: the predicates that make their subject a shape for the worker, the two
 * shape classes, the classes the worker refuses, and the list, subclass and import predicates.
 * Another IRI of the SHACL namespace decides no shape: the worker refuses a shape with another
 * `sh:` predicate (worker/shapes.ts), and anywhere else such a triple is data, or an annotation of
 * a node of the shapes, as a triple with any other predicate is.
 */
export const SHAPE_FINGERPRINT_TERMS: readonly string[] = [
  ...SHAPE_PARAMETERS,
  ...SHAPE_CLASSES,
  ...REFUSED_CLASSES,
  ...SHAPE_PREDICATES,
];

/** What a node is to the shapes; a node can be several of these at once, and is walked as each. */
type Role = 'shape' | 'path' | 'list' | 'shape list' | 'path list';

/**
 * The subjects whose triples make up the shapes, from the triples with SHACL, list and subclass
 * predicates: the closure the validation worker's shape check walks (worker/shapes.ts). The
 * roots are the worker's: a subject with a SHACL Core parameter or a predicate of an unsupported
 * extension, or typed `sh:NodeShape` or `sh:PropertyShape`. Each node is walked once per role,
 * whatever the order of the triples, and with a work list rather than recursion, so deep paths and
 * long lists do not exhaust the stack. The subjects of `owl:imports` and of the SHACL classes the
 * worker refuses (`SHACL_REFUSED_CLASSES`) are returned with their triples, not walked: the worker
 * refuses a store that holds them. IRIs only: the worker also counts a literal subject with a SHACL
 * parameter as a shape, which names no node of the store.
 */
export function shapeNodes(structure: readonly CoreTriple[]): ValueSet {
  // Each node is a number, the subjects first, so that no key is longer than VALUE_KEY_MAX_LENGTH
  // (value-set.ts).
  const numbers = new ValueSet();
  const bySubject: CoreTriple[][] = [];
  for (const triple of structure) {
    if (triple.subject.type !== 'iri') continue;
    (bySubject[numbers.add(triple.subject.value)] ??= []).push(triple);
  }
  const triplesOf = (node: string) => bySubject[numbers.add(node)] ?? [];
  const objects = (node: string, predicate: string) =>
    triplesOf(node)
      .filter((t) => t.predicate.value === predicate && t.object.type === 'iri')
      .map((t) => t.object.value);

  const result = new ValueSet();
  const walked = new Map<Role, Set<number>>();
  const work: Array<[Role, string]> = [];
  const add = (role: Role, node: string) => {
    const seen = walked.get(role) ?? walked.set(role, new Set()).get(role)!;
    const number = numbers.add(node);
    if (!seen.has(number)) {
      seen.add(number);
      work.push([role, node]);
    }
  };
  const graph: ListGraph<CoreTerm> = {
    objects: (node, predicate) =>
      triplesOf(node.value)
        .filter((t) => t.predicate.value === predicate)
        .map((t) => t.object),
    isLiteral: (term) => term.type === 'literal',
    key: (node) => numbers.add(node.value),
  };
  // The nodes the walk reaches, and its members as `member`, as the worker's shapeStructure takes a
  // list (rdf-list.ts).
  const list = (head: string, member: Role | undefined) => {
    const walk = walkList<CoreTerm>({ type: 'iri', value: head }, graph);
    for (const { node } of walk.nodes) result.add(node.value);
    if (member)
      for (const first of listMembers(walk)) if (first.type === 'iri') add(member, first.value);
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
    if (role === 'list') list(node, undefined);
    else if (role === 'shape list') list(node, 'shape');
    else if (role === 'path list') list(node, 'path');
    else if (role === 'path') {
      // An IRI without path triples is a predicate path; a node with rdf:first is a sequence.
      if (objects(node, RDF_FIRST).length > 0) {
        add('path list', node);
        continue;
      }
      const operator = triplesOf(node).find(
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
      for (const triple of triplesOf(node)) {
        if (triple.object.type !== 'iri') continue;
        const predicate = triple.predicate.value;
        if (SHAPE_REFERENCES.includes(predicate)) add('shape', triple.object.value);
        else if (LIST_PARAMETERS.includes(predicate))
          add(LOGICAL.has(predicate) ? 'shape list' : 'list', triple.object.value);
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
        const wantedPredicates = new ValueSet(predicates),
          wantedIris = new ValueSet(iriNodes);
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
   * A fingerprint of the triples that make up shapes and their ontology: the count and the highest
   * ID of the triples with one of `SHAPE_FINGERPRINT_TERMS` as predicate or object. Stored triples
   * are never changed in place and new ones get higher IDs, so any change to them changes the count
   * or the highest ID. It looks the terms up by their IRIs, through the index on the values of
   * `dtIri`, and then the triples through the indexes on `"predicateId"` and `"objectId"`, with the
   * IDs of the terms as values, so that the planner sees how many triples each one has; without an
   * executor, both in one read-only snapshot.
   */
  async shapeFingerprint(executor?: QueryExecutor): Promise<string> {
    // Two statements, so one snapshot: a shape write that commits in between must not mix two
    // states.
    if (!executor)
      return this.database.transaction((snapshot) => this.shapeFingerprint(snapshot), {
        readOnlySnapshot: true,
      });
    const terms = (await this.storedIris(executor, SHAPE_FINGERPRINT_TERMS)).map((iri) => iri.id);
    if (terms.length === 0) return '0:0';
    const { rows } = await executor.query<{ count: string; max: string }>(
      `SELECT count(*)::text AS "count", coalesce(max("id"), 0)::text AS "max" FROM (
         SELECT "id" FROM "Triples" WHERE "predicateId" = ANY($1::bigint[])
         UNION
         SELECT "id" FROM "Triples" WHERE "objectId" = ANY($1::bigint[])) AS "shape"`,
      [terms],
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
      [this.iriDataTypeId, [...new ValueSet(iris)]],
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
    value.datatype ??
    (semantics.rdfDatatype ? rdfDatatypeNameToIri(semantics.rdfDatatype) : undefined);
  return {
    type: semantics.rdfTermType,
    value: String(value.rawValue),
    ...(semantics.rdfTermType === 'literal' && datatype ? { datatype } : {}),
    ...(semantics.language !== undefined ? { language: semantics.language } : {}),
  };
}

/**
 * The storage input of a literal term, the inverse of {@link storedTerm}: a language-tagged literal
 * goes to its table with its language, a literal of a datatype with a table of its own to that
 * table, with the value that the parse of its datatype gives (#140), and any other literal is a
 * typed literal, looked up as stored. A literal that the parse refuses throws
 * {@link UnreadableNode}. Stored literals can read back in such a form: a float that an earlier
 * version stored as infinity reads back as "INF", which the parse refuses; a dateTime after the
 * year 9999 that an older version wrote, or a date before the common era that SQL outside the API
 * wrote, have no form the parse takes.
 */
export function literalStorageInput(term: CoreTerm): ValueStorageInput {
  try {
    if (term.language) {
      const language = normalizeLanguageTag(term.language);
      if (language === undefined) throw new InvalidValueError('not a language tag');
      return { type: 'langString', value: term.value, language };
    }
    const iri = term.datatype ?? XSD_STRING;
    const datatype = literalDatatypeOfIri(iri);
    if (datatype === undefined || datatype.storedAs === 'typedLiteral')
      return {
        type: 'typedLiteral',
        value: term.value,
        datatype: IRI_TERMS.parse(iri, 'datatype'),
      };
    return {
      type: datatype.storedAs,
      value: parseLiteralValue(datatype, term.value, 'literal'),
    } as ValueStorageInput;
  } catch (error) {
    if (!(error instanceof InvalidValueError)) throw error;
    throw new UnreadableNode('A literal has no form that the parse of its datatype takes');
  }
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
