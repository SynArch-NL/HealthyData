import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../src/infrastructure/db/database.service';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';

// An id in the path of a route that is no bigint reached PostgreSQL and answered 500 (#67). The
// routes, each with the parameter that `ID` stands for, and a body where one is needed.
const ROUTES = [
  ['GET', '/triples/ID', 'tripleId'],
  ['GET', '/triples/subjects/ID', 'subjectValueListId'],
  ['GET', '/triples/subjects/ID/predicates/1', 'subjectValueListId'],
  ['GET', '/triples/subjects/1/predicates/ID', 'predicateValueListId'],
  ['POST', '/validation/subjects/ID', 'subjectValueListId'],
  ['POST', '/validation/subjects/ID/resolved', 'subjectValueListId'],
  ['GET', '/validation/subjects/ID/shapes', 'subjectValueListId'],
] as const;
const SHAPE = {
  shape: {
    id: 'https://example.org/Shape',
    targetClass: 'https://example.org/A',
    properties: [{ path: 'https://example.org/p', minCount: 1 }],
  },
};
const MAX = '9223372036854775807';

describe('the ids in the path of a route', () => {
  let app!: NestFastifyApplication;
  let db!: DatabaseService;

  beforeAll(async () => {
    ({ app, db } = await startTestApp());
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  const send = (method: 'GET' | 'POST', url: string, id: string) =>
    app.inject({
      method,
      url: url.replace('ID', id),
      ...(method === 'POST' ? { payload: SHAPE } : {}),
    });

  it.each(ROUTES)(
    '%s %s answers 400 for a value that is no database id, without asking PostgreSQL',
    async (method, url, name) => {
      const query = vi.spyOn(db, 'query');
      const transaction = vi.spyOn(db, 'transaction');
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      // Not numeric, above the largest bigint by one and by far, and forms of a number that is no id.
      const ids = [
        'abc',
        '9223372036854775808',
        '99999999999999999999',
        '0',
        '-1',
        '1.5',
        '007',
        '1e3',
        '%201',
        '%F0%9F%98%80',
      ];
      for (const id of ids) {
        const response = await send(method, url, id);
        expect([id, response.statusCode, response.json().message]).toEqual([
          id,
          400,
          `${name} must be a positive database id, at most ${MAX}`,
        ]);
      }
      expect(query).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    },
  );

  it('answers a valid id as before, up to the largest', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: { type: 'uri', value: 'https://example.org/s' },
        predicate: { type: 'uri', value: 'https://example.org/p' },
        object: { type: 'string', value: 'o' },
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { tripleId: id, subject, predicate } = created.json();
    const read = await send('GET', '/triples/ID', id);
    expect([read.statusCode, read.json().tripleId]).toEqual([200, id]);
    const pair = `/triples/subjects/${subject.valueListId}/predicates/${predicate.valueListId}`;
    for (const url of [`/triples/subjects/${subject.valueListId}`, pair]) {
      const page = await app.inject({ method: 'GET', url });
      expect([url, page.statusCode, page.json().items.length]).toEqual([url, 200, 1]);
    }

    const statuses = await Promise.all(
      ROUTES.map(async ([method, url]) => (await send(method, url, MAX)).statusCode),
    );
    // A read of the triples of an unknown subject is an empty page.
    expect(statuses).toEqual([404, 200, 200, 200, 404, 404, 404]);
  });
});
