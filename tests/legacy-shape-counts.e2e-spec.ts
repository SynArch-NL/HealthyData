import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const EX = 'https://shape-counts.e2e/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

// The counts of a JSON shape took what Number() takes: "0x10" as sh:minCount 16, true as 1 (#200).
describe('minCount and maxCount of the legacy shape route', () => {
  let app: NestFastifyApplication;
  let subjectId: string;

  // The subject has two values for ex:status.
  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const db = module.get(DatabaseService);
    await ensureOneDbTestSchema(db);
    await resetOneDbTestData(db);
    const triple = (predicate: string, object: string) => ({
      subject: { term: `<${EX}s>` },
      predicate: { term: `<${predicate}>` },
      object: { term: object },
    });
    const items = [
      triple(RDF_TYPE, `<${EX}T>`),
      triple(`${EX}status`, '"a"'),
      triple(`${EX}status`, '"b"'),
    ];
    const written = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });
    expect(written.statusCode, written.body).toBe(201);
    subjectId = (await app.inject({ method: 'GET', url: '/triples?limit=1' })).json().items[0]
      .subject.valueListId;
  });
  afterAll(async () => {
    await app?.close();
  });

  const validate = (counts: object) =>
    app.inject({
      method: 'POST',
      url: `/validation/subjects/${subjectId}`,
      payload: {
        shape: {
          id: `${EX}S`,
          targetClass: `${EX}T`,
          properties: [{ path: `${EX}status`, ...counts }],
        },
      },
    });

  it.each([
    ['hexadecimal (the steps of the issue)', '0x10'],
    ['true (the steps of the issue)', true],
    ['false', false],
    ['an empty string', ''],
    ['in exponent notation', '1e3'],
    ['with spaces around it', ' 1 '],
    ['with a plus sign', '+1'],
    ['a fraction', 1.5],
    ['an array', [1]],
    ['null', null],
    ['negative', -1],
  ])('answers 400 naming the field for a count that is %s', async (_case, count) => {
    for (const name of ['minCount', 'maxCount']) {
      const response = await validate({ [name]: count });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().message).toContain(name);
    }
  });

  it('judges the subject against an integer, decimal digits or no count as before', async () => {
    for (const [counts, code] of [
      [{}, undefined],
      [{ minCount: 2, maxCount: 2 }, undefined],
      [{ minCount: '02', maxCount: '2' }, undefined],
      [{ minCount: 0 }, undefined],
      [{ minCount: 3 }, 'MinCountViolation'],
      [{ maxCount: 1 }, 'MaxCountViolation'],
      [{ maxCount: '1' }, 'MaxCountViolation'],
      [{ maxCount: 0 }, 'MaxCountViolation'],
    ] as const) {
      const response = await validate(counts);
      expect(response.statusCode, response.body).toBe(200);
      expect(
        response.json().errors.map((error: { code: string }) => error.code),
        JSON.stringify(counts),
      ).toEqual(code ? [code] : []);
    }
  });
});
