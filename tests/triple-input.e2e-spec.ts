import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';

const iri = (value: string) => ({ term: `<https://input.e2e/${value}>` });
const valid = { subject: iri('s'), predicate: iri('p'), object: { term: '"o"' } };
const ABOVE_BIGINT = '9223372036854775808';

// #126: a request with a missing or malformed part is the caller's mistake: 400 naming the field,
// never a 500 or the text of an internal error.
describe('Triple input that the API refuses with 400', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  const send = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });

  beforeAll(async () => {
    ({ app, db } = await startTestApp());
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  async function expect400(response: Awaited<ReturnType<typeof send>>, mentions: string) {
    expect(response.statusCode, response.body).toBe(400);
    expect(response.body).toContain(mentions);
    expect(response.body).not.toMatch(/TypeError|Cannot read properties|is not a function/);
  }

  const missingObject = { subject: iri('s'), predicate: iri('p') };
  const objectValue = {
    subject: iri('s'),
    predicate: iri('p'),
    object: { termType: 'literal', value: { a: 1 } },
  };

  // `pipe`: the ValidationPipe refuses the whole request, a best-effort batch too; `item`: the parser
  // refuses it, which fails only that item of a best-effort batch.
  it.each([
    ['a missing object', missingObject, 'object', 'pipe'],
    ['an object as a value', objectValue, 'value', 'pipe'],
    ['an array as a component', { ...valid, object: [{ term: '"o"' }] }, 'object', 'pipe'],
    ['U+0000 in a term', { ...valid, object: { term: '"a\u0000b"' } }, 'U+0000', 'item'],
    [
      'U+0000 escaped in a quoted term',
      { ...valid, object: { term: '"a\\u0000b"' } },
      'U+0000',
      'item',
    ],
    [
      'U+0000 in a legacy value',
      { ...valid, object: { type: 'string', value: 'a\u0000b' } },
      'U+0000',
      'item',
    ],
  ])(
    '%s, on POST /triples, in a batch item and in a transaction',
    async (_case, triple, mentions, refusedBy) => {
      await expect400(await send('POST', '/triples', triple), mentions);
      await expect400(
        await send('POST', '/triples/batch', { mode: 'all-or-nothing', items: [valid, triple] }),
        mentions,
      );
      const bestEffort = await send('POST', '/triples/batch', {
        mode: 'best-effort',
        items: [valid, triple],
      });
      if (refusedBy === 'pipe') await expect400(bestEffort, mentions);
      else {
        expect(bestEffort.statusCode).toBe(201);
        expect(bestEffort.json().items[1]).toMatchObject({
          success: false,
          error: { statusCode: 400 },
        });
        expect(JSON.stringify(bestEffort.json().items[1])).toContain(mentions);
      }
      await expect400(
        await send('POST', '/triples/transaction', {
          deleteTripleIds: [],
          insert: [triple],
          dryRun: true,
        }),
        mentions,
      );
    },
  );

  it('refuses ids that PostgreSQL could not take as a bigint, in the query, a cursor and a deletion', async () => {
    for (const name of ['tripleId', 'subjectId', 'predicateId', 'objectId', 'cursor']) {
      await expect400(await send('GET', `/triples?${name}=abc`), name);
      await expect400(await send('GET', `/triples?${name}=${ABOVE_BIGINT}`), name);
    }
    expect((await send('GET', '/triples?subjectId=9223372036854775807')).statusCode).toBe(200);
    await expect400(
      await send('POST', '/triples/transaction', {
        deleteTripleIds: [ABOVE_BIGINT],
        insert: [],
        dryRun: true,
      }),
      'deleteTripleIds',
    );
  });

  it('refuses an empty or null body, and an array where an object belongs, in the search and the legacy shape route', async () => {
    await expect400(
      await app.inject({
        method: 'POST',
        url: '/triples',
        headers: { 'content-type': 'application/json' },
        payload: '{}',
      }),
      'subject',
    );
    await expect400(
      await app.inject({
        method: 'POST',
        url: '/triples',
        headers: { 'content-type': 'application/json' },
        payload: 'null',
      }),
      'subject',
    );
    await expect400(await send('POST', '/triples/subjects/search', { patterns: [[]] }), 'patterns');
    await expect400(await send('POST', '/validation/subjects/1', { shape: [] }), 'shape');
    await expect400(
      await send('POST', '/validation/subjects/1', {
        shape: {
          id: 'https://input.e2e/S',
          targetClass: 'https://input.e2e/C',
          properties: [[{ path: 'https://input.e2e/q', minCount: 1 }]],
        },
      }),
      'properties',
    );
  });

  // PostgreSQL's driver stores a lone surrogate as U+FFFD, another string than the one validated (#176).
  // Every part of a component, in both input styles, a quoted lexical form escaped inside the term included.
  it.each([
    ['term', 'object.term', { term: '"a\uD800b"' }],
    ['term, escaped in its quoted form', 'object.term', { term: '"a\\uDC00b"' }],
    ['IRI term', 'object.term', { term: '<https://input.e2e/o\uDBFF>' }],
    ['legacy value', 'object.value', { type: 'string', value: 'a\uDFFF' }],
    ['structured value', 'object.value', { termType: 'literal', value: '\uD800' }],
    [
      'datatype',
      'object.datatype',
      { termType: 'literal', value: 'a', datatype: 'https://input.e2e/type\uD800' },
    ],
    ['language', 'object.language', { termType: 'literal', value: 'a', language: 'en\uD800' }],
  ])(
    'refuses a lone surrogate in the %s of a component, on every write route',
    async (_case, field, object) => {
      const triple = { ...valid, object };
      const mentions = `${field} must be well-formed Unicode`;
      await expect400(await send('POST', '/triples', triple), mentions);
      await expect400(
        await send('POST', '/triples/batch', { mode: 'all-or-nothing', items: [valid, triple] }),
        mentions,
      );
      // A best-effort batch fails only that item, as with U+0000.
      const bestEffort = await send('POST', '/triples/batch', {
        mode: 'best-effort',
        items: [valid, triple],
      });
      expect(bestEffort.statusCode, bestEffort.body).toBe(201);
      expect(bestEffort.json().items[1]).toMatchObject({
        success: false,
        error: { statusCode: 400 },
      });
      expect(JSON.stringify(bestEffort.json().items[1])).toContain(mentions);
      await expect400(
        await send('POST', '/triples/transaction', {
          deleteTripleIds: [],
          insert: [triple],
          dryRun: true,
        }),
        mentions,
      );
    },
  );

  // A URL cannot carry a lone surrogate in UTF-8; the query's filter values are covered in tests/triples.request-mapper.spec.ts.
  it('refuses a lone surrogate in the subject search', async () => {
    await expect400(
      await send('POST', '/triples/subjects/search', {
        patterns: [
          { predicate: { term: '<https://input.e2e/p>' }, objects: [{ term: '"a\uD800"' }] },
        ],
      }),
      'object.term must be well-formed Unicode',
    );
  });

  // #238: an IRI holds none of the bidirectional formatting characters, those of RFC 3987 §4.1 and
  // those that Unicode added later, which would show `https://input.e2e/\u202E1-tneitap` as if it
  // ended in `patient-1`, and no line or paragraph separator, which would break its line.
  it.each([
    ['LRM', '\u200E'],
    ['RLM', '\u200F'],
    ['LRE', '\u202A'],
    ['RLE', '\u202B'],
    ['PDF', '\u202C'],
    ['LRO', '\u202D'],
    ['RLO', '\u202E'],
    ['LRI', '\u2066'],
    ['RLI', '\u2067'],
    ['FSI', '\u2068'],
    ['PDI', '\u2069'],
    ['ALM', '\u061C'],
    ['LS', '\u2028'],
    ['PS', '\u2029'],
  ])('refuses an IRI with the character %s in each place', async (_name, character) => {
    const bidi = `https://input.e2e/${character}1-tneitap`;
    const refused: Array<[object, string]> = [
      [{ ...valid, subject: { term: `<${bidi}>` } }, 'subject.term must be an absolute IRI'],
      [{ ...valid, predicate: { type: 'uri', value: bidi } }, 'predicate must be an absolute IRI'],
      [
        { ...valid, object: { termType: 'iri', value: bidi } },
        'object.value must be an absolute IRI',
      ],
      [
        { ...valid, object: { termType: 'literal', value: bidi, datatype: 'xsd:anyURI' } },
        'object.value must be an IRI reference',
      ],
      [
        { ...valid, object: { term: `"${bidi}"^^xsd:anyURI` } },
        'object.value must be an IRI reference',
      ],
    ];
    for (const [triple, mentions] of refused) {
      await expect400(await send('POST', '/triples', triple), mentions);
    }
    await expect400(
      await send('POST', '/triples/transaction', {
        deleteTripleIds: [],
        insert: [refused[0]![0]],
        dryRun: true,
      }),
      'subject.term must be an absolute IRI',
    );
  });

  it('takes well-formed text with characters above U+FFFF and U+FFFD itself', async () => {
    for (const term of ['"Zoë 😀"', '"a\uFFFDb"', '<https://input.e2e/😀>']) {
      const response = await send('POST', '/triples', { ...valid, object: { term } });
      expect(response.statusCode, `${term}: ${response.body}`).toBe(201);
    }
  });

  // The kinds of an sh:in value are those of a triple component: an unknown one gave an InViolation with 200 (#174).
  it.each([
    ['type', { type: 'foo', value: 'final' }],
    ['termType', { termType: 'blank', value: 'final' }],
  ])('refuses an unknown %s of an sh:in value in the legacy shape route', async (name, value) => {
    const shape = (member: object) => ({
      shape: {
        id: 'https://input.e2e/S',
        targetClass: 'https://input.e2e/C',
        properties: [{ path: 'https://input.e2e/status', in: [member] }],
      },
    });
    await expect400(await send('POST', '/validation/subjects/1', shape(value)), name);
    const known = await send(
      'POST',
      '/validation/subjects/1',
      shape(
        name === 'type'
          ? { type: 'string', value: 'final' }
          : { termType: 'literal', value: 'final' },
      ),
    );
    expect(known.statusCode, known.body).not.toBe(400);
  });

  it('refuses U+0000 in a filter value of the query', async () => {
    await expect400(
      await send(
        'GET',
        `/triples?subjectType=string&subjectValue=${encodeURIComponent('a\u0000b')}`,
      ),
      'U+0000',
    );
  });
});
