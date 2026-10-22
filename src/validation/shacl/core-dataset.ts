import { createHash } from 'node:crypto';
import { Injectable, Inject, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import { resolveOneDbWriteMapping } from '../../infrastructure/onedb-values/one-db-value.mapping';
import { inferRdfSemanticsFromStoredValue } from '../../domain/rdf/rdf-term-semantics';
import { rdfDatatypeToIri } from '../../domain/rdf/rdf-datatype-registry';
import { RDF_DATATYPE_PREDICATE_URI, RDF_TERM_KIND_PREDICATE_URI, getRdfTermKindUri, getTripleComponentMetadataSubjectUri, parseRdfTermKindUri } from '../../infrastructure/onedb-triples/triple-rdf-metadata';
import type { TripleCreateInput } from '../../infrastructure/onedb-triples/triple.types';
import type { GraphReader } from './core-incremental';
import { RDF_FIRST, RDF_REST, SHACL_NAMESPACE } from './core-read-patterns';

export type CoreTerm = { type: 'iri' | 'literal'; value: string; datatype?: string };
export type CoreTriple = { id: string; subject: CoreTerm; predicate: CoreTerm; object: CoreTerm };
export const validationLock = 'SELECT pg_advisory_xact_lock(184702, 1)';

type TripleRow = { id: string; subjectId: string; predicateId: string; objectId: string };
type StoredValue = Awaited<ReturnType<ValueReadService['readValue']>>;

const META_SUBJECT_PREFIX = 'urn:healthydata:onedb:meta:triple:';
const SH = 'http://www.w3.org/ns/shacl#';
/** Predicates whose triples belong to shapes or their ontology, besides the sh: terms. */
const SHAPE_PREDICATES = [
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#first',
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest',
  'http://www.w3.org/2000/01/rdf-schema#subClassOf',
  'http://www.w3.org/2002/07/owl#imports',
];
const SELECT_ROWS = 'SELECT "id"::text, "subjectId"::text, "predicateId"::text, "objectId"::text FROM "Triples"';

@Injectable()
export class CoreDatasetRepository {
  /** IRIs are stored as text; their valueList rows have the data type of the text table. */
  private readonly iriDataTypeId = resolveOneDbWriteMapping({ type: 'uri', value: 'urn:healthydata:iri' }).mapping.dataTypeId;

  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ValueReadService) private readonly values: ValueReadService) {}

  /** The whole dataset, with its RDF annotations applied. */
  async read(executor: QueryExecutor = this.database, limit = 250000): Promise<CoreTriple[]> {
    const { rows } = await executor.query<TripleRow>(`${SELECT_ROWS} ORDER BY "id" LIMIT $1`, [limit + 1]);
    if (rows.length > limit) throw new ServiceUnavailableException({ code: 'ValidationResourceLimit', message: 'SHACL dataset triple limit exceeded', retryable: false });
    return this.toCoreTriples(rows, rows, executor);
  }

  /** The number of stored triples, annotations included, as a full read counts them. */
  async count(executor: QueryExecutor = this.database): Promise<number> {
    const { rows } = await executor.query<{ count: string }>('SELECT count(*)::text AS "count" FROM "Triples"');
    return Number(rows[0]?.count ?? 0);
  }

  /** The stored triples with the given IDs. */
  async readByIds(executor: QueryExecutor, ids: readonly string[]): Promise<CoreTriple[]> {
    if (ids.length === 0) return [];
    const { rows } = await executor.query<TripleRow>(`${SELECT_ROWS} WHERE "id" = ANY($1::bigint[]) ORDER BY "id"`, [[...ids]]);
    return this.withAnnotations(rows, executor);
  }

  /** Reads the stored dataset by subject and by object, for incremental validation. */
  reader(executor: QueryExecutor = this.database): GraphReader {
    return {
      triplesOfSubjects: async (nodes) => {
        const ids = await this.iriIds(executor, nodes);
        if (ids.length === 0) return [];
        const { rows } = await executor.query<TripleRow>(`${SELECT_ROWS} WHERE "subjectId" = ANY($1::bigint[]) ORDER BY "id"`, [ids]);
        return this.withAnnotations(rows, executor);
      },
      triplesWithObjects: async (predicates, nodes) => {
        if (predicates.length === 0 || nodes.length === 0) return [];
        // One lookup for the predicates and the nodes together: the executor can be a transaction's
        // client, which runs one query at a time.
        const stored = await this.storedIris(executor, [...predicates, ...nodes]);
        const wantedPredicates = new Set(predicates), wantedNodes = new Set(nodes);
        const predicateIds = stored.filter((iri) => wantedPredicates.has(iri.value)).map((iri) => iri.id);
        const objectIds = stored.filter((iri) => wantedNodes.has(iri.value)).map((iri) => iri.id);
        if (predicateIds.length === 0 || objectIds.length === 0) return [];
        const { rows } = await executor.query<TripleRow>(`${SELECT_ROWS} WHERE "predicateId" = ANY($1::bigint[]) AND "objectId" = ANY($2::bigint[]) ORDER BY "id"`, [predicateIds, objectIds]);
        return this.withAnnotations(rows, executor);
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
         SELECT "v"."id" FROM "valueList" AS "v" INNER JOIN "dtString" AS "s" ON "s"."id" = "v"."valueId"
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
   * back over `rdf:rest` (to the head) and `rdf:first` (to the enclosing list). A subject counts as a
   * list node when it has a stored `rdf:first` or `rdf:rest`, or when it is in `listSubjects` (list
   * nodes of the change). A class or a property that a shape names is not part of it. An object
   * counts by its effective RDF term kind: IRIs and string literals share `dtString`, and a literal
   * that looks like an IRI, such as the string "http://www.w3.org/ns/shacl#NodeShape", carries the
   * annotation that makes it a literal, so it does not make its subject a shape. Reads the triples
   * of the subjects and the list chains behind their list nodes, through the indexes on the
   * `Triples` columns.
   */
  async touchesStoredShapes(executor: QueryExecutor, subjects: readonly string[], listSubjects: readonly string[] = []): Promise<boolean> {
    if (subjects.length === 0) return false;
    const { rows } = await executor.query<{ touches: boolean }>(
      `WITH RECURSIVE
         "listPredicates" AS (
           SELECT v."id" FROM "valueList" AS v INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" = ANY($4::text[])),
         "nodes" AS (
           SELECT v."id" FROM "valueList" AS v INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" = ANY($2::text[])),
         "listNodes" AS (
           SELECT v."id" FROM "valueList" AS v INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" = ANY($3::text[])
           UNION
           SELECT t."subjectId" FROM "Triples" AS t
           WHERE t."subjectId" IN (SELECT "id" FROM "nodes") AND t."predicateId" IN (SELECT "id" FROM "listPredicates")),
         "chain" ("node") AS (
           SELECT "id" FROM "listNodes"
           UNION
           SELECT t."subjectId" FROM "chain" AS c INNER JOIN "Triples" AS t ON t."objectId" = c."node"
           WHERE t."predicateId" IN (SELECT "id" FROM "listPredicates")),
         "literalKind" AS (
           SELECT v."id", s."value" FROM "valueList" AS v INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE v."dataTypeId" = $1 AND s."value" IN ($7, $8))
       SELECT (
         EXISTS (
           SELECT 1 FROM "Triples" AS t
           INNER JOIN "valueList" AS v ON v."id" = t."predicateId" INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE t."subjectId" IN (SELECT "id" FROM "nodes") AND v."dataTypeId" = $1 AND s."value" LIKE $5)
         OR EXISTS (
           SELECT 1 FROM "Triples" AS t
           INNER JOIN "valueList" AS v ON v."id" = t."objectId" INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE t."subjectId" IN (SELECT "id" FROM "nodes") AND v."dataTypeId" = $1 AND s."value" LIKE $5
             -- not a literal: no annotation <...:triple:<id>:object> rdf-term-kind rdf-term-kind:literal
             AND NOT EXISTS (
               SELECT 1 FROM "Triples" AS a
               INNER JOIN "valueList" AS av ON av."id" = a."subjectId" INNER JOIN "dtString" AS asv ON asv."id" = av."valueId"
               WHERE av."dataTypeId" = $1 AND asv."value" = $6 || t."id"::text || ':object'
                 AND a."predicateId" IN (SELECT "id" FROM "literalKind" WHERE "value" = $7)
                 AND a."objectId" IN (SELECT "id" FROM "literalKind" WHERE "value" = $8)))
         OR EXISTS (
           SELECT 1 FROM "Triples" AS t
           INNER JOIN "valueList" AS v ON v."id" = t."predicateId" INNER JOIN "dtString" AS s ON s."id" = v."valueId"
           WHERE t."objectId" IN (SELECT "node" FROM "chain") AND v."dataTypeId" = $1 AND s."value" LIKE $5)
       ) AS "touches"`,
      [
        this.iriDataTypeId,
        [...new Set(subjects)],
        [...new Set(listSubjects)],
        [RDF_FIRST, RDF_REST],
        SHACL_NAMESPACE + '%',
        META_SUBJECT_PREFIX,
        RDF_TERM_KIND_PREDICATE_URI,
        getRdfTermKindUri('literal'),
      ],
    );
    return rows[0]?.touches === true;
  }

  /** The valueList IDs of IRIs; IRIs that are not stored have none. */
  private async iriIds(executor: QueryExecutor, iris: readonly string[]): Promise<string[]> {
    return (await this.storedIris(executor, iris)).map((iri) => iri.id);
  }

  /** The valueList IDs of the stored IRIs among `iris`, each with its IRI. */
  private async storedIris(executor: QueryExecutor, iris: readonly string[]): Promise<Array<{ id: string; value: string }>> {
    if (iris.length === 0) return [];
    const { rows } = await executor.query<{ id: string; value: string }>(
      'SELECT "v"."id"::text AS "id", "s"."value" FROM "valueList" AS "v" INNER JOIN "dtString" AS "s" ON "s"."id" = "v"."valueId" WHERE "v"."dataTypeId" = $1 AND "s"."value" = ANY($2::text[])',
      [this.iriDataTypeId, [...new Set(iris)]],
    );
    return rows;
  }

  /** Converts rows of a part of the dataset, with the RDF annotations of those triples. */
  private async withAnnotations(rows: TripleRow[], executor: QueryExecutor): Promise<CoreTriple[]> {
    if (rows.length === 0) return [];
    // Most datasets have no annotations; then there is nothing to look up per triple.
    const annotationPredicates = await this.iriIds(executor, [RDF_TERM_KIND_PREDICATE_URI, RDF_DATATYPE_PREDICATE_URI]);
    const annotated = annotationPredicates.length > 0 && (await executor.query('SELECT 1 FROM "Triples" WHERE "predicateId" = ANY($1::bigint[]) LIMIT 1', [annotationPredicates])).rows.length > 0;
    if (!annotated) return this.toCoreTriples(rows, [], executor);
    const annotationSubjects = rows.flatMap((row) => (['subject', 'predicate', 'object'] as const).map((component) => getTripleComponentMetadataSubjectUri(row.id, component)));
    const subjectIds = await this.iriIds(executor, annotationSubjects);
    const annotations = subjectIds.length === 0 ? [] : (await executor.query<TripleRow>(`${SELECT_ROWS} WHERE "subjectId" = ANY($1::bigint[])`, [subjectIds])).rows;
    return this.toCoreTriples(rows, annotations, executor);
  }

  /** The terms of rows, with the RDF term kind and datatype from the annotation rows that hold them. */
  private async toCoreTriples(rows: TripleRow[], annotationRows: TripleRow[], executor: QueryExecutor): Promise<CoreTriple[]> {
    const ids = [...new Set([...rows, ...annotationRows].flatMap(row => [row.subjectId, row.predicateId, row.objectId]))];
    const values = new Map<string, StoredValue>();
    for (let offset = 0; offset < ids.length; offset += 10000) {
      for (const value of await this.values.readValues(ids.slice(offset, offset + 10000), executor)) values.set(value.valueListId, value);
    }
    const metadata = new Map<string, Map<string, string>>();
    for (const row of annotationRows) {
      const subject = String(values.get(row.subjectId)!.rawValue);
      const predicate = String(values.get(row.predicateId)!.rawValue);
      if (subject.startsWith(META_SUBJECT_PREFIX)) {
        const map = metadata.get(subject) ?? new Map<string, string>();
        map.set(predicate, String(values.get(row.objectId)!.rawValue));
        metadata.set(subject, map);
      }
    }
    const term = (id: string, tripleId: string, component: 'subject' | 'predicate' | 'object'): CoreTerm => {
      const value = values.get(id)!;
      const fallback = inferRdfSemanticsFromStoredValue(value);
      const meta = metadata.get(getTripleComponentMetadataSubjectUri(tripleId, component));
      const kind = parseRdfTermKindUri(meta?.get(RDF_TERM_KIND_PREDICATE_URI) ?? '') ?? fallback.rdfTermType;
      const datatype = meta?.get(RDF_DATATYPE_PREDICATE_URI) ?? (fallback.rdfDatatype ? rdfDatatypeToIri(fallback.rdfDatatype) : undefined);
      return { type: kind, value: String(value.rawValue), ...(kind === 'literal' && datatype ? { datatype } : {}) };
    };
    return rows.map(row => ({ id: row.id, subject: term(row.subjectId, row.id, 'subject'), predicate: term(row.predicateId, row.id, 'predicate'), object: term(row.objectId, row.id, 'object') }));
  }
}

export function inputTriple(input: TripleCreateInput, id: string): CoreTriple {
  const term = (value: TripleCreateInput['object']): CoreTerm => ({ type: value.rdfTermType, value: String(value.value), ...(value.rdfDatatype ? { datatype: rdfDatatypeToIri(value.rdfDatatype) } : {}) });
  return { id, subject: term(input.subject), predicate: term(input.predicate), object: term(input.object) };
}

/** Hash exact, ordered stored triples of all touched subjects (including empty graphs). */
export function stateHash(triples: CoreTriple[], subjects: string[]): string {
  const touched = [...new Set(subjects)].sort();
  const touchedSet = new Set(touched);
  const selected = triples.filter(triple => touchedSet.has(triple.subject.value)).sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  return createHash('sha256').update(JSON.stringify({ subjects: touched, triples: selected })).digest('hex');
}
