import { HttpException } from '@nestjs/common';
import { Parser, type Term } from 'n3';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { ALL_SCOPES, type Scope } from '../../src/config/auth.config';
import {
  type RequestClient,
  runAsSystem,
  runWithRequestClient,
  wasCommitted,
} from '../../src/common/request-context';
import type {
  TripleBatchPreparedItem,
  TripleFilterInput,
} from '../../src/infrastructure/onedb-triples/triple.types';
import type { TripleCreateInput, TripleValueInput } from '../../src/domain/triples/triple-values';
import { ValidationFailedException } from '../../src/validation/shacl/validation.exception';
import { InMemoryOneDb } from './in-memory-onedb.helper';

// TripleService over a store in memory, with the real validator and its worker (in-memory-onedb.helper.ts):
// the write path as the module wires it. The statements themselves run against PostgreSQL in the e2e suites.

const EX = 'https://service.test/';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. `;

const iri = (value: string): TripleValueInput => ({ type: 'uri', value, rdfTermType: 'iri' });
const text = (value: string): TripleValueInput => ({
  type: 'string',
  value,
  rdfTermType: 'literal',
  rdfDatatype: 'xsd:string',
});
const flag = (value: boolean): TripleValueInput => ({
  type: 'boolean',
  value,
  rdfTermType: 'literal',
  rdfDatatype: 'xsd:boolean',
});
const tagged = (value: string, language: string): TripleValueInput => ({
  type: 'langString',
  value,
  language,
  rdfTermType: 'literal',
  rdfDatatype: 'rdf:langString',
});

/** Triples in Turtle as the API's mappers give them; a blank node becomes an IRI. */
function inputs(turtle: string): TripleCreateInput[] {
  const term = (value: Term): TripleValueInput => {
    if (value.termType === 'BlankNode') return iri(`urn:skolem:${value.value}`);
    if (value.termType !== 'Literal') return iri(value.value);
    const datatype = value.datatype.value.split('#')[1];
    if (datatype === 'integer')
      return {
        type: 'integer',
        value: value.value,
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:integer',
      };
    if (datatype !== 'string') throw new Error(`No input for a literal of ${value.datatype.value}`);
    return text(value.value);
  };
  return new Parser().parse(prefixes + turtle).map((quad) => ({
    subject: term(quad.subject),
    predicate: term(quad.predicate),
    object: term(quad.object),
  }));
}
const one = (turtle: string) => inputs(turtle)[0]!;
const items = (turtle: string): TripleBatchPreparedItem[] =>
  inputs(turtle).map((input) => ({ input }));

/** An observation has at most one status. */
const SHAPES =
  'ex:S a sh:NodeShape; sh:targetSubjectsOf ex:status; sh:property ex:P. ex:P sh:path ex:status; sh:maxCount 1.';
const violation = {
  errors: [expect.objectContaining({ code: 'MaxCountViolation', focusNode: `${EX}a` })],
};

const stores: InMemoryOneDb[] = [];
afterAll(async () => {
  for (const store of stores) await store.close();
});

/** A store that holds the given triples, written by HD itself through the service. */
async function storeWith(turtle = '', incremental = false): Promise<InMemoryOneDb> {
  const store = new InMemoryOneDb(incremental);
  stores.push(store);
  if (turtle)
    await runAsSystem(() =>
      store.service.createTripleBatch({
        mode: 'all-or-nothing',
        includeItems: false,
        items: items(turtle),
      }),
    );
  store.transactions.length = 0;
  return store;
}

const client = (scopes: readonly Scope[]): RequestClient => ({
  id: 'probe',
  scopes: new Set(scopes),
  credential: 'bearer',
});
const dataWriter = () => client(['triples:read', 'triples:write', 'triples:transaction']);
/** The stored triples as `subject predicate object`, without the namespace of the tests. */
const contents = (store: InMemoryOneDb) =>
  store
    .dataset()
    .map((triple) =>
      [triple.subject, triple.predicate, triple.object]
        .map((term) => term.value.replace(EX, 'ex:'))
        .join(' '),
    );

describe.each([
  ['full', false],
  ['incremental', true],
])('TripleService writes, with %s validation', (_mode, incremental) => {
  describe('one triple', () => {
    it('stores it in one transaction and returns it as stored, each value with its RDF term', async () => {
      const store = await storeWith('', incremental);
      const writer = dataWriter();

      const created = await runWithRequestClient(writer, () =>
        store.service.createTriple({
          subject: iri(`${EX}a`),
          predicate: iri(`${EX}active`),
          object: flag(true),
        }),
      );

      const value = (valueListId: string, name: string) => ({
        valueListId,
        dataTypeId: 14,
        dataType: 'dtIri',
        rawValue: EX + name,
        rdfTermType: 'iri',
        rdfTerm: `<${EX}${name}>`,
      });
      expect(created).toEqual({
        tripleId: '1',
        subjectValueListId: '101',
        predicateValueListId: '102',
        objectValueListId: '103',
        subject: value('101', 'a'),
        predicate: value('102', 'active'),
        object: {
          valueListId: '103',
          dataTypeId: 12,
          dataType: 'dtBoolean',
          rawValue: true,
          rdfTermType: 'literal',
          rdfDatatype: 'xsd:boolean',
          rdfTerm: 'true',
        },
      });
      expect(store.transactions).toEqual(['lock', 'commit']);
      expect(wasCommitted(writer)).toBe(true);
    });

    it('returns the stored triple for one that exists', async () => {
      const store = await storeWith('ex:a ex:status "final".', incremental);

      expect(await store.service.createTriple(one('ex:a ex:status "final".'))).toMatchObject({
        tripleId: '1',
      });
      expect(contents(store)).toEqual(['ex:a ex:status final']);
    });

    it('rolls back one that violates a stored shape, and answers with the report', async () => {
      const store = await storeWith(`${SHAPES} ex:a ex:status "draft".`, incremental);
      const before = store.dataset();
      const writer = dataWriter();

      const write = runWithRequestClient(writer, () =>
        store.service.createTriple(one('ex:a ex:status "final".')),
      );
      await expect(write).rejects.toBeInstanceOf(ValidationFailedException);
      await expect(write).rejects.toMatchObject({
        status: 400,
        response: { message: 'SHACL validation failed', ...violation },
      });
      expect(store.dataset()).toEqual(before);
      expect(store.transactions).toEqual(['lock', 'rollback']);
      expect(wasCommitted(writer)).toBe(false);
    });
  });

  describe('an all-or-nothing batch', () => {
    it('stores its items in one transaction with one validation, and a triple sent twice once', async () => {
      const store = await storeWith('', incremental);
      const validate = vi.spyOn(store.core, 'validate');

      const result = await store.service.createTripleBatch({
        mode: 'all-or-nothing',
        items: items('ex:a ex:status "final". ex:b ex:status "draft". ex:a ex:status "final".'),
      });

      expect(result).toMatchObject({ mode: 'all-or-nothing', total: 3, succeeded: 3, failed: 0 });
      expect(result.items).toMatchObject([
        {
          index: 0,
          success: true,
          triple: { tripleId: '1', object: { rawValue: 'final', rdfTerm: '"final"' } },
        },
        { index: 1, success: true, triple: { tripleId: '2', object: { rawValue: 'draft' } } },
        { index: 2, success: true, triple: { tripleId: '1', object: { rawValue: 'final' } } },
      ]);
      expect(contents(store)).toEqual(['ex:a ex:status final', 'ex:b ex:status draft']);
      expect(store.transactions).toEqual(['lock', 'commit']);
      expect(validate).toHaveBeenCalledOnce();
    });

    it('stores none of its items when one violates a stored shape', async () => {
      const store = await storeWith(`${SHAPES} ex:a ex:status "draft".`, incremental);
      const before = store.dataset();
      const writer = dataWriter();

      await expect(
        runWithRequestClient(writer, () =>
          store.service.createTripleBatch({
            mode: 'all-or-nothing',
            items: items('ex:b ex:status "final". ex:a ex:status "final".'),
          }),
        ),
      ).rejects.toMatchObject({ status: 400, response: violation });
      expect(store.dataset()).toEqual(before);
      expect(store.transactions).toEqual(['lock', 'rollback']);
      expect(wasCommitted(writer)).toBe(false);
    });

    it('returns only the counts without includeItems', async () => {
      const store = await storeWith('', incremental);
      const readBack = vi.spyOn(store.triples, 'findByIds');

      expect(
        await store.service.createTripleBatch({
          mode: 'all-or-nothing',
          includeItems: false,
          items: items('ex:a ex:status "final".'),
        }),
      ).toEqual({ mode: 'all-or-nothing', total: 1, succeeded: 1, failed: 0, items: [] });
      expect(readBack).not.toHaveBeenCalled();
    });

    it('answers with the status of an item that the API refused, without a transaction', async () => {
      const store = await storeWith('', incremental);
      const refused: TripleBatchPreparedItem = {
        error: { statusCode: 422, message: 'semantic filter is invalid' },
      };

      const write = store.service.createTripleBatch({
        mode: 'all-or-nothing',
        items: [...items('ex:a ex:status "final".'), refused],
      });
      await expect(write).rejects.toBeInstanceOf(HttpException);
      await expect(write).rejects.toMatchObject({
        status: 422,
        message: 'semantic filter is invalid',
      });
      expect(store.transactions).toEqual([]);
    });
  });

  describe('a best-effort batch', () => {
    it('keeps the items that conform and reports the others, each in a transaction of its own', async () => {
      const store = await storeWith(`${SHAPES} ex:a ex:status "draft".`, incremental);
      const before = contents(store);
      const writer = dataWriter();
      const refused: TripleBatchPreparedItem = {
        error: { statusCode: 400, message: 'object must be a boolean' },
      };

      const result = await runWithRequestClient(writer, () =>
        store.service.createTripleBatch({
          mode: 'best-effort',
          items: [
            ...items('ex:b ex:status "final". ex:a ex:status "final".'),
            refused,
            ...items('ex:c ex:status "final".'),
          ],
        }),
      );

      expect(result).toMatchObject({ mode: 'best-effort', total: 4, succeeded: 2, failed: 2 });
      expect(result.items).toMatchObject([
        { index: 0, success: true, triple: { subject: { rawValue: `${EX}b` } } },
        {
          index: 1,
          success: false,
          error: { statusCode: 400, message: 'SHACL validation failed', ...violation },
        },
        { index: 2, success: false, error: refused.error },
        { index: 3, success: true, triple: { subject: { rawValue: `${EX}c` } } },
      ]);
      expect(contents(store)).toEqual([...before, 'ex:b ex:status final', 'ex:c ex:status final']);
      expect(store.transactions).toEqual(['lock', 'commit', 'lock', 'rollback', 'lock', 'commit']);
      expect(wasCommitted(writer)).toBe(true);
    });
  });

  describe('a transaction of deletions and insertions', () => {
    const replaceStatus = (
      dryRun: boolean,
      extra: { insert?: string; expectedStateHash?: string } = {},
    ) => ({
      deleteTripleIds: ['5'],
      insert: inputs(extra.insert ?? 'ex:a ex:status "final".'),
      dryRun,
      ...(extra.expectedStateHash ? { expectedStateHash: extra.expectedStateHash } : {}),
    });
    /** A shape, and ex:a with one status: the triple with ID 5, which `replaceStatus` deletes. */
    const setup = async () => {
      const store = await storeWith(
        'ex:S a sh:NodeShape; sh:targetSubjectsOf ex:status; sh:property ex:P. ex:P sh:path ex:status. ex:a ex:status "draft". ex:P sh:maxCount 1.',
        incremental,
      );
      expect(contents(store)[4]).toBe('ex:a ex:status draft');
      return store;
    };

    it('previews the state after it without writing, and commits it with the hash of the preview', async () => {
      const store = await setup();
      const before = store.dataset();
      const writer = dataWriter();
      const read = vi.spyOn(store.core.datasets, 'read');
      const validate = vi.spyOn(store.core, 'validate');

      const preview = await runWithRequestClient(writer, () =>
        store.service.mutateTriples(replaceStatus(true)),
      );
      // One validation. Only full validation reads the whole store, and once.
      expect([read.mock.calls.length, validate.mock.calls.length]).toEqual([
        incremental ? 0 : 1,
        1,
      ]);
      expect(preview).toMatchObject({
        dryRun: true,
        deletedCount: 1,
        insertedCount: 1,
        validation: { valid: true, errors: [] },
      });
      expect(store.dataset()).toEqual(before);
      expect(wasCommitted(writer)).toBe(false);

      read.mockClear();
      validate.mockClear();
      const committed = await runWithRequestClient(writer, () =>
        store.service.mutateTriples(
          replaceStatus(false, { expectedStateHash: preview.expectedStateHash }),
        ),
      );
      expect(committed).toMatchObject({
        dryRun: false,
        deletedCount: 1,
        insertedCount: 1,
        validation: { valid: true, errors: [] },
      });
      expect(contents(store).filter((triple) => triple.startsWith('ex:a'))).toEqual([
        'ex:a ex:status final',
      ]);
      // One validation, of the store as written. Full validation reads the whole store once, to
      // validate it; the hash needs only the touched subjects' graphs (#143).
      expect([read.mock.calls.length, validate.mock.calls.length]).toEqual([
        incremental ? 0 : 1,
        1,
      ]);
      expect(store.transactions).toEqual(['lock', 'commit', 'lock', 'commit']);
      expect(wasCommitted(writer)).toBe(true);
    });

    it('reports a violation in the dry run, and rolls the commit back with its deletion', async () => {
      const store = await setup();
      const before = store.dataset();
      const writer = dataWriter();
      const two = 'ex:a ex:status "final", "review".';

      const preview = await runWithRequestClient(writer, () =>
        store.service.mutateTriples(replaceStatus(true, { insert: two })),
      );
      expect(preview.validation).toMatchObject({ valid: false, ...violation });
      await expect(
        runWithRequestClient(writer, () =>
          store.service.mutateTriples(
            replaceStatus(false, { insert: two, expectedStateHash: preview.expectedStateHash }),
          ),
        ),
      ).rejects.toBeInstanceOf(ValidationFailedException);
      expect(store.dataset()).toEqual(before);
      expect(store.transactions).toEqual(['lock', 'commit', 'lock', 'rollback']);
      expect(wasCommitted(writer)).toBe(false);
    });

    it('refuses a commit without the hash, and one whose subjects changed since the dry run', async () => {
      const store = await setup();
      await expect(store.service.mutateTriples(replaceStatus(false))).rejects.toMatchObject({
        status: 400,
        message: 'expectedStateHash is required; obtain it with dryRun first',
      });

      const { expectedStateHash } = await store.service.mutateTriples(replaceStatus(true));
      await store.service.createTriple(one('ex:a ex:note "changed".'));
      const before = store.dataset();
      await expect(
        store.service.mutateTriples(replaceStatus(false, { expectedStateHash })),
      ).rejects.toMatchObject({ status: 409, message: 'Touched subject graphs have changed' });
      expect(store.dataset()).toEqual(before);
    });

    it('refuses to delete a triple that is not stored, or one named twice', async () => {
      const store = await setup();
      for (const deleteTripleIds of [['999'], ['5', '5']]) {
        await expect(
          store.service.mutateTriples({ deleteTripleIds, insert: [], dryRun: true }),
        ).rejects.toMatchObject({
          status: 409,
          message: 'Deleted triples are missing or duplicated',
        });
      }
    });

    it('stores a language-tagged value with its language, and previews and validates it with its language', async () => {
      const store = await storeWith('', incremental);
      const validate = vi.spyOn(store.core, 'validate');
      const insert = [
        { subject: iri(`${EX}a`), predicate: iri(`${EX}label`), object: tagged('Alert', 'nl') },
      ];
      const label = {
        type: 'literal',
        value: 'Alert',
        datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString',
        language: 'nl',
      };

      const { expectedStateHash } = await store.service.mutateTriples({
        deleteTripleIds: [],
        insert,
        dryRun: true,
      });
      expect(validate.mock.calls[0]![0].map((triple) => triple.object)).toEqual([label]);
      await store.service.mutateTriples({
        deleteTripleIds: [],
        insert,
        dryRun: false,
        expectedStateHash,
      });
      expect(store.dataset().map((triple) => triple.object)).toEqual([label]);
    });
  });

  describe('the shapes:write scope', () => {
    const routes: Array<[string, (store: InMemoryOneDb, turtle: string) => Promise<unknown>]> = [
      ['one triple', (store, turtle) => store.service.createTriple(one(turtle))],
      [
        'an all-or-nothing batch',
        (store, turtle) =>
          store.service.createTripleBatch({
            mode: 'all-or-nothing',
            items: [...items('ex:b ex:note "data".'), ...items(turtle)],
          }),
      ],
      [
        'a best-effort batch',
        (store, turtle) =>
          store.service.createTripleBatch({
            mode: 'best-effort',
            items: [...items('ex:b ex:note "data".'), ...items(turtle)],
          }),
      ],
      [
        'a transaction',
        (store, turtle) =>
          store.service.mutateTriples({
            deleteTripleIds: [],
            insert: inputs(turtle),
            dryRun: true,
          }),
      ],
    ];

    it.each(routes)(
      'is required for a shape triple, and for data on a stored shape, through %s',
      async (_route, write) => {
        const store = await storeWith(SHAPES, incremental);
        const before = store.dataset();

        for (const turtle of ['ex:T sh:targetClass ex:C.', 'ex:S ex:note "data on a shape".']) {
          await expect(
            runWithRequestClient(dataWriter(), () => write(store, turtle)),
            turtle,
          ).rejects.toMatchObject({ status: 403, message: 'shapes:write scope required' });
        }
        expect(store.dataset()).toEqual(before);
        expect(store.transactions).not.toContain('commit');
        await runWithRequestClient(client(ALL_SCOPES), () =>
          write(store, 'ex:T sh:targetClass ex:C.'),
        );
      },
    );

    it('is required to delete a triple of a shape', async () => {
      const store = await storeWith(SHAPES, incremental);

      await expect(
        runWithRequestClient(dataWriter(), () =>
          store.service.mutateTriples({ deleteTripleIds: ['1'], insert: [], dryRun: true }),
        ),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        runWithRequestClient(client(ALL_SCOPES), () =>
          store.service.mutateTriples({ deleteTripleIds: ['1'], insert: [], dryRun: true }),
        ),
      ).resolves.toMatchObject({ deletedCount: 1 });
    });
  });

  it("refuses HD's reserved namespace on each route, in a best-effort batch for the item alone", async () => {
    const store = await storeWith('', incremental);
    const reserved = {
      subject: iri('urn:healthydata:onedb:meta:x'),
      predicate: iri(`${EX}p`),
      object: text('x'),
    };
    const refusal = {
      status: 400,
      message: expect.stringContaining('namespace is reserved') as unknown,
    };

    await expect(store.service.createTriple(reserved)).rejects.toMatchObject(refusal);
    await expect(
      store.service.createTripleBatch({ mode: 'all-or-nothing', items: [{ input: reserved }] }),
    ).rejects.toMatchObject(refusal);
    await expect(
      store.service.mutateTriples({ deleteTripleIds: [], insert: [reserved], dryRun: true }),
    ).rejects.toMatchObject(refusal);
    expect(
      await store.service.createTripleBatch({
        mode: 'best-effort',
        items: [{ input: reserved }, ...items('ex:a ex:status "final".')],
      }),
    ).toMatchObject({
      succeeded: 1,
      failed: 1,
      items: [{ success: false, error: { statusCode: 400 } }, { success: true }],
    });
    expect(contents(store)).toEqual(['ex:a ex:status final']);
  });
});

describe('TripleService reads', () => {
  const page = (filters: Partial<TripleFilterInput> = {}): TripleFilterInput => ({
    includeMetadata: true,
    limit: 20,
    offset: 0,
    ...filters,
  });

  it('gives the triples of a subject and a predicate with their values and RDF terms', async () => {
    const store = await storeWith('ex:a ex:value 42; ex:other "x". ex:b ex:value 43.');
    await store.service.createTriple({
      subject: iri(`${EX}a`),
      predicate: iri(`${EX}value`),
      object: {
        type: 'dateTime',
        value: '2026-04-15T13:45:00.000Z',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:dateTime',
      },
    });
    const { subjectValueListId, predicateValueListId } =
      await store.service.getExpandedTripleById('1');

    const page = { includeMetadata: true, limit: 10 };
    expect(
      (await store.service.getExpandedTriplesBySubject(subjectValueListId, page)).items.map(
        (triple) => triple.tripleId,
      ),
    ).toEqual(['1', '2', '4']);
    // #151: a page of two names the cursor of the next; the last page names none.
    const first = await store.service.getExpandedTriplesBySubject(subjectValueListId, {
      ...page,
      limit: 2,
    });
    expect(first.items.map((triple) => triple.tripleId)).toEqual(['1', '2']);
    expect(first.nextCursor).toBe('2');
    const last = await store.service.getExpandedTriplesBySubject(subjectValueListId, {
      ...page,
      limit: 2,
      cursor: '2',
    });
    expect(last.items.map((triple) => triple.tripleId)).toEqual(['4']);
    expect(last).not.toHaveProperty('nextCursor');
    // A page that holds exactly the rest names no cursor, which would lead to an empty page.
    const exact = await store.service.getExpandedTriplesBySubject(subjectValueListId, {
      ...page,
      limit: 3,
    });
    expect(exact.items.map((triple) => triple.tripleId)).toEqual(['1', '2', '4']);
    expect(exact).not.toHaveProperty('nextCursor');
    const { items: triples } = await store.service.getExpandedTriplesBySubjectAndPredicate(
      subjectValueListId,
      predicateValueListId,
      page,
    );
    expect(triples.map((triple) => triple.object)).toEqual([
      {
        valueListId: expect.any(String) as unknown,
        dataTypeId: 5,
        dataType: 'dtInteger',
        rawValue: '42',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:integer',
        rdfTerm: '42',
      },
      {
        valueListId: expect.any(String) as unknown,
        dataTypeId: 10,
        dataType: 'dtDateTime',
        rawValue: '2026-04-15T13:45:00.000Z',
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:dateTime',
        rdfTerm: '"2026-04-15T13:45:00.000Z"^^xsd:dateTime',
      },
    ]);
    await expect(store.service.getExpandedTripleById('99')).rejects.toMatchObject({ status: 404 });
  });

  it('filters on values by their term, together with exact IDs', async () => {
    const store = await storeWith('ex:a ex:status "final". ex:b ex:status "final", "draft".');
    const ids = async (filters: Partial<TripleFilterInput>) =>
      (await store.service.findExpandedTriples(page(filters))).items.map(
        (triple) => triple.tripleId,
      );
    const { subjectValueListId } = await store.service.getExpandedTripleById('1');

    expect(await ids({ object: text('final') })).toEqual(['1', '2']);
    expect(
      await ids({ subject: iri(`${EX}b`), predicate: iri(`${EX}status`), object: text('final') }),
    ).toEqual(['2']);
    expect(await ids({ subjectValueListId, subject: iri(`${EX}b`) })).toEqual([]);
    for (const value of [true, false])
      await store.service.createTriple({
        subject: iri(`${EX}a`),
        predicate: iri(`${EX}active`),
        object: flag(value),
      });
    expect(await ids({ object: flag(false) })).toEqual(['5']);
    // Not stored, or stored as another term.
    expect(await ids({ object: text('review') })).toEqual([]);
    expect(await ids({ subject: text(`${EX}a`) })).toEqual([]);
  });

  it('leaves the RDF terms out without metadata', async () => {
    const store = await storeWith('ex:a ex:status "final".');

    const {
      items: [triple],
    } = await store.service.findExpandedTriples(page({ includeMetadata: false }));
    expect(triple!.object).toEqual({
      valueListId: triple!.objectValueListId,
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'final',
    });
  });

  it('pages with a cursor, and reads the values of a page in one go without those of the next', async () => {
    const store = await storeWith('ex:a ex:status "1". ex:b ex:status "2". ex:c ex:status "3".');
    const readValues = vi.spyOn(store.values, 'readValues');

    const first = await store.service.findExpandedTriples(page({ limit: 2 }));
    expect([first.items.map((triple) => triple.object.rawValue), first.nextCursor]).toEqual([
      ['1', '2'],
      '2',
    ]);
    expect(readValues).toHaveBeenCalledOnce();
    expect(readValues.mock.calls[0]![0]).toHaveLength(6);

    const second = await store.service.findExpandedTriples(
      page({ limit: 2, cursor: first.nextCursor! }),
    );
    expect([second.items.map((triple) => triple.object.rawValue), second.nextCursor]).toEqual([
      ['3'],
      undefined,
    ]);
  });

  describe('the search for subject graphs', () => {
    const pattern = (name: string, ...objects: string[]) => ({
      predicate: iri(EX + name),
      objects: objects.map((object) => text(object)),
    });

    it('finds the subjects that match every pattern, a page at a time, with their triples', async () => {
      const store = await storeWith(
        'ex:a ex:status "final"; ex:kind "x". ex:b ex:status "draft"; ex:kind "x". ex:c ex:status "final"; ex:kind "y". ex:d ex:status "final".',
      );
      const search = (cursor?: string) =>
        store.service.findExpandedSubjectGraphs({
          patterns: [pattern('status', 'final'), pattern('kind', 'x', 'y')],
          limit: 1,
          includeMetadata: true,
          ...(cursor ? { cursor } : {}),
        });

      const first = await search();
      expect(
        first.items.map((graph) => [
          graph.subject.rawValue,
          graph.triples.map((triple) => triple.object.rawValue),
        ]),
      ).toEqual([[`${EX}a`, ['final', 'x']]]);
      expect(first.nextCursor).toBe(first.items[0]!.subjectValueListId);
      const second = await search(first.nextCursor);
      expect(second.items.map((graph) => graph.subject.rawValue)).toEqual([`${EX}c`]);
      expect(second.nextCursor).toBeUndefined();
    });

    it('looks every distinct term up once, and searches equal patterns once', async () => {
      const store = await storeWith('ex:a ex:p "1", "2".');
      const lookup = vi.spyOn(store.lookup, 'findMatchingValueListIdsOfEach');
      const search = vi.spyOn(store.triples, 'findSubjectIdsMatchingPatterns');

      const found = await store.service.findExpandedSubjectGraphs({
        patterns: [pattern('p', '1'), pattern('p', '1'), pattern('p', '2')],
        limit: 10,
        includeMetadata: false,
      });
      expect(found.items).toHaveLength(1);
      expect(lookup).toHaveBeenCalledOnce();
      expect(lookup.mock.calls[0]![0]).toHaveLength(3);
      expect(search.mock.calls[0]![0]).toHaveLength(2);
    });

    it('searches nothing when a term is not stored', async () => {
      const store = await storeWith('ex:a ex:p "1".');
      const search = vi.spyOn(store.triples, 'findSubjectIdsMatchingPatterns');

      expect(
        await store.service.findExpandedSubjectGraphs({
          patterns: [pattern('p', '1'), pattern('p', 'unknown')],
          limit: 10,
          includeMetadata: false,
        }),
      ).toEqual({ items: [] });
      expect(search).not.toHaveBeenCalled();
    });
  });
});
