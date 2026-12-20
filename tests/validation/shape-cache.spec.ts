import { afterEach, describe, expect, it, vi } from 'vitest';

import { runAsSystem } from '../../src/common/request-context';
import type { TripleCreateInput, TripleValueInput } from '../../src/domain/triples/triple-values';
import { ValidationFailedException } from '../../src/validation/shacl/validation.exception';
import { InMemoryOneDb } from '../onedb-triples/in-memory-onedb.helper';

// Incremental validation keeps the shapes that a full validation found, with the fingerprint of the
// stored shapes (docs/architecture/incremental-validation.md). The shapes of a write are those of the
// dataset it leaves: they are kept only when it conforms, once the write has committed (#145). The
// store in memory undoes a transaction that throws, as a ROLLBACK does.

const EX = 'https://shape-cache.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

const iri = (value: string): TripleValueInput => ({ type: 'uri', value, rdfTermType: 'iri' });
const text = (value: string): TripleValueInput => ({
  type: 'string',
  value,
  rdfTermType: 'literal',
  rdfDatatype: 'xsd:string',
});
const integer = (value: number): TripleValueInput => ({
  type: 'integer',
  value: String(value),
  rdfTermType: 'literal',
  rdfDatatype: 'xsd:integer',
});
const t = (subject: string, predicate: string, object: TripleValueInput): TripleCreateInput => ({
  subject: iri(EX + subject),
  predicate: iri(predicate.startsWith('http') ? predicate : EX + predicate),
  object,
});

/** The names of the instances of ex:A are strings. */
const SHAPES = [
  t('S', RDF_TYPE, iri(SH + 'NodeShape')),
  t('S', SH + 'targetClass', iri(EX + 'A')),
  t('S', SH + 'property', iri(EX + 'P')),
  t('P', SH + 'path', iri(EX + 'name')),
  t('P', SH + 'datatype', iri('http://www.w3.org/2001/XMLSchema#string')),
];
/** An instance of ex:A with the given names. */
const instance = (name: string, ...names: TripleValueInput[]) => [
  t(name, RDF_TYPE, iri(EX + 'A')),
  ...names.map((value) => t(name, 'name', value)),
];

const stores: InMemoryOneDb[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  vi.restoreAllMocks();
});

/** A store with incremental validation, and how its validations went since a point. */
function incrementalStore(incremental = true) {
  const store = new InMemoryOneDb(incremental);
  stores.push(store);
  const validate = vi.spyOn(store.core, 'validate');
  const write = (triples: TripleCreateInput[]) =>
    runAsSystem(() =>
      store.service.createTripleBatch({
        mode: 'all-or-nothing',
        includeItems: false,
        items: triples.map((input) => ({ input })),
      }),
    );
  /** From now: each validation since, incremental (of focus nodes) or full. */
  const since = () => {
    const start = validate.mock.calls.length;
    return () =>
      validate.mock.calls
        .slice(start)
        .map(([, options]) => (options?.focus === undefined ? 'full' : 'incremental'));
  };
  return { store, write, since };
}

describe('the shapes that incremental validation keeps', () => {
  it('stay as they were after a shape write that validation refuses', async () => {
    const { store, write, since } = incrementalStore();
    await write(SHAPES);
    await write(instance('a', text('Ann')));

    // ex:a has one name. The full validation of the refused write reads the shapes it would leave.
    const refused = since();
    await expect(write([t('P', SH + 'minCount', integer(2))])).rejects.toBeInstanceOf(
      ValidationFailedException,
    );
    expect(refused()).toEqual(['full']);
    expect(store.transactions.at(-1)).toBe('rollback');

    // The kept shapes are still the stored ones: the next write validates incrementally, by them.
    const next = since();
    await write(instance('b', text('Bo')));
    await expect(write(instance('c', integer(1)))).rejects.toMatchObject({
      response: { errors: [expect.objectContaining({ code: 'DatatypeMismatch' })] },
    });
    expect(next()).toEqual(['incremental', 'incremental']);
    expect(await store.core.storedShapes()).toEqual({ validation: 'incremental' });
  });

  it('change only once a valid shape write has committed', async () => {
    const { store, write, since } = incrementalStore();
    await write(SHAPES);
    await write(instance('a', text('Ann')));

    // A valid shape write whose transaction fails after its validation, as a COMMIT can.
    const assertWritten = store.core.assertWritten.bind(store.core);
    vi.spyOn(store.core, 'assertWritten').mockImplementationOnce(async (...args) => {
      await assertWritten(...args);
      throw new Error('COMMIT failed');
    });
    const failed = since();
    await expect(write([t('P', SH + 'maxCount', integer(1))])).rejects.toThrow('COMMIT failed');
    expect(failed()).toEqual(['full']);
    expect(store.transactions.at(-1)).toBe('rollback');

    // Two names: the stored shapes allow them, and the kept ones are still those.
    const next = since();
    await write(instance('b', text('Bo'), text('Bob')));
    expect(next()).toEqual(['incremental']);

    // A shape write that commits: the instance keeps its shapes, and the next write is judged by them.
    const committed = since();
    await write([t('P', SH + 'maxCount', integer(2))]);
    await expect(write(instance('c', text('C'), text('Cee'), text('See')))).rejects.toMatchObject({
      response: { errors: [expect.objectContaining({ code: 'MaxCountViolation' })] },
    });
    expect(committed()).toEqual(['full', 'incremental']);
  });
});

describe('the state of the stored shapes', () => {
  it('is unknown until a full validation reads them, and says why a write validates in full', async () => {
    const { store, write } = incrementalStore();
    expect(await store.core.storedShapes()).toEqual({
      validation: 'unknown',
      reason: 'the shapes are not known yet',
    });
    await write(SHAPES);
    expect(await store.core.storedShapes()).toEqual({ validation: 'incremental' });

    // A second property shape whose path has no bound.
    await write([
      t('S', SH + 'property', iri(EX + 'Q')),
      t('Q', SH + 'path', iri(EX + 'knowsPath')),
      t('knowsPath', SH + 'oneOrMorePath', iri(EX + 'knows')),
    ]);
    expect(await store.core.storedShapes()).toEqual({
      validation: 'full',
      reason: 'a path of unbounded length',
    });

    // Another process changes the stored shapes: their fingerprint differs from the kept one.
    vi.spyOn(store.core.datasets, 'shapeFingerprint').mockResolvedValueOnce('0:0');
    expect(await store.core.storedShapes()).toEqual({
      validation: 'unknown',
      reason: 'the stored shapes have changed since they were read',
    });
  });

  it('is full without incremental validation', async () => {
    const { store } = incrementalStore(false);
    expect(await store.core.storedShapes()).toEqual({
      validation: 'full',
      reason: 'incremental validation is off',
    });
  });
});
