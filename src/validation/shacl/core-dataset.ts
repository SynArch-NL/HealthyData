import { createHash } from 'node:crypto';
import { Injectable, Inject, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import { inferRdfSemanticsFromStoredValue } from '../../domain/rdf/rdf-term-semantics';
import { rdfDatatypeToIri } from '../../domain/rdf/rdf-datatype-registry';
import { RDF_DATATYPE_PREDICATE_URI, RDF_TERM_KIND_PREDICATE_URI, getTripleComponentMetadataSubjectUri, parseRdfTermKindUri } from '../../infrastructure/onedb-triples/triple-rdf-metadata';
import type { TripleCreateInput } from '../../infrastructure/onedb-triples/triple.types';

export type CoreTerm = { type: 'iri' | 'literal'; value: string; datatype?: string };
export type CoreTriple = { id: string; subject: CoreTerm; predicate: CoreTerm; object: CoreTerm };
export const validationLock = 'SELECT pg_advisory_xact_lock(184702, 1)';

@Injectable()
export class CoreDatasetRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ValueReadService) private readonly values: ValueReadService) {}

  async read(executor: QueryExecutor = this.database, limit = 250000): Promise<CoreTriple[]> {
    const { rows } = await executor.query<{ id: string; subjectId: string; predicateId: string; objectId: string }>('SELECT "id"::text, "subjectId"::text, "predicateId"::text, "objectId"::text FROM "Triples" ORDER BY "id" LIMIT $1', [limit + 1]);
    if (rows.length > limit) throw new ServiceUnavailableException({ code: 'ValidationResourceLimit', message: 'SHACL dataset triple limit exceeded', retryable: false });
    const ids = [...new Set(rows.flatMap(row => [row.subjectId, row.predicateId, row.objectId]))];
    const values = new Map<string, Awaited<ReturnType<ValueReadService['readValue']>>>();
    for (let offset = 0; offset < ids.length; offset += 10000) {
      for (const value of await this.values.readValues(ids.slice(offset, offset + 10000), executor)) values.set(value.valueListId, value);
    }
    const metadata = new Map<string, Map<string, string>>();
    for (const row of rows) {
      const subject = String(values.get(row.subjectId)!.rawValue);
      const predicate = String(values.get(row.predicateId)!.rawValue);
      if (subject.startsWith('urn:healthydata:onedb:meta:triple:')) {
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
