import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { bodyValuesByRoute } from '../src/api/request-body-values';
import { SHAPE_IRI_MAX_LENGTH } from '../src/api/validation/validation.contracts';
import { APP_CONFIG } from '../src/config/config.constants';
import type { AppConfig } from '../src/config/env.schema';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  countJson,
  DENSEST_TRIPLE,
  largestComponent,
  largestShapeProperty,
  largestBestEffortItem,
  largestTriple,
} from './body-values.helper';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';

// #151: the maxima of a request are settings. Small ones here, so that each route is tested at its
// maximum and one above it.
const BOUNDS = {
  TRIPLE_BATCH_MAX_ITEMS: '3',
  TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: '2',
  TRIPLE_TRANSACTION_MAX_INSERTS: '3',
  TRIPLE_TRANSACTION_MAX_DELETES: '2',
  TRIPLE_SEARCH_MAX_PATTERNS: '2',
  TRIPLE_SEARCH_MAX_OBJECTS: '3',
  TRIPLE_QUERY_MAX_OFFSET: '5',
  TRIPLE_SUBJECT_PAGE_SIZE: '2',
  VALIDATION_SHAPE_MAX_PROPERTIES: '2',
  VALIDATION_SHAPE_MAX_IN_VALUES: '3',
};

const SUBJECT = 'https://example.org/Bounds/1';
const triple = (index: number, subject = SUBJECT) => ({
  subject: { type: 'uri', value: subject },
  predicate: { type: 'uri', value: 'https://example.org/bounds/value' },
  object: { type: 'integer', value: String(index) },
});
const triples = (count: number) => Array.from({ length: count }, (_, index) => triple(index));
const BODY_LIMIT = 8 * 1024 * 1024;

describe('request bounds', () => {
  let app!: NestFastifyApplication;
  let databaseService!: DatabaseService;

  beforeAll(async () => {
    Object.assign(process.env, BOUNDS);
    ({ app, db: databaseService } = await startTestApp({ bodyLimit: BODY_LIMIT }));
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    for (const name of Object.keys(BOUNDS)) {
      delete process.env[name];
    }
  });

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const expectRefused = (response: Awaited<ReturnType<typeof post>>, message: string): void => {
    expect(response.statusCode).toBe(400);
    expect(response.json<{ message: string }>().message).toBe(message);
  };

  it('takes a batch up to TRIPLE_BATCH_MAX_ITEMS items and refuses one more', async () => {
    expect((await post('/triples/batch', { items: triples(3) })).statusCode).toBe(201);
    expectRefused(
      await post('/triples/batch', { items: triples(4) }),
      'items must contain at most 3 items',
    );
  });

  it('takes a best-effort batch up to TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS items', async () => {
    const response = await post('/triples/batch', { mode: 'best-effort', items: triples(2) });
    expect(response.statusCode).toBe(201);
    expectRefused(
      await post('/triples/batch', { mode: 'best-effort', items: triples(3) }),
      'items must contain at most 2 items in a best-effort batch, which validates each item on its own',
    );
  });

  it('takes a transaction up to its maxima of inserts and deletions', async () => {
    const created = await post('/triples/batch', { items: triples(3) });
    const ids = created
      .json<{ items: { triple: { tripleId: string } }[] }>()
      .items.map((item) => item.triple.tripleId);
    const transaction = (deleteTripleIds: string[], insert: unknown[]) =>
      post('/triples/transaction', { deleteTripleIds, insert, dryRun: true });

    expect((await transaction(ids.slice(0, 2), triples(3))).statusCode).toBe(200);
    expectRefused(
      await transaction(ids.slice(0, 2), triples(4)),
      'insert must contain at most 3 triples',
    );
    expectRefused(await transaction(ids, []), 'deleteTripleIds must contain at most 2 IDs');
  });

  it('counts the arrays against their maxima before the ValidationPipe sees an item (#251)', async () => {
    // Every item is one that the ValidationPipe refuses, and the answer names the maximum all the
    // same: the pipe never gets the body, so a refusal does no work per item above the maximum.
    // Up to the JSON values that BOUNDS allow; a body with more is refused before, as the next test
    // shows.
    const pipe = vi.spyOn(ValidationPipe.prototype, 'transform');
    const bodiesValidated = () =>
      pipe.mock.calls.filter(([, metadata]) => metadata.type === 'body').length;
    const invalid = { subject: 'not an object' };
    const many = (count: number, item: unknown = invalid) =>
      Array.from({ length: count }, () => item);
    const shape = (properties: unknown[]) => ({
      shape: { id: 'https://example.org/shapes/Bounds', targetClass: 'x', properties },
    });
    // The routes with the maxima of BOUNDS, and the bodies with `above` items over one maximum.
    const cases: [string, (above: number) => object, string][] = [
      [
        '/triples/batch',
        (above) => ({ items: many(3 + above) }),
        'items must contain at most 3 items',
      ],
      [
        '/triples/batch',
        // Further above, the maximum of every batch refuses it first, as in the row before.
        (above) => ({ mode: 'best-effort', items: many(2 + Math.min(above, 1)) }),
        'items must contain at most 2 items in a best-effort batch, which validates each item on its own',
      ],
      [
        '/triples/transaction',
        (above) => ({ deleteTripleIds: [], insert: many(3 + above) }),
        'insert must contain at most 3 triples',
      ],
      [
        '/triples/transaction',
        (above) => ({ deleteTripleIds: many(2 + above, 'x'), insert: [] }),
        'deleteTripleIds must contain at most 2 IDs',
      ],
      [
        '/triples/subjects/search',
        (above) => ({ patterns: many(2 + above) }),
        'patterns must contain at most 2 patterns',
      ],
      [
        '/triples/subjects/search',
        (above) => ({
          patterns: [{ objects: many(2) }, { predicate: 1, objects: many(1 + above) }],
        }),
        'the patterns must contain at most 3 objects together',
      ],
      [
        '/validation/subjects/1',
        (above) => shape(many(2 + above)),
        'shape.properties must contain at most 2 properties',
      ],
      [
        '/validation/subjects/1',
        (above) => shape([{ in: many(2) }, { path: 1, in: many(1 + above) }]),
        'shape.properties must contain at most 3 in values together',
      ],
    ];

    try {
      for (const [url, body, message] of cases) {
        for (const above of [1, 40]) {
          expectRefused(await post(url, body(above)), message);
          expect(bodiesValidated(), `${url}: ${message}, ${above} above`).toBe(0);
        }
      }
    } finally {
      pipe.mockRestore();
    }
  });

  it('refuses an array where a DTO declares an object before the ValidationPipe sees it (#251)', async () => {
    // A body whose fields have the shape that its DTO declares, checked before it is validated.
    const pipe = vi.spyOn(ValidationPipe.prototype, 'transform');
    const bodiesValidated = () =>
      pipe.mock.calls.filter(([, metadata]) => metadata.type === 'body').length;
    const many = (count: number) => Array.from({ length: count }, () => ({}));
    const term = { term: `<${SUBJECT}>` };
    const item = triple(0);
    const shape = (properties: unknown) => ({
      shape: { id: 'https://example.org/shapes/Bounds', targetClass: 'x', properties },
    });
    const wholeBody = 'Request body must be an object';
    const cases: [string, (array: object[]) => unknown, string][] = [
      // A body that is itself an array.
      ['/triples', (array) => array, wholeBody],
      ['/triples/batch', (array) => array, wholeBody],
      ['/triples/transaction', (array) => array, wholeBody],
      ['/triples/subjects/search', (array) => array, wholeBody],
      ['/validation/subjects/1', (array) => array, wholeBody],
      ['/validation/subjects/1', (array) => ({ shape: array }), 'shape must be an object'],
      ['/triples/batch', (array) => ({ items: [array] }), 'items.0 must be an object'],
      [
        '/triples/subjects/search',
        (array) => ({ patterns: [{ predicate: term, objects: [array] }] }),
        'patterns.0.objects.0 must be an object',
      ],
      ['/triples', (array) => ({ ...item, subject: array }), 'subject must be an object'],
      [
        '/triples/batch',
        (array) => ({ items: [item, { ...item, object: array }] }),
        'items.1.object must be an object',
      ],
      [
        '/triples/transaction',
        (array) => ({ deleteTripleIds: [], insert: [item, array] }),
        'insert.1 must be an object',
      ],
      [
        '/triples/subjects/search',
        (array) => ({ patterns: [{ predicate: array, objects: [term] }] }),
        'patterns.0.predicate must be an object',
      ],
      [
        '/validation/subjects/1',
        (array) => shape([{ path: 'https://example.org/p', in: [{ value: 1 }, array] }]),
        'shape.properties.0.in.1 must be an object',
      ],
    ];

    try {
      for (const [url, body, message] of cases) {
        for (const count of [0, 1, 40]) {
          pipe.mockClear();
          expectRefused(await post(url, body(many(count)) as object), message);
          expect(bodiesValidated(), `${url}: ${message}, ${count}`).toBe(0);
        }
        // An object there reaches the ValidationPipe.
        pipe.mockClear();
        await post(url, body({} as object[]) as object);
        expect(bodiesValidated(), `${url}: ${message}, an object`).toBe(1);
      }
    } finally {
      pipe.mockRestore();
    }
  });

  it('refuses a body above the JSON values that its route takes before the ValidationPipe sees it (#251)', async () => {
    // With BOUNDS, each is the margin of 100 for the fields beside the arrays, plus: one triple of
    // the most values, 12 values of which 4 objects; three in a batch, but two items of a
    // best-effort batch of 22 values, 4 of them objects, where they have more; three in a
    // transaction with its two deletions; two patterns of 7 values, 3 of them objects and arrays, and three objects
    // of 5 values, 1 of them an object; two properties of 8 values, 2 of them objects and arrays,
    // and three in values of 7, 1 of them an object.
    const byRoute = bodyValuesByRoute(app.get<AppConfig>(APP_CONFIG), BODY_LIMIT);
    expect(Object.fromEntries(byRoute)).toEqual({
      'POST /triples': { values: 112, containers: 104 },
      'POST /triples/batch': { values: 144, containers: 112 },
      'POST /triples/transaction': { values: 138, containers: 112 },
      'POST /triples/subjects/search': { values: 129, containers: 109 },
      'POST /validation/subjects/:subjectValueListId': { values: 137, containers: 107 },
    });
    const refusals = {
      values: (most: number) =>
        `Request body has too many values: at most ${most} JSON values are allowed`,
      containers: (most: number) =>
        `Request body has too many objects and arrays: at most ${most} are allowed`,
    };
    const codes = { values: 'HD_BODY_TOO_MANY_VALUES', containers: 'HD_BODY_TOO_MANY_CONTAINERS' };
    const pipe = vi.spyOn(ValidationPipe.prototype, 'transform');
    const bodiesValidated = () =>
      pipe.mock.calls.filter(([, metadata]) => metadata.type === 'body').length;
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // Bodies with an array `junk` where RequestMaximaPipe counts nothing, with the URL and the
    // route pattern. A body that is itself an array RequestMaximaPipe refuses whole (above).
    const item = triple(0);
    const batch = ['/triples/batch', 'POST /triples/batch'] as const;
    const bodies: [string, readonly [string, string], (junk: unknown[]) => object][] = [
      ['an unknown field', batch, (junk) => ({ items: [item], junk })],
      ['an unknown field of an item', batch, (junk) => ({ items: [{ ...item, junk }] })],
      [
        'an unknown field of an object of a subject search',
        ['/triples/subjects/search', 'POST /triples/subjects/search'],
        (junk) => ({
          patterns: [{ predicate: { term: `<${SUBJECT}>` }, objects: [{ term: '1', junk }] }],
        }),
      ],
      [
        'an unknown field of a JSON shape',
        ['/validation/subjects/1', 'POST /validation/subjects/:subjectValueListId'],
        (junk) => ({
          shape: { id: 'https://example.org/s', targetClass: 'x', properties: [], junk },
        }),
      ],
      [
        'an unknown field of one triple',
        ['/triples', 'POST /triples'],
        (junk) => ({ ...item, junk }),
      ],
      ['items as an object', batch, (junk) => ({ items: { junk } })],
      [
        'an array as the value of a component',
        batch,
        (junk) => ({ items: [{ ...item, subject: { type: 'uri', value: junk } }] }),
      ],
    ];
    // The body with `junk` filled to `count` values (numbers) or objects and arrays (empty objects).
    const filled = (
      kind: 'values' | 'containers',
      count: number,
      body: (junk: unknown[]) => object,
    ) =>
      body(
        Array.from({ length: count - countJson(body([]))[kind] }, () =>
          kind === 'values' ? 0 : {},
        ),
      );

    try {
      for (const [name, [url, route], body] of bodies) {
        const most = byRoute.get(route)!;
        for (const kind of ['values', 'containers'] as const) {
          pipe.mockClear();
          const atMost = await post(url, filled(kind, most[kind], body));
          expect(atMost.statusCode, `${name}: ${kind}`).toBe(400);
          expect(atMost.json<{ message: string }>().message, `${name}: ${kind}`).not.toMatch(
            /^Request body has too many/,
          );
          expect(bodiesValidated(), `${name}: at the most ${kind}`).toBe(1);
          for (const count of [most[kind] + 1, 20_000]) {
            pipe.mockClear();
            warn.mockClear();
            expectRefused(await post(url, filled(kind, count, body)), refusals[kind](most[kind]));
            expect(bodiesValidated(), `${name}: ${count} ${kind}`).toBe(0);
            expect(warn.mock.calls.map(([line]) => String(line))).toContain(
              `Refused request 400 on ${route}: ${codes[kind]}`,
            );
          }
        }
      }
    } finally {
      pipe.mockRestore();
      warn.mockRestore();
    }
  });

  it('takes the largest requests that its settings allow, in the forms of the most values (#251)', async () => {
    const times = <T>(count: number, make: (index: number) => T): T[] =>
      Array.from({ length: count }, (_, index) => make(index));
    const byRoute = bodyValuesByRoute(app.get<AppConfig>(APP_CONFIG), BODY_LIMIT);
    const taken = async (url: string, body: object, status: number, route = `POST ${url}`) => {
      const counted = countJson(body);
      const most = byRoute.get(route)!;
      expect(counted.values, url).toBeLessThanOrEqual(most.values);
      expect(counted.containers, url).toBeLessThanOrEqual(most.containers);
      const response = await post(url, body);
      expect(response.statusCode, `${url}: ${response.body}`).toBe(status);
      return response;
    };

    await taken('/triples', DENSEST_TRIPLE, 201);
    await taken('/triples', largestTriple(9), 201);
    const batch = await taken(
      '/triples/batch',
      { mode: 'all-or-nothing', includeItems: true, items: times(3, largestTriple) },
      201,
    );
    const ids = batch
      .json<{ items: { triple: { tripleId: string } }[] }>()
      .items.map((item) => item.triple.tripleId);
    // An item whose components have all six fields fails alone in a best-effort batch.
    const bestEffort = await taken(
      '/triples/batch',
      { mode: 'best-effort', items: [largestTriple(6), largestBestEffortItem(7)] },
      201,
    );
    expect(bestEffort.json()).toMatchObject({ total: 2, succeeded: 1, failed: 1 });
    await taken(
      '/triples/transaction',
      {
        insert: times(3, (index) => largestTriple(index + 3)),
        deleteTripleIds: ids.slice(0, 2),
        dryRun: true,
      },
      200,
    );
    const predicate = { termType: 'iri', value: largestTriple(0).predicate.value };
    await taken(
      '/triples/subjects/search',
      {
        patterns: [
          { predicate, objects: [largestComponent(0), largestComponent(1)] },
          { predicate, objects: [largestComponent(0)] },
        ],
        limit: 10,
        includeMetadata: true,
      },
      200,
    );
    const subjectId = await storedSubjectId();
    await taken(
      `/validation/subjects/${subjectId}`,
      {
        shape: {
          id: 'https://example.org/shapes/Bounds',
          targetClass: 'https://example.org/Bounds',
          // Its in values with the fields they leave out as null.
          properties: [largestShapeProperty(2), largestShapeProperty(1)],
          source: 'code',
          description: 'A JSON shape at its maxima',
        },
      },
      200,
      'POST /validation/subjects/:subjectValueListId',
    );
  });

  it('takes an offset up to TRIPLE_QUERY_MAX_OFFSET and points deeper pages to the cursor', async () => {
    expect((await get('/triples?offset=5')).statusCode).toBe(200);
    expectRefused(
      await get('/triples?offset=6'),
      'offset must be an integer between 0 and 5; page deeper with cursor',
    );
  });

  it('pages the subject reads by TRIPLE_SUBJECT_PAGE_SIZE triples with nextCursor', async () => {
    // Five triples of one subject are three pages, the middle one full; two of another are one page.
    const OTHER = 'https://example.org/Bounds/2';
    await post('/triples/batch', { items: triples(3) });
    await post('/triples/batch', { items: [triple(3), triple(4)] });
    await post('/triples/batch', { items: [triple(7, OTHER), triple(8, OTHER)] });
    type Ids = { items: { subjectValueListId: string; predicateValueListId: string }[] };
    const idsOf = async (subject: string) =>
      (
        await get(`/triples?subjectType=uri&subjectValue=${encodeURIComponent(subject)}&limit=1`)
      ).json<Ids>().items[0]!;
    const routes = ({ subjectValueListId, predicateValueListId }: Ids['items'][number]) => [
      `/triples/subjects/${subjectValueListId}`,
      `/triples/subjects/${subjectValueListId}/predicates/${predicateValueListId}`,
    ];
    type Page = { items: { object: { rawValue: string } }[]; limit: number; nextCursor?: string };
    const values = (page: Page) => page.items.map((item) => item.object.rawValue);

    for (const route of routes(await idsOf(SUBJECT))) {
      const first = (await get(route)).json<Page>();
      expect(values(first)).toEqual(['0', '1']);
      expect(first.limit).toBe(2);
      expect(first.nextCursor).toEqual(expect.any(String));

      const middle = (await get(`${route}?cursor=${first.nextCursor}`)).json<Page>();
      expect(values(middle)).toEqual(['2', '3']);
      expect(middle.nextCursor).toEqual(expect.any(String));

      const last = (await get(`${route}?cursor=${middle.nextCursor}`)).json<Page>();
      expect(values(last)).toEqual(['4']);
      expect(last).not.toHaveProperty('nextCursor');

      expect((await get(`${route}?cursor=abc`)).statusCode).toBe(400);
    }
    // A subject of exactly one page has no nextCursor, which would lead to an empty page.
    for (const route of routes(await idsOf(OTHER))) {
      const only = (await get(route)).json<Page>();
      expect(values(only)).toEqual(['7', '8']);
      expect(only).not.toHaveProperty('nextCursor');
    }
  });

  /** The id of the subject of the JSON shape tests, stored with one triple. */
  const storedSubjectId = async (): Promise<string> => {
    await post('/triples', triple(1));
    return (
      await get(`/triples?subjectType=uri&subjectValue=${encodeURIComponent(SUBJECT)}&limit=1`)
    ).json<{ items: { subjectValueListId: string }[] }>().items[0]!.subjectValueListId;
  };

  it('takes a JSON shape up to its maxima of properties and in values', async () => {
    const subjectId = await storedSubjectId();
    const property = (values: number) => ({
      path: 'https://example.org/bounds/value',
      in: Array.from({ length: values }, (_, index) => ({ type: 'integer', value: String(index) })),
    });
    const validate = (properties: unknown[]) =>
      post(`/validation/subjects/${subjectId}`, {
        shape: {
          id: 'https://example.org/shapes/Bounds',
          targetClass: 'https://example.org/Bounds',
          properties,
        },
      });

    expect((await validate([property(2), property(1)])).statusCode).toBe(200);
    expectRefused(
      await validate([property(1), property(1), property(1)]),
      'shape.properties must contain at most 2 properties',
    );
    expectRefused(
      await validate([property(2), property(2)]),
      'shape.properties must contain at most 3 in values together',
    );
  });

  it(`takes the IRIs of a JSON shape up to ${SHAPE_IRI_MAX_LENGTH} characters (#249)`, async () => {
    const subjectId = await storedSubjectId();
    const iri = (length: number) => 'https://example.org/'.padEnd(length, 'i');
    const validate = (field: 'id' | 'targetClass' | 'path' | 'class', length: number) => {
      const shape = {
        id: 'https://example.org/shapes/Bounds',
        targetClass: 'https://example.org/Bounds',
        properties: [{ path: 'https://example.org/bounds/value', class: 'https://example.org/C' }],
      };
      if (field === 'id' || field === 'targetClass') shape[field] = iri(length);
      else shape.properties[0]![field] = iri(length);
      return post(`/validation/subjects/${subjectId}`, { shape });
    };
    const names = {
      id: 'shape.id',
      targetClass: 'shape.targetClass',
      path: 'shape.properties.0.path',
      class: 'shape.properties.0.class',
    } as const;

    for (const [field, name] of Object.entries(names) as [keyof typeof names, string][]) {
      expect((await validate(field, SHAPE_IRI_MAX_LENGTH)).statusCode).toBe(200);
      expectRefused(
        await validate(field, SHAPE_IRI_MAX_LENGTH + 1),
        `${name} must be shorter than or equal to ${SHAPE_IRI_MAX_LENGTH} characters`,
      );
    }
  });

  it('counts the IRIs of a JSON shape in UTF-16 code units (#249)', async () => {
    const subjectId = await storedSubjectId();
    const base = 'https://example.org/';
    const room = SHAPE_IRI_MAX_LENGTH - base.length;
    // What fills an IRI to the maximum: a character of one code unit outside ASCII, a character of
    // a surrogate pair, and one followed by U+FE0F, of three code units together.
    const fills = {
      'U+4E2D': '\u4E2D'.repeat(room),
      'U+1F600': '\u{1F600}'.repeat(room / 2),
      'U+1F600 U+FE0F': '\u{1F600}\uFE0F'.repeat(room / 3),
    };
    const validate = (id: string) =>
      post(`/validation/subjects/${subjectId}`, {
        shape: {
          id,
          targetClass: 'https://example.org/Bounds',
          properties: [{ path: 'https://example.org/bounds/value' }],
        },
      });

    for (const [name, fill] of Object.entries(fills)) {
      expect((base + fill).length, name).toBe(SHAPE_IRI_MAX_LENGTH);
      expect((await validate(base + fill)).statusCode, name).toBe(200);
      expectRefused(
        await validate(`${base}a${fill}`),
        `shape.id must be shorter than or equal to ${SHAPE_IRI_MAX_LENGTH} characters`,
      );
    }
  });
});
