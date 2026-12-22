import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LITERAL_DATATYPES } from '../src/domain/datatypes/literal-datatypes';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { RESERVED_NAMESPACE_MESSAGE } from '../src/infrastructure/onedb-triples/triple-rdf-metadata';
import { TripleRepository } from '../src/infrastructure/onedb-triples/triple.repository';
import { storeTripleBelowTheApi } from './stored-triples.helper';
import { resetOneDbTestData } from './onedb-test-db';
import { openApiSchemas, undeclaredFields } from './openapi-document.helper';
import { startTestApp } from './test-app.helper';
import { t } from './triple-terms.helper';

describe('Triples API', () => {
  let app!: NestFastifyApplication;
  let databaseService!: DatabaseService;

  beforeAll(async () => {
    // The maxima of the subject search that the tests below expect, whatever .env says.
    process.env.TRIPLE_SEARCH_MAX_PATTERNS = '20';
    process.env.TRIPLE_SEARCH_MAX_OBJECTS = '10000';
    // Fails, like every suite that needs PostgreSQL, when it is unreachable. The request body limit
    // of production (HTTP_BODY_LIMIT_BYTES), not Fastify's 1 MiB.
    ({ app, db: databaseService } = await startTestApp({ bodyLimit: 8 * 1024 * 1024 }));
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    delete process.env.TRIPLE_SEARCH_MAX_PATTERNS;
    delete process.env.TRIPLE_SEARCH_MAX_OBJECTS;
  });

  it('creates and reads triples through generic /triples endpoints', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/55',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: true,
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    const readResponse = await app.inject({
      method: 'GET',
      url: `/triples/${createdTriple.tripleId}`,
    });

    expect(readResponse.statusCode).toBe(200);
    expect(readResponse.json()).toEqual(createdTriple);
  });

  it('reads expanded triples generically by subject through a dedicated retrieval route', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/retrieve-by-subject',
            },
            predicate: {
              type: 'uri',
              value: 'https://example.org/hasStatus',
            },
            object: {
              type: 'string',
              value: 'final',
            },
          },
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/retrieve-by-subject',
            },
            predicate: {
              type: 'uri',
              value: 'https://example.org/hasFlag',
            },
            object: {
              type: 'boolean',
              value: true,
            },
          },
        ],
      },
    });

    expect(createResponse.statusCode).toBe(201);
    const batch = createResponse.json();
    const subjectValueListId = batch.items[0]?.triple?.subjectValueListId;

    const response = await app.inject({
      method: 'GET',
      url: `/triples/subjects/${subjectValueListId}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      limit: 10000,
      offset: 0,
      items: [
        {
          subjectValueListId,
          predicate: {
            rawValue: 'https://example.org/hasStatus',
          },
        },
        {
          subjectValueListId,
          predicate: {
            rawValue: 'https://example.org/hasFlag',
          },
        },
      ],
    });
  });

  it('reads expanded triples generically by subject and predicate with optional lightweight output', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/retrieve-by-predicate',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'final',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);
    const createdTriple = createResponse.json();

    const response = await app.inject({
      method: 'GET',
      url: `/triples/subjects/${createdTriple.subjectValueListId}/predicates/${createdTriple.predicateValueListId}?includeMetadata=false`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          tripleId: createdTriple.tripleId,
          subjectValueListId: createdTriple.subjectValueListId,
          predicateValueListId: createdTriple.predicateValueListId,
          objectValueListId: createdTriple.objectValueListId,
          subject: {
            valueListId: createdTriple.subjectValueListId,
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/Observation/retrieve-by-predicate',
          },
          predicate: {
            valueListId: createdTriple.predicateValueListId,
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/hasStatus',
          },
          object: {
            valueListId: createdTriple.objectValueListId,
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'final',
          },
        },
      ],
      limit: 10000,
      offset: 0,
    });
  });

  it('finds complete subject graphs that match all generic RDF patterns', async () => {
    const typePredicate = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
    const seasonPredicate = 'https://example.org/forSeason';
    const subjects = [
      {
        subject: 'https://example.org/Resource/subject-graph-a',
        type: 'https://example.org/Type/A',
        season: 'https://example.org/Season/2026',
      },
      {
        subject: 'https://example.org/Resource/subject-graph-b',
        type: 'https://example.org/Type/B',
        season: 'https://example.org/Season/2026',
      },
      {
        subject: 'https://example.org/Resource/subject-graph-c',
        type: 'https://example.org/Type/A',
        season: 'https://example.org/Season/2025',
      },
    ];

    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        includeItems: false,
        items: subjects.flatMap(({ subject, type, season }) => [
          {
            subject: { type: 'uri', value: subject },
            predicate: { type: 'uri', value: typePredicate },
            object: { type: 'uri', value: type },
          },
          {
            subject: { type: 'uri', value: subject },
            predicate: { type: 'uri', value: seasonPredicate },
            object: { type: 'uri', value: season },
          },
        ]),
      },
    });

    expect(createResponse.statusCode).toBe(201);
    expect(createResponse.json()).toMatchObject({ total: 6, succeeded: 6, items: [] });

    const response = await app.inject({
      method: 'POST',
      url: '/triples/subjects/search',
      payload: {
        patterns: [
          {
            predicate: { type: 'uri', value: typePredicate },
            objects: [
              { type: 'uri', value: 'https://example.org/Type/A' },
              { type: 'uri', value: 'https://example.org/Type/B' },
            ],
          },
          {
            predicate: { type: 'uri', value: seasonPredicate },
            objects: [{ type: 'uri', value: 'https://example.org/Season/2026' }],
          },
        ],
        includeMetadata: false,
        limit: 1,
      },
    });

    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.limit).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.nextCursor).toEqual(expect.any(String));
    expect(
      result.items.map((item: { subject: { rawValue: string } }) => item.subject.rawValue),
    ).toEqual([subjects[0]!.subject]);
    for (const item of result.items as Array<{
      triples: Array<{ predicate: { rawValue: string } }>;
    }>) {
      expect(item.triples.map((triple) => triple.predicate.rawValue)).toEqual(
        expect.arrayContaining([typePredicate, seasonPredicate]),
      );
    }

    const secondResponse = await app.inject({
      method: 'POST',
      url: '/triples/subjects/search',
      payload: {
        patterns: [
          {
            predicate: { type: 'uri', value: typePredicate },
            objects: [
              { type: 'uri', value: 'https://example.org/Type/A' },
              { type: 'uri', value: 'https://example.org/Type/B' },
            ],
          },
          {
            predicate: { type: 'uri', value: seasonPredicate },
            objects: [{ type: 'uri', value: 'https://example.org/Season/2026' }],
          },
        ],
        includeMetadata: false,
        limit: 1,
        cursor: result.nextCursor,
      },
    });

    expect(secondResponse.statusCode).toBe(200);
    expect(secondResponse.json()).toMatchObject({
      limit: 1,
      items: [{ subject: { rawValue: subjects[1]!.subject } }],
    });
    expect(secondResponse.json().nextCursor).toBeUndefined();
  });

  it('pages up to 1000 items when a client asks for it and 50 items without a limit', async () => {
    const typePredicate = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
    const pagedType = 'https://example.org/Type/Paged';
    const subjectCount = 120;

    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        includeItems: false,
        items: Array.from({ length: subjectCount }, (_, index) => ({
          subject: { type: 'uri', value: `https://example.org/Resource/paged-${index}` },
          predicate: { type: 'uri', value: typePredicate },
          object: { type: 'uri', value: pagedType },
        })),
      },
    });
    expect(createResponse.statusCode).toBe(201);

    const query = (limit?: string) => ({
      predicateType: 'uri',
      predicateValue: typePredicate,
      objectType: 'uri',
      objectValue: pagedType,
      includeMetadata: 'false',
      ...(limit ? { limit } : {}),
    });

    const defaultTriples = await app.inject({ method: 'GET', url: '/triples', query: query() });
    expect(defaultTriples.statusCode).toBe(200);
    expect(defaultTriples.json()).toMatchObject({ limit: 50, nextCursor: expect.any(String) });
    expect(defaultTriples.json().items).toHaveLength(50);

    const largeTriples = await app.inject({ method: 'GET', url: '/triples', query: query('1000') });
    expect(largeTriples.statusCode).toBe(200);
    expect(largeTriples.json().limit).toBe(1000);
    expect(largeTriples.json().items).toHaveLength(subjectCount);
    expect(largeTriples.json().nextCursor).toBeUndefined();

    const tooLargeTriples = await app.inject({
      method: 'GET',
      url: '/triples',
      query: query('1001'),
    });
    expect(tooLargeTriples.statusCode).toBe(400);

    const search = (limit?: number | null) =>
      app.inject({
        method: 'POST',
        url: '/triples/subjects/search',
        payload: {
          patterns: [
            {
              predicate: { type: 'uri', value: typePredicate },
              objects: [{ type: 'uri', value: pagedType }],
            },
          ],
          ...(limit === undefined ? {} : { limit }),
        },
      });

    const defaultSearch = await search();
    expect(defaultSearch.statusCode).toBe(200);
    expect(defaultSearch.json()).toMatchObject({ limit: 50, nextCursor: expect.any(String) });
    expect(defaultSearch.json().items).toHaveLength(50);

    // A null limit, like a missing one, gives the default page.
    const nullSearch = await search(null);
    expect(nullSearch.statusCode).toBe(200);
    expect(nullSearch.json()).toMatchObject({ limit: 50, nextCursor: expect.any(String) });
    expect(nullSearch.json().items).toHaveLength(50);

    const largeSearch = await search(1000);
    expect(largeSearch.statusCode).toBe(200);
    expect(largeSearch.json().limit).toBe(1000);
    expect(largeSearch.json().items).toHaveLength(subjectCount);
    expect(largeSearch.json().nextCursor).toBeUndefined();

    const tooLargeSearch = await search(1001);
    expect(tooLargeSearch.statusCode).toBe(400);
  });

  it('creates duplicate triples atomically in /triples/batch all-or-nothing mode and reuses the same stored triple', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-dedup-api',
            },
            predicate: {
              type: 'uri',
              value: 'https://example.org/hasStatus',
            },
            object: {
              type: 'string',
              value: 'final',
            },
          },
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-dedup-api',
            },
            predicate: {
              type: 'uri',
              value: 'https://example.org/hasStatus',
            },
            object: {
              type: 'string',
              value: 'final',
            },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(201);

    const batch = response.json();
    expect(batch).toMatchObject({
      mode: 'all-or-nothing',
      total: 2,
      succeeded: 2,
      failed: 0,
    });
    expect(batch.items).toHaveLength(2);
    expect(batch.items[0]?.success).toBe(true);
    expect(batch.items[1]?.success).toBe(true);
    expect(batch.items[0]?.triple).toEqual(batch.items[1]?.triple);

    const createdTriple = batch.items[0]?.triple;

    const tripleCount = await databaseService.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "Triples" WHERE "subjectId" = $1 AND "predicateId" = $2 AND "objectId" = $3',
      [
        createdTriple.subjectValueListId,
        createdTriple.predicateValueListId,
        createdTriple.objectValueListId,
      ],
    );

    expect(tripleCount.rows[0]?.count).toBe('1');
  });

  it('supports compact all-or-nothing batch responses without changing stored triples', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        includeItems: false,
        items: [
          {
            subject: { type: 'uri', value: 'https://example.org/Observation/batch-compact-api' },
            predicate: { type: 'uri', value: 'https://example.org/hasStatus' },
            object: { type: 'string', value: 'final' },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      mode: 'all-or-nothing',
      total: 1,
      succeeded: 1,
      failed: 0,
      items: [],
    });

    const queryResponse = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/batch-compact-api',
      },
    });
    expect(queryResponse.statusCode).toBe(200);
    expect(queryResponse.json().items).toHaveLength(1);
  });

  it('stores and returns literals far above the btree index entry limit through /triples/batch', async () => {
    let seed = 20261009;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const longText = Array.from({ length: 50_000 }, () =>
      String.fromCharCode(33 + (next() % 90)),
    ).join('');
    const bytes = Array.from({ length: 30_000 }, () =>
      (next() % 256).toString(16).padStart(2, '0').toUpperCase(),
    ).join('');
    const subject = 'https://example.org/Document/large-literals-api';
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        includeItems: false,
        items: [
          {
            subject: { termType: 'iri', value: subject },
            predicate: { termType: 'iri', value: 'https://example.org/text' },
            object: { termType: 'literal', value: longText, datatype: 'xsd:string' },
          },
          {
            subject: { termType: 'iri', value: subject },
            predicate: { termType: 'iri', value: 'https://example.org/image' },
            object: { termType: 'literal', value: bytes, datatype: 'xsd:hexBinary' },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(201);
    const queryResponse = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { subjectType: 'uri', subjectValue: subject, includeMetadata: 'false' },
    });
    expect(queryResponse.statusCode).toBe(200);
    const values = queryResponse
      .json()
      .items.map((item: { object: { rawValue: unknown } }) => item.object.rawValue);
    expect(values).toEqual(expect.arrayContaining([longText, bytes]));
  });

  it('writes nothing of an all-or-nothing /triples/batch with a malformed item', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-rollback-api',
            },
            predicate: {
              type: 'uri',
              value: 'https://example.org/hasStatus',
            },
            object: {
              type: 'string',
              value: 'draft',
            },
          },
          {
            subject: {
              term: '<https://example.org/Observation/batch-rollback-api>',
            },
            predicate: {
              term: '<https://example.org/hasStatus>',
            },
            object: {
              termType: 'literal',
              value: '25:00:00',
              datatype: 'xsd:time',
            },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(400);
    // The message of the item that failed, and its position (#130).
    expect(response.json()).toEqual({
      statusCode: 400,
      message: 'object.value must be a valid xsd:time lexical form',
      path: '/triples/batch',
      method: 'POST',
      timestamp: expect.any(String),
      index: 1,
    });

    const queryResponse = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/batch-rollback-api',
      },
    });

    expect(queryResponse.statusCode).toBe(200);
    expect(queryResponse.json()).toEqual({
      items: [],
      limit: 50,
      offset: 0,
    });
  });

  it('names the item that refuses an all-or-nothing /triples/batch by its index', async () => {
    const item = (name: string, object: object = { type: 'string', value: 'final' }) => ({
      subject: { type: 'uri', value: `https://example.org/Observation/${name}` },
      predicate: { type: 'uri', value: 'https://example.org/hasStatus' },
      object,
    });
    const refusal = async (items: object[]) => {
      const response = await app.inject({
        method: 'POST',
        url: '/triples/batch',
        payload: { mode: 'all-or-nothing', items },
      });
      expect(response.statusCode).toBe(400);
      return response.json();
    };
    const payload = (index: number, message: string) => ({
      statusCode: 400,
      message,
      method: 'POST',
      path: '/triples/batch',
      timestamp: expect.any(String),
      index,
    });

    // An invalid value, which the parse of its datatype refuses.
    expect(
      await refusal([item('a'), item('b', { type: 'integer', value: 'twelve' }), item('c')]),
    ).toEqual(payload(1, 'object must be a whole-number string'));
    // Triples that may not be written: a literal subject, and one in HD's reserved namespace.
    expect(
      await refusal([
        item('a'),
        item('b'),
        { ...item('c'), subject: { type: 'string', value: 'a literal' } },
      ]),
    ).toEqual(payload(2, 'subject must be an IRI; only the object of a triple can be a literal'));
    expect(
      await refusal([
        { ...item('a'), predicate: { type: 'uri', value: 'urn:healthydata:onedb:meta:note' } },
        item('b'),
      ]),
    ).toEqual(payload(0, RESERVED_NAMESPACE_MESSAGE));
    // Of two items that fail, the first.
    expect(
      await refusal([
        item('a'),
        item('b', { type: 'integer', value: 'twelve' }),
        item('c', { type: 'integer', value: 'thirteen' }),
      ]),
    ).toMatchObject({ index: 1 });
    const stored = await databaseService.query<{ count: string }>(
      'SELECT count(*)::text AS "count" FROM "Triples"',
    );
    expect(stored.rows[0]?.count).toBe('0');
  });

  it('returns the RDF term fields of a subject search by default, as every read of triples does', async () => {
    const subject = { type: 'uri', value: 'https://example.org/Observation/search-default' };
    const predicate = { type: 'uri', value: 'https://example.org/hasStatus' };
    const object = { type: 'string', value: 'final' };
    const created = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: { subject, predicate, object },
    });
    expect(created.statusCode).toBe(201);
    const search = async (includeMetadata?: boolean) =>
      (
        await app.inject({
          method: 'POST',
          url: '/triples/subjects/search',
          payload: {
            patterns: [{ predicate, objects: [object] }],
            ...(includeMetadata === undefined ? {} : { includeMetadata }),
          },
        })
      ).json();

    // The default is true since #130, as on the GET /triples routes.
    expect(await search()).toEqual({
      items: [
        {
          subjectValueListId: created.json().subjectValueListId,
          subject: created.json().subject,
          triples: [created.json()],
        },
      ],
      limit: 50,
    });
    expect(await search(true)).toEqual(await search());
    const [light] = (await search(false)).items[0].triples;
    expect(light.object).toEqual({
      valueListId: created.json().objectValueListId,
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'final',
    });
  });

  it('returns per-item failures in /triples/batch best-effort mode while keeping successful writes', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'best-effort',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-best-effort-api',
            },
            predicate: {
              type: 'uri',
              value: 'https://example.org/hasStatus',
            },
            object: {
              type: 'string',
              value: 'final',
            },
          },
          {
            subject: {
              term: '<https://example.org/Observation/batch-best-effort-api>',
            },
            predicate: {
              term: '<https://example.org/hasStatus>',
            },
            object: {
              termType: 'literal',
              value: '25:00:00',
              datatype: 'xsd:time',
            },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(201);

    const batch = response.json();
    expect(batch).toMatchObject({
      mode: 'best-effort',
      total: 2,
      succeeded: 1,
      failed: 1,
    });
    expect(batch.items).toHaveLength(2);
    expect(batch.items[0]).toMatchObject({
      index: 0,
      success: true,
    });
    expect(batch.items[1]).toMatchObject({
      index: 1,
      success: false,
      error: {
        statusCode: 400,
        message: 'object.value must be a valid xsd:time lexical form',
      },
    });

    const createdTriple = batch.items[0]?.triple;

    const queryResponse = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/batch-best-effort-api',
      },
    });

    expect(queryResponse.statusCode).toBe(200);
    expect(queryResponse.json()).toEqual({
      items: [createdTriple],
      limit: 50,
      offset: 0,
    });
  });

  it('reports a best-effort item that committed as a success without its triple when reading it back fails (#272)', async () => {
    const readBack = vi.spyOn(app.get(TripleRepository), 'findTripleById').mockRejectedValueOnce(
      new ServiceUnavailableException({
        code: 'DatabaseUnavailable',
        message: 'Database is unavailable',
        retryable: true,
      }),
    );
    const subject = 'https://example.org/Observation/batch-read-back';
    const status = (value: string) => t(subject, 'https://example.org/hasStatus', value, true);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/triples/batch',
        payload: { mode: 'best-effort', items: [status('final'), status('amended')] },
      });

      expect(response.statusCode).toBe(201);
      const batch = response.json();
      expect(batch).toEqual({
        mode: 'best-effort',
        total: 2,
        succeeded: 2,
        failed: 0,
        items: [
          { index: 0, success: true },
          {
            index: 1,
            success: true,
            triple: expect.objectContaining({
              object: expect.objectContaining({ rawValue: 'amended' }),
            }),
          },
        ],
      });
      // Both committed: the first is read like any other.
      const stored = await app.inject({
        method: 'GET',
        url: '/triples',
        query: { subjectType: 'uri', subjectValue: subject },
      });
      expect(
        stored
          .json()
          .items.map((triple: { object: { rawValue: string } }) => triple.object.rawValue),
      ).toEqual(['final', 'amended']);
      // The read that failed is logged, with the item and the status.
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Batch item 0 committed as triple \d+, but reading it back failed: 503 /,
        ),
      );
    } finally {
      readBack.mockRestore();
      warn.mockRestore();
    }
  });

  it('accepts Turtle-like RDF terms and stores integer literals through dtInteger', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Patient/term-1>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '2',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    // Only what TripleValueResponseDto declares (#130).
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 5,
      dataType: 'dtInteger',
      rawValue: '2',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:integer',
      rdfTerm: '2',
    });
  });

  it('accepts explicit xsd:dateTime literals and normalizes them to UTC through dtDateTime', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/recorded-at>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"2026-04-15T15:45:00+02:00"^^xsd:dateTime',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    // Only what TripleValueResponseDto declares (#130).
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 10,
      dataType: 'dtDateTime',
      rawValue: '2026-04-15T13:45:00.000Z',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:dateTime',
      rdfTerm: '"2026-04-15T13:45:00.000Z"^^xsd:dateTime',
    });
  });

  it('accepts explicit xsd:time literals and stores them through dtTime', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/effective-time>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"13:45:00.123"^^xsd:time',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    // Only what TripleValueResponseDto declares (#130).
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 9,
      dataType: 'dtTime',
      rawValue: '13:45:00.123',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:time',
      rdfTerm: '"13:45:00.123"^^xsd:time',
    });
  });

  it('accepts explicit xsd:hexBinary literals and stores them through dtBinary', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/blob-1>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"0a0b"^^xsd:hexBinary',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    // Only what TripleValueResponseDto declares (#130).
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 13,
      dataType: 'dtBinary',
      rawValue: '0A0B',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:hexBinary',
      rdfTerm: '"0A0B"^^xsd:hexBinary',
    });
  });

  it('stores an xsd:anyURI literal in its own table, apart from the IRIs and without annotation triples', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Patient/meta-1>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"https://example.org/not-an-iri-resource"^^xsd:anyURI',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    // Only what TripleValueResponseDto declares (#130).
    expect(createdTriple.object).toEqual({
      valueListId: createdTriple.objectValueListId,
      dataTypeId: 15,
      dataType: 'dtTypedLiteral',
      rawValue: 'https://example.org/not-an-iri-resource',
      datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:anyURI',
      rdfTerm: '"https://example.org/not-an-iri-resource"^^xsd:anyURI',
    });

    // One triple, no annotations; the literal is not an IRI, so it is not in the IRI table.
    const storedTriples = await databaseService.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "Triples"',
    );
    expect(storedTriples.rows[0]?.count).toBe('1');
    const asIri = await databaseService.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "dtIri" WHERE "value" = $1',
      ['https://example.org/not-an-iri-resource'],
    );
    expect(asIri.rows[0]?.count).toBe('0');
    const typed = await databaseService.query<{ datatype: string }>(
      'SELECT d."value" AS "datatype" FROM "dtTypedLiteral" AS l INNER JOIN "literalDatatypes" AS d ON d."id" = l."datatypeId" WHERE l."value" = $1',
      ['https://example.org/not-an-iri-resource'],
    );
    expect(typed.rows.map((row) => row.datatype)).toEqual([
      'http://www.w3.org/2001/XMLSchema#anyURI',
    ]);
  });

  it('returns only the fields that the OpenAPI document declares, for a value of every datatype, with and without metadata (#130)', async () => {
    // A lexical form of each row of the registry, as its specs have them; xsd:anyURI is one.
    const samples: Record<string, string> = {
      'xsd:string': 'text',
      'xsd:boolean': '1',
      'xsd:short': '7',
      'xsd:int': '7',
      'xsd:long': '7',
      'xsd:integer': '7',
      'xsd:decimal': '1.50',
      'xsd:double': '1.5',
      'xsd:float': '1.5',
      'xsd:date': '2026-04-15',
      'xsd:time': '13:45:00.10',
      'xsd:anyURI': '../a',
      'xsd:dateTime': '2026-04-15T15:45:00+02:00',
      'xsd:hexBinary': '0a',
    };
    expect(Object.keys(samples)).toEqual(LITERAL_DATATYPES.map((row) => row.prefixed));
    const objects = [
      ...LITERAL_DATATYPES.map((row) => `${JSON.stringify(samples[row.prefixed])}^^<${row.iri}>`),
      '<https://example.org/every-datatype/object>',
      '"tekst"@nl',
    ];
    const created = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        includeItems: true,
        items: objects.map((object, index) => ({
          subject: { term: '<https://example.org/every-datatype>' },
          predicate: { term: `<https://example.org/every-datatype/p${index}>` },
          object: { term: object },
        })),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const subjectValueListId = created.json().items[0].triple.subjectValueListId;
    const schemas = openApiSchemas(app);

    for (const includeMetadata of [true, false]) {
      const read = await app.inject({
        method: 'GET',
        url: `/triples/subjects/${subjectValueListId}?includeMetadata=${includeMetadata}`,
      });
      expect(read.statusCode, read.body).toBe(200);
      // A value of every typed value table, so of every read field of a table.
      expect(
        new Set(
          read
            .json()
            .items.map((triple: { object: { dataType: string } }) => triple.object.dataType),
        ),
      ).toEqual(new Set(schemas.TripleValueResponseDto!.properties!.dataType!.enum));
      expect(
        undeclaredFields(schemas, 'TripleCollectionResponseDto', read.json()),
        `includeMetadata=${includeMetadata}`,
      ).toEqual([]);
    }
  });

  // #140: the API stores typed literals of xsd:anyURI only; SQL outside the API can store one of
  // another datatype. Its reads name that datatype by its IRI, as the validator does, not xsd:string.
  it('names the datatype of a typed literal that SQL outside the API stored by its IRI', async () => {
    const subject = { type: 'uri', value: 'https://example.org/Measurement/1' } as const;
    const tripleIds = [];
    for (const [predicate, datatype] of [
      ['https://example.org/weight', 'https://example.org/units#kg'],
      ['https://example.org/length', 'urn:example:unit cm>'],
    ] as const)
      tripleIds.push(
        await storeTripleBelowTheApi(
          app,
          subject,
          { type: 'uri', value: predicate },
          { type: 'typedLiteral', value: '5', datatype },
        ),
      );

    const read = (await app.inject({ method: 'GET', url: `/triples/${tripleIds[0]}` })).json();
    // The stored datatype IRI is declared too (#130).
    expect(read.object).toEqual({
      valueListId: read.objectValueListId,
      dataTypeId: 15,
      dataType: 'dtTypedLiteral',
      rawValue: '5',
      datatype: 'https://example.org/units#kg',
      rdfTermType: 'literal',
      rdfDatatype: 'https://example.org/units#kg',
      rdfTerm: '"5"^^<https://example.org/units#kg>',
    });
    // A datatype IRI outside the IRI grammar is one term in rdfTerm, percent-encoded as an IRI is.
    const outside = (await app.inject({ method: 'GET', url: `/triples/${tripleIds[1]}` })).json();
    expect(outside.object).toEqual({
      valueListId: outside.objectValueListId,
      dataTypeId: 15,
      dataType: 'dtTypedLiteral',
      rawValue: '5',
      datatype: 'urn:example:unit cm>',
      rdfTermType: 'literal',
      rdfDatatype: 'urn:example:unit cm>',
      rdfTerm: '"5"^^<urn:example:unit%20cm%3E>',
    });
    // With includeMetadata=false the stored datatype IRI stays, as a language tag does.
    const light = await app.inject({
      method: 'GET',
      url: `/triples?tripleId=${tripleIds[0]}&includeMetadata=false`,
    });
    expect(light.json().items[0].object).toEqual({
      valueListId: read.objectValueListId,
      dataTypeId: 15,
      dataType: 'dtTypedLiteral',
      rawValue: '5',
      datatype: 'https://example.org/units#kg',
    });

    // The subject's triples, GET /triples/subjects/:id.
    const graph = await app.inject({
      method: 'GET',
      url: `/triples/subjects/${read.subjectValueListId}`,
    });
    expect(graph.statusCode).toBe(200);
    expect(
      (graph.json().items as { object: { rdfTerm?: string } }[]).map(
        (triple) => triple.object.rdfTerm,
      ),
    ).toEqual(['"5"^^<https://example.org/units#kg>', '"5"^^<urn:example:unit%20cm%3E>']);

    // The subject search, with the RDF term fields.
    const typed = { type: 'uri', value: 'https://example.org/Type/Measurement' };
    const type = { type: 'uri', value: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type' };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples',
          payload: { subject, predicate: type, object: typed },
        })
      ).statusCode,
    ).toBe(201);
    const search = await app.inject({
      method: 'POST',
      url: '/triples/subjects/search',
      payload: { patterns: [{ predicate: type, objects: [typed] }], includeMetadata: true },
    });
    expect(search.statusCode).toBe(200);
    const [found] = search.json().items as {
      triples: { object: { rdfDatatype?: string; rdfTerm?: string } }[];
    }[];
    expect(found!.triples.map((triple) => triple.object.rdfDatatype)).toEqual([
      'https://example.org/units#kg',
      'urn:example:unit cm>',
      undefined,
    ]);
  });

  it('supports semantically neutral query filters without /specification or /mapping routes', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/77',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'final',
        },
      },
    });

    const createdTriple = createResponse.json();

    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/77',
        predicateType: 'uri',
        predicateValue: 'https://example.org/hasStatus',
        objectType: 'string',
        objectValue: 'final',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [createdTriple],
      limit: 50,
      offset: 0,
    });
  });

  it('rejects incomplete semantic query filters', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'subjectType and subjectValue must be provided together for semantic filtering',
      path: '/triples?subjectType=uri',
      method: 'GET',
    });
  });

  it('rejects semantic query filters that provide a value without its datatype pair', async () => {
    const response = await app!.inject({
      method: 'GET',
      url: '/triples',
      query: {
        objectValue: 'final',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'objectType and objectValue must be provided together for semantic filtering',
      path: '/triples?objectValue=final',
      method: 'GET',
    });
  });

  it('rejects combining cursor-based paging with offset-based paging', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        cursor: '10',
        offset: '2',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'cursor and offset cannot be used together; choose one pagination mode',
      path: '/triples?cursor=10&offset=2',
      method: 'GET',
    });
  });

  it('rejects invalid DTOs in the global ValidationPipe before a request mapper runs', async () => {
    // The request mappers word a limit error differently and ignore unknown fields,
    // so these responses can only come from class-validator in the ValidationPipe.
    const tooLargeLimit = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { limit: '1001' },
    });
    expect(tooLargeLimit.statusCode).toBe(400);
    expect(tooLargeLimit.json()).toMatchObject({
      statusCode: 400,
      message: 'limit must not be greater than 1000',
    });

    const unknownQueryField = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { graph: 'default' },
    });
    expect(unknownQueryField.statusCode).toBe(400);
    expect(unknownQueryField.json()).toMatchObject({
      statusCode: 400,
      message: 'property graph should not exist',
    });

    const triple = {
      subject: { type: 'uri', value: 'https://example.org/Patient/whitelist' },
      predicate: { type: 'uri', value: 'https://example.org/openEHR/value' },
      object: { type: 'string', value: 'final' },
    };
    const unknownBodyFields = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        ...triple,
        object: { ...triple.object, lang: 'en' },
        graph: 'https://example.org/graph/default',
      },
    });
    expect(unknownBodyFields.statusCode).toBe(400);
    expect(unknownBodyFields.json()).toMatchObject({
      statusCode: 400,
      message: 'property graph should not exist; object.property lang should not exist',
    });

    const storedTriples = await databaseService.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "Triples"',
    );
    expect(storedTriples.rows[0]?.count).toBe('0');
  });

  it('rejects a non-numeric triple cursor as a bad request', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { cursor: 'not-a-database-id' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'cursor must be a positive database id, at most 9223372036854775807',
    });
  });

  it('rejects a non-numeric subject graph cursor as a bad request', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/subjects/search',
      payload: {
        patterns: [
          {
            predicate: { type: 'uri', value: 'https://example.org/hasStatus' },
            objects: [{ type: 'string', value: 'draft' }],
          },
        ],
        cursor: 'not-a-database-id',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'cursor must be a positive database id, at most 9223372036854775807',
    });
  });

  // Twenty distinct patterns reach the statement; the values of all of them are looked up together, so
  // the number of statements does not grow with the number of objects (#118).
  it('answers the maximum of patterns and of objects with as many statements as one pattern, and refuses more', async () => {
    const predicate = 'https://example.org/search/p';
    for (let index = 0; index < 20; index++) {
      const created = await app.inject({
        method: 'POST',
        url: '/triples',
        payload: {
          subject: { type: 'uri', value: 'https://example.org/search/s' },
          predicate: { type: 'uri', value: predicate },
          object: { type: 'uri', value: `https://example.org/search/o${index}` },
        },
      });
      expect(created.statusCode).toBe(201);
    }
    const object = (name: string) => ({ type: 'uri', value: `https://example.org/search/${name}` });
    const patterns = Array.from({ length: 20 }, (_, index) => ({
      predicate: { type: 'uri', value: predicate },
      // 20 stored objects and 9,980 unknown ones: the maximum of 10,000 objects together.
      objects: [
        object(`o${index}`),
        ...(index === 0
          ? Array.from({ length: 9_980 }, (_unused, extra) => object(`unknown${extra}`))
          : []),
      ],
    }));
    const search = (body: unknown[]) =>
      app.inject({ method: 'POST', url: '/triples/subjects/search', payload: { patterns: body } });
    const statements = vi.spyOn(databaseService, 'query');

    const maximum = await search(patterns);
    const atMaximum = statements.mock.calls.length;
    statements.mockClear();
    const single = await search([
      { predicate: { type: 'uri', value: predicate }, objects: [object('o0')] },
    ]);
    const atOne = statements.mock.calls.length;
    statements.mockRestore();

    expect(maximum.statusCode).toBe(200);
    expect(
      maximum.json().items.map((item: { subject: { rawValue: string } }) => item.subject.rawValue),
    ).toEqual(['https://example.org/search/s']);
    expect(single.statusCode).toBe(200);
    expect(atMaximum).toBe(atOne);

    const tooManyPatterns = await search([...patterns.slice(1), patterns[1]!, patterns[2]!]);
    expect(tooManyPatterns.statusCode).toBe(400);
    expect(tooManyPatterns.json().message).toBe('patterns must contain at most 20 patterns');
    const tooManyObjects = await search([
      { ...patterns[0]!, objects: [...patterns[0]!.objects, object('one-more')] },
      ...patterns.slice(1),
    ]);
    expect(tooManyObjects.statusCode).toBe(400);
    expect(tooManyObjects.json().message).toBe(
      'the patterns must contain at most 10000 objects together',
    );
  });

  it('finds a subject only when every pattern matches, also with equal patterns repeated', async () => {
    const subject = 'https://example.org/search/both';
    for (const [p, o] of [
      ['p1', 'a'],
      ['p2', 'b'],
    ]) {
      const created = await app.inject({
        method: 'POST',
        url: '/triples',
        payload: {
          subject: { type: 'uri', value: subject },
          predicate: { type: 'uri', value: `https://example.org/search/${p}` },
          object: { type: 'uri', value: `https://example.org/search/${o}` },
        },
      });
      expect(created.statusCode).toBe(201);
    }
    const one = (p: string, o: string) => ({
      predicate: { type: 'uri', value: `https://example.org/search/${p}` },
      objects: [{ type: 'uri', value: `https://example.org/search/${o}` }],
    });
    const search = async (patterns: unknown[]) =>
      (
        (
          await app.inject({
            method: 'POST',
            url: '/triples/subjects/search',
            payload: { patterns },
          })
        ).json().items as Array<{ subject: { rawValue: string } }>
      ).map((item) => item.subject.rawValue);

    expect(await search([one('p1', 'a'), one('p2', 'b')])).toEqual([subject]);
    expect(await search([one('p1', 'a'), one('p1', 'a'), one('p2', 'b')])).toEqual([subject]);
    expect(await search([one('p1', 'a'), one('p2', 'a')])).toEqual([]);
    expect(await search([one('p1', 'a'), one('p2', 'unknown')])).toEqual([]);
    // Patterns with the same predicate and different objects are two patterns, not one.
    expect(await search([one('p1', 'b'), one('p1', 'a')])).toEqual([]);
  });

  it('can return lighter collection results when includeMetadata=false is requested', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/lightweight-1',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'final',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    const response = await app.inject({
      method: 'GET',
      url: `/triples?subjectId=${createdTriple.subjectValueListId}&includeMetadata=false`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          tripleId: createdTriple.tripleId,
          subjectValueListId: createdTriple.subjectValueListId,
          predicateValueListId: createdTriple.predicateValueListId,
          objectValueListId: createdTriple.objectValueListId,
          subject: {
            valueListId: createdTriple.subjectValueListId,
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/Observation/lightweight-1',
          },
          predicate: {
            valueListId: createdTriple.predicateValueListId,
            dataTypeId: 14,
            dataType: 'dtIri',
            rawValue: 'https://example.org/hasStatus',
          },
          object: {
            valueListId: createdTriple.objectValueListId,
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'final',
          },
        },
      ],
      limit: 50,
      offset: 0,
    });
  });

  it('supports stable cursor-based pagination over ascending Triple.id values', async () => {
    const triplePayloads = [
      {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/cursor-page-1',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'draft',
        },
      },
      {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/cursor-page-1',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'review',
        },
      },
      {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/cursor-page-1',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'final',
        },
      },
    ];

    const createdTriples = [];

    for (const payload of triplePayloads) {
      const createResponse = await app.inject({
        method: 'POST',
        url: '/triples',
        payload,
      });

      expect(createResponse.statusCode).toBe(201);

      const createdTriple = createResponse.json();
      createdTriples.push(createdTriple);
    }

    const firstPageResponse = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/cursor-page-1',
        limit: '2',
      },
    });

    expect(firstPageResponse.statusCode).toBe(200);

    const firstPage = firstPageResponse.json();
    expect(firstPage).toMatchObject({
      limit: 2,
      offset: 0,
      nextCursor: createdTriples[1]?.tripleId,
    });
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.items.map((item: { tripleId: string }) => item.tripleId)).toEqual([
      createdTriples[0]?.tripleId,
      createdTriples[1]?.tripleId,
    ]);

    const secondPageResponse = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/cursor-page-1',
        limit: '2',
        cursor: firstPage.nextCursor,
      },
    });

    expect(secondPageResponse.statusCode).toBe(200);

    const secondPage = secondPageResponse.json();
    expect(secondPage).toEqual({
      items: [createdTriples[2]],
      limit: 2,
      offset: 0,
    });
  });

  // #140, the owner's decision 1: a literal without a datatype is an xsd:string, also one that looks
  // like a time. It was refused as a look-alike of xsd:time before.
  it('stores a literal without a datatype that looks like a time as an xsd:string', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/ambiguous>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          termType: 'literal',
          value: '13:45:00',
        },
      },
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().object).toEqual({
      valueListId: response.json().objectValueListId,
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: '13:45:00',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:string',
      rdfTerm: '"13:45:00"',
    });
  });

  it('reuses existing RDF-terms and the existing triple on repeated POST /triples without adding metadata triples', async () => {
    const firstResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/reuse-api',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: false,
        },
      },
    });
    const secondResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/reuse-api',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: false,
        },
      },
    });

    expect(firstResponse.statusCode).toBe(201);
    expect(secondResponse.statusCode).toBe(201);

    const firstTriple = firstResponse.json();
    const secondTriple = secondResponse.json();

    expect(secondTriple).toEqual(firstTriple);

    // The only triple of the store, whatever kind an annotation triple would have.
    const tripleCount = await databaseService.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "Triples"',
    );
    expect(tripleCount.rows[0]?.count).toBe('1');
  });

  it('stores an all-or-nothing batch with more values than one SQL statement takes parameters', async () => {
    // 33,000 triples, each with its own subject and object: 66,001 new IRIs and 99,000 triple
    // columns, each above PostgreSQL's limit of 65,535 parameters per statement.
    const count = 33_000;
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        includeItems: false,
        items: Array.from({ length: count }, (_, index) => ({
          subject: { type: 'uri', value: `https://example.org/large-batch/s${index}` },
          predicate: { type: 'uri', value: 'https://example.org/large-batch/refersTo' },
          object: { type: 'uri', value: `https://example.org/large-batch/o${index}` },
        })),
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ total: count, succeeded: count, failed: 0 });

    const last = await app.inject({
      method: 'GET',
      url: `/triples?subjectType=uri&subjectValue=${encodeURIComponent(`https://example.org/large-batch/s${count - 1}`)}`,
    });
    expect(last.statusCode).toBe(200);
    expect(last.json().items).toEqual([
      expect.objectContaining({
        object: expect.objectContaining({
          rawValue: `https://example.org/large-batch/o${count - 1}`,
        }),
      }),
    ]);
  }, 300_000);
});
