import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ALL_SCOPES, type Scope } from '../../src/auth/auth.config';
import { type RequestClient, runWithRequestClient } from '../../src/auth/request-context';
import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import { TripleService } from '../../src/infrastructure/onedb-triples/triple.service';
import type { TripleCreateInput } from '../../src/infrastructure/onedb-triples/triple.types';
import type { CoreTriple } from '../../src/validation/shacl/core-dataset';
import { analyzeShapes, containsShapeTriples } from '../../src/validation/shacl/core-read-patterns';
import type { CoreValidationService } from '../../src/validation/shacl/core-validation.service';

const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const EX = 'https://shape-scope.test/';

let nextId = 0;
const iri = (value: string) => ({ type: 'iri' as const, value });
const literal = (value: string) => ({ type: 'literal' as const, value, datatype: 'http://www.w3.org/2001/XMLSchema#string' });
const triple = (s: string, p: string, o: ReturnType<typeof iri> | ReturnType<typeof literal>): CoreTriple => ({ id: String(++nextId), subject: iri(s), predicate: iri(p), object: o });

// A node shape with a property shape and an sh:in list, and a class hierarchy for sh:class.
const shapes = [
  triple(EX + 'PersonShape', RDF + 'type', iri(SH + 'NodeShape')),
  triple(EX + 'PersonShape', SH + 'targetClass', iri(EX + 'Person')),
  triple(EX + 'PersonShape', SH + 'property', iri(EX + 'StatusProperty')),
  triple(EX + 'StatusProperty', SH + 'path', iri(EX + 'status')),
  triple(EX + 'StatusProperty', SH + 'in', iri(EX + 'statusList')),
  triple(EX + 'statusList', RDF + 'first', literal('active')),
  triple(EX + 'statusList', RDF + 'rest', iri(RDF + 'nil')),
  triple(EX + 'Employee', RDFS + 'subClassOf', iri(EX + 'Person')),
];
// What the worker reports as shape triples: the triples of the subjects of the shapes graph.
const model = analyzeShapes(shapes);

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
    expect(containsShapeTriples([triple(EX + 'a', RDF + 'type', iri(EX + 'Person'))], model)).toBe(false);
  });

  it('with a cached model, also finds a triple without SHACL terms on a subject of the shapes', () => {
    const label = (subject: string) => [triple(EX + subject, RDFS + 'label', literal('changed'))];

    expect(containsShapeTriples(label('PersonShape'))).toBe(false);
    expect(containsShapeTriples(label('PersonShape'), model)).toBe(true);
    // A second member in the list of sh:in changes the shape without a SHACL term.
    expect(containsShapeTriples([triple(EX + 'statusList', RDF + 'first', literal('archived'))], model)).toBe(true);
    // The class hierarchy belongs to the shapes graph: sh:class follows rdfs:subClassOf.
    expect(containsShapeTriples(label('Employee'), model)).toBe(true);
    expect(containsShapeTriples(label('Person'), model)).toBe(false);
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
  const client = (scopes: readonly Scope[]): RequestClient => ({ id: 'probe', scopes: new Set(scopes), credential: 'bearer' });
  const writer = client(['triples:read', 'triples:write', 'triples:transaction']);
  const admin = client(ALL_SCOPES);

  function setup(stored: CoreTriple[] = [], cachedModel = undefined as ReturnType<typeof analyzeShapes> | undefined) {
    // The transaction is where a write would start; a refusal must come before it.
    const transaction = vi.fn().mockRejectedValue(new Error('transaction reached'));
    const readByIds = vi.fn().mockResolvedValue(stored);
    const database = { transaction, query: vi.fn() } as unknown as DatabaseService;
    const core = { cachedShapeModel: () => cachedModel, datasets: { readByIds } } as unknown as CoreValidationService;
    const service = new TripleService(database, {} as never, {} as never, {} as never, {} as never, {} as never, core);
    return { service, transaction, readByIds };
  }

  const forbidden = { message: 'shapes:write scope required' };

  it('refuses a shape insert on all three write routes before any transaction', async () => {
    const { service, transaction } = setup();

    await runWithRequestClient(writer, async () => {
      await expect(service.createTriple(shapeInsert)).rejects.toThrow(ForbiddenException);
      await expect(service.createTriple(shapeInsert)).rejects.toMatchObject(forbidden);
      for (const mode of ['all-or-nothing', 'best-effort'] as const) {
        await expect(service.createTripleBatch({ mode, items: [{ input: dataInsert }, { input: shapeInsert }] })).rejects.toMatchObject(forbidden);
      }
      for (const dryRun of [true, false]) {
        await expect(service.mutateTriples({ deleteTripleIds: [], insert: [shapeInsert], dryRun })).rejects.toMatchObject(forbidden);
      }
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses the deletion of a stored shape triple, judged by the stored terms', async () => {
    const { service, transaction, readByIds } = setup([shapes[1]!]);

    await runWithRequestClient(writer, async () => {
      await expect(service.mutateTriples({ deleteTripleIds: ['2', '2'], insert: [dataInsert], dryRun: true })).rejects.toMatchObject(forbidden);
    });
    expect(readByIds).toHaveBeenCalledWith(expect.anything(), ['2']);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('uses the cached shape model when there is one', async () => {
    const labelShape = input(EX + 'PersonShape', RDFS + 'label', 'Person', 'literal');

    const cold = setup();
    await runWithRequestClient(writer, async () => {
      await expect(cold.service.createTriple(labelShape)).rejects.toThrow('transaction reached');
    });

    const warm = setup([], model);
    await runWithRequestClient(writer, async () => {
      await expect(warm.service.createTriple(labelShape)).rejects.toMatchObject(forbidden);
    });
    expect(warm.transaction).not.toHaveBeenCalled();
  });

  it('lets data through, and shapes for a client with shapes:write or outside a request', async () => {
    const data = setup([triple(EX + 'a', EX + 'name', literal('old'))]);
    await runWithRequestClient(writer, async () => {
      await expect(data.service.createTriple(dataInsert)).rejects.toThrow('transaction reached');
      await expect(data.service.mutateTriples({ deleteTripleIds: ['9'], insert: [dataInsert], dryRun: false })).rejects.toThrow('transaction reached');
    });

    const { service, readByIds } = setup([shapes[1]!]);
    await runWithRequestClient(admin, async () => {
      await expect(service.createTriple(shapeInsert)).rejects.toThrow('transaction reached');
      await expect(service.mutateTriples({ deleteTripleIds: ['2'], insert: [shapeInsert], dryRun: true })).rejects.toThrow('transaction reached');
    });
    await expect(service.createTriple(shapeInsert)).rejects.toThrow('transaction reached');
    // A client with the scope needs no read of the deleted triples.
    expect(readByIds).not.toHaveBeenCalled();
  });
});
