import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { MAX_BODY_DEPTH, nestsDeeperThan } from '../src/common/json-depth';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

const EX = 'https://json-depth.test/';
const MESSAGE = `Request body is nested too deeply: at most ${MAX_BODY_DEPTH} levels of objects and arrays are allowed`;

/** A JSON text with `depth` levels: `{"items":` around `depth - 1` nested arrays. */
const nestedItems = (depth: number) => `{"items":${'['.repeat(depth - 1)}${']'.repeat(depth - 1)}}`;

describe('nestsDeeperThan', () => {
  it.each([
    ['a scalar', 'x', 0, false],
    ['null', null, 0, false],
    ['an empty object at the limit', {}, 1, false],
    ['an object one level past the limit', { a: {} }, 1, true],
    ['arrays at the limit', [[[]]], 3, false],
    ['arrays one level past the limit', [[[[]]]], 3, true],
    ['a deep branch next to shallow ones', { a: 1, b: [1, 2], c: { d: { e: [] } } }, 3, true],
  ] as const)('judges %s', (_case, value, limit, deeper) => {
    expect(nestsDeeperThan(value, limit)).toBe(deeper);
  });

  it('walks a million levels without running out of stack', () => {
    expect(nestsDeeperThan(JSON.parse(nestedItems(1_000_000)), MAX_BODY_DEPTH)).toBe(true);
  });
});

describe('A request body nested too deeply', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await app?.close();
  });

  const post = (url: string, payload: string) => app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload });

  // The steps of the issue: ten thousand levels answered 500 from the ValidationPipe's recursion.
  it.each([
    ['POST /triples/batch, ten thousand levels', '/triples/batch', nestedItems(10_000)],
    ['POST /triples/batch, one level past the limit', '/triples/batch', nestedItems(MAX_BODY_DEPTH + 1)],
    ['POST /triples', '/triples', `{"subject":${'['.repeat(MAX_BODY_DEPTH)}${']'.repeat(MAX_BODY_DEPTH)}}`],
    ['POST /triples/transaction', '/triples/transaction', `{"insert":${'['.repeat(MAX_BODY_DEPTH)}${']'.repeat(MAX_BODY_DEPTH)},"dryRun":true}`],
  ])('answers 400 on %s, logged as the caller\'s error', async (_case, url, payload) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const response = await post(url, payload);
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({ statusCode: 400, message: MESSAGE, method: 'POST', path: url });
    expect(warn.mock.calls.map(([line]) => String(line))).toContain(`Refused request 400 on POST ${url}: HD_BODY_TOO_DEEP`);
    expect(error).not.toHaveBeenCalled();
  });

  it('leaves a body within the limit to the validation of its route', async () => {
    // At the limit: refused by the DTO's validation, not by the depth check.
    const atLimit = await post('/triples/batch', nestedItems(MAX_BODY_DEPTH));
    expect(atLimit.statusCode).toBe(400);
    expect(atLimit.json().message).not.toBe(MESSAGE);
    const triple = { subject: { term: `<${EX}s>` }, predicate: { term: `<${EX}p>` }, object: { term: '"o"' } };
    const written = await post('/triples/batch', JSON.stringify({ mode: 'all-or-nothing', items: [triple] }));
    expect(written.statusCode, written.body).toBe(201);
  });
});
