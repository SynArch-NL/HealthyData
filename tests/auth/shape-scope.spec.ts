import { describe, expect, it, vi } from 'vitest';

import type { ResolvedValueWrite } from '../../src/infrastructure/onedb-values/one-db-value.mapping';
import { plannedReadValue } from '../../src/infrastructure/onedb-values/value-read.service';
import { ALL_SCOPES, type Scope } from '../../src/auth/auth.config';
import { type RequestClient, runAsSystem, runWithRequestClient } from '../../src/auth/request-context';
import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import { TripleService } from '../../src/infrastructure/onedb-triples/triple.service';
import type { TripleCreateInput } from '../../src/infrastructure/onedb-triples/triple.types';
import { type CoreTriple, validationLock } from '../../src/validation/shacl/core-dataset';
import { containsShapeTriples, listNodeSubjects } from '../../src/validation/shacl/core-read-patterns';
import type { CoreValidationService } from '../../src/validation/shacl/core-validation.service';

const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const EX = 'https://shape-scope.test/';

let nextId = 0;
const iri = (value: string) => ({ type: 'iri' as const, value });
const literal = (value: string) => ({ type: 'literal' as const, value, datatype: 'http://www.w3.org/2001/XMLSchema#string' });
const triple = (s: string, p: string, o: ReturnType<typeof iri> | ReturnType<typeof literal>): CoreTriple => ({ id: String(++nextId), subject: iri(s), predicate: iri(p), object: o });

describe('containsShapeTriples', () => {
  it('finds SHACL terms as subject, predicate or IRI object', () => {
    expect(containsShapeTriples([triple(EX + 'S', RDF + 'type', iri(SH + 'NodeShape'))])).toBe(true);
    expect(containsShapeTriples([triple(EX + 'S', SH + 'targetClass', iri(EX + 'Person'))])).toBe(true);
    expect(containsShapeTriples([triple(SH + 'NodeShape', RDFS + 'label', literal('x'))])).toBe(true);
    expect(containsShapeTriples([triple(EX + 'a', EX + 'name', literal('A')), triple(EX + 'S', SH + 'path', iri(EX + 'name'))])).toBe(true);
  });

  it('leaves data alone, including a literal that spells a SHACL IRI, RDF lists and class hierarchies', () => {
    expect(containsShapeTriples([])).toBe(false);
    expect(containsShapeTriples([triple(EX + 'a', EX + 'note', literal(SH + 'NodeShape'))])).toBe(false);
    expect(containsShapeTriples([triple(EX + 'list', RDF + 'first', iri(EX + 'a')), triple(EX + 'list', RDF + 'rest', iri(RDF + 'nil'))])).toBe(false);
    expect(containsShapeTriples([triple(EX + 'Cat', RDFS + 'subClassOf', iri(EX + 'Animal'))])).toBe(false);
  });

  it('names the list nodes of a change', () => {
    expect(listNodeSubjects([
      triple(EX + 'l1', RDF + 'first', literal('a')),
      triple(EX + 'l1', RDF + 'rest', iri(EX + 'l2')),
      triple(EX + 'a', EX + 'name', literal('A')),
    ])).toEqual([EX + 'l1']);
  });
});

describe('the shapes:write scope in TripleService', () => {
  const input = (s: string, p: string, o: string, kind: 'iri' | 'literal' = 'iri'): TripleCreateInput => ({
    subject: { type: 'uri', value: s, rdfTermType: 'iri' },
    predicate: { type: 'uri', value: p, rdfTermType: 'iri' },
    object: kind === 'iri' ? { type: 'uri', value: o, rdfTermType: 'iri' } : { type: 'string', value: o, rdfTermType: 'literal', rdfDatatype: 'xsd:string' },
  });
  const shapeInsert = input(EX + 'S', SH + 'targetClass', EX + 'Person');
  const dataInsert = input(EX + 'a', EX + 'name', 'A', 'literal');
  const listInsert = input(EX + 'l2', RDF + 'rest', EX + 'l3');
  const client = (scopes: readonly Scope[]): RequestClient => ({ id: 'probe', scopes: new Set(scopes), credential: 'bearer' });
  const writer = client(['triples:read', 'triples:write', 'triples:transaction']);
  const admin = client(ALL_SCOPES);
  const forbidden = { message: 'shapes:write scope required' };

  /**
   * A service whose transaction takes the validation lock and then fails on the first write: a
   * refusal must come before it. `storedShapes` stands for the lookup of the stored shapes.
   */
  function setup(stored: CoreTriple[] = [], storedShapes = false) {
    const statements: string[] = [];
    const executor: QueryExecutor = {
      query: vi.fn(async (sql: string) => {
        statements.push(sql);
        if (sql === validationLock) return { rows: [], rowCount: 0 } as never;
        throw new Error('write reached');
      }),
    };
    // Runs the lock statement the service names, as DatabaseService.exclusiveTransaction does.
    const exclusiveTransaction = vi.fn(async (lock: string, callback: (executor: QueryExecutor) => Promise<unknown>) => {
      await executor.query(lock);
      return callback(executor);
    });
    const touchesStoredShapes = vi.fn().mockResolvedValue(storedShapes);
    const datasets = { read: vi.fn().mockResolvedValue(stored), readByIds: vi.fn().mockResolvedValue(stored), reader: vi.fn(), touchesStoredShapes };
    const core = {
      config: { SHACL_INCREMENTAL_VALIDATION: false, SHACL_MAX_DATA_TRIPLES: 1000 },
      datasets,
      validatePlanned: vi.fn().mockRejectedValue(new Error('validation reached')),
    } as unknown as CoreValidationService;
    const writes = { storeValueInTransaction: vi.fn().mockRejectedValue(new Error('write reached')) };
    const reads = { plannedReadValues: async (resolved: ResolvedValueWrite[]) => resolved.map(plannedReadValue) };
    const service = new TripleService({ exclusiveTransaction, query: vi.fn() } as unknown as DatabaseService, {} as never, writes as never, {} as never, reads as never, {} as never, core);
    return { service, statements, touchesStoredShapes, writes };
  }

  it('refuses a shape insert on all three write routes, under the validation lock and before any write', async () => {
    const { service, statements, writes } = setup();

    await runWithRequestClient(writer, async () => {
      await expect(service.createTriple(shapeInsert)).rejects.toMatchObject(forbidden);
      for (const mode of ['all-or-nothing', 'best-effort'] as const) {
        await expect(service.createTripleBatch({ mode, items: [{ input: dataInsert }, { input: shapeInsert }] })).rejects.toMatchObject(forbidden);
      }
      for (const dryRun of [true, false]) {
        await expect(service.mutateTriples({ deleteTripleIds: [], insert: [shapeInsert], dryRun })).rejects.toMatchObject(forbidden);
      }
    });
    expect(new Set(statements)).toEqual(new Set([validationLock]));
    expect(writes.storeValueInTransaction).not.toHaveBeenCalled();
  });

  it('refuses the deletion of a stored shape triple, judged by the stored terms', async () => {
    const shapeTriple = triple(EX + 'S', SH + 'targetClass', iri(EX + 'Person'));
    const { service, statements } = setup([shapeTriple]);

    await runWithRequestClient(writer, async () => {
      await expect(service.mutateTriples({ deleteTripleIds: [shapeTriple.id], insert: [dataInsert], dryRun: false, expectedStateHash: '0'.repeat(64) })).rejects.toMatchObject(forbidden);
    });
    expect(statements).toEqual([validationLock]);
  });

  it('refuses a change without SHACL terms to a subject that is part of the stored shapes', async () => {
    const { service, touchesStoredShapes } = setup([], true);

    await runWithRequestClient(writer, async () => {
      await expect(service.createTriple(listInsert)).rejects.toMatchObject(forbidden);
    });
    expect(touchesStoredShapes).toHaveBeenCalledWith(expect.anything(), [EX + 'l2'], [EX + 'l2']);
  });

  it('lets data through, and shapes for a client with shapes:write or for HD itself', async () => {
    const data = setup();
    await runWithRequestClient(writer, async () => {
      await expect(data.service.createTriple(dataInsert)).rejects.toThrow('write reached');
      await expect(data.service.createTripleBatch({ mode: 'best-effort', items: [{ input: dataInsert }] })).resolves.toMatchObject({ failed: 1 });
    });
    expect(data.touchesStoredShapes).toHaveBeenCalledWith(expect.anything(), [EX + 'a'], []);

    const shapes = setup([], true);
    await runWithRequestClient(admin, async () => {
      await expect(shapes.service.createTriple(shapeInsert)).rejects.toThrow('write reached');
      await expect(shapes.service.mutateTriples({ deleteTripleIds: [], insert: [listInsert], dryRun: true })).rejects.toThrow();
    });
    await runAsSystem(async () => {
      await expect(shapes.service.createTriple(shapeInsert)).rejects.toThrow('write reached');
    });
    // A client with the scope, or HD itself, needs no lookup.
    expect(shapes.touchesStoredShapes).not.toHaveBeenCalled();
  });

  it('fails closed outside a request: no client is a client without the scope', async () => {
    const { service, touchesStoredShapes } = setup([], true);
    await expect(service.createTriple(shapeInsert)).rejects.toMatchObject(forbidden);
    await expect(service.createTriple(listInsert)).rejects.toMatchObject(forbidden);
    expect(touchesStoredShapes).toHaveBeenCalledTimes(1);
  });
});
