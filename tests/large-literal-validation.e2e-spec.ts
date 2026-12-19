import { Test } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { createHttpAdapter } from '../src/http-adapter';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const base = 'https://large-literal.e2e/';
const SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  XSD = 'http://www.w3.org/2001/XMLSchema#';
const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string) => ({
  subject: iri(s),
  predicate: iri(p),
  object: iri(o),
});
const content = (subject: string, value: string, datatype: string) => ({
  subject: iri(subject),
  predicate: iri(base + 'content'),
  object: { termType: 'literal', value, datatype },
});

// Every image's content is an xsd:hexBinary, every text's content an xsd:string.
const shapeOf = (cls: string, datatype: string) => [
  t(base + cls + 'Shape', RDF + 'type', SH + 'NodeShape'),
  t(base + cls + 'Shape', SH + 'targetClass', base + cls),
  t(base + cls + 'Shape', SH + 'property', base + cls + 'Shape/content'),
  t(base + cls + 'Shape/content', SH + 'path', base + 'content'),
  t(base + cls + 'Shape/content', SH + 'datatype', XSD + datatype),
];
const shape = [...shapeOf('Image', 'hexBinary'), ...shapeOf('Text', 'string')];
// A string of 8,388,608 code points with one character above U+00FF: from 8,388,575 code points, the
// xsd:string check of rdf-validation 0.1.2 fails with "Maximum call stack size exceeded".
const text = 'a'.repeat(8 * 1024 * 1024 - 1) + '€';
// 16 MiB of hex digits, an image of 8 MiB: far above the size from which the datatype check of
// rdf-validation 0.1.1 and 0.1.2 fails with "Maximum call stack size exceeded" (about 8.4 million
// hex digits), and below the body limit of these tests.
const hex = '0aF1'.repeat(4 * 1024 * 1024);
const bodyLimit = 24 * 1024 * 1024;
const timeout = 60_000;

describe.each(['full', 'incremental'] as const)(
  'Large literal values through HTTP (%s validation)',
  (mode) => {
    let app: NestFastifyApplication, db: DatabaseService;

    beforeAll(async () => {
      configureOneDbTestEnv();
      await ensureOneDbTestDatabase();
      process.env.SHACL_INCREMENTAL_VALIDATION = String(mode === 'incremental');
      const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
      app = module.createNestApplication<NestFastifyApplication>(
        createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: bodyLimit }),
      );
      configureHttpApp(app, { enableSwagger: false });
      authenticateAsTestClient(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      db = module.get(DatabaseService);
      await ensureOneDbTestSchema(db);
    }, timeout);
    beforeEach(async () => {
      await resetOneDbTestData(db);
      expect((await batch(shape)).statusCode).toBe(201);
    });
    afterAll(async () => {
      if (db) await resetOneDbTestData(db);
      await app?.close();
      delete process.env.SHACL_INCREMENTAL_VALIDATION;
    });

    const batch = async (items: unknown[]) =>
      app.inject({
        method: 'POST',
        url: '/triples/batch',
        payload: { mode: 'all-or-nothing', includeItems: false, items },
      });
    const mutate = async (body: object) =>
      app.inject({ method: 'POST', url: '/triples/transaction', payload: body });
    const storedContent = async (subject: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/triples?subjectType=uri&subjectValue=${encodeURIComponent(subject)}&limit=10`,
      });
      return response
        .json()
        .items.find(
          (item: { predicate: { rawValue: string } }) =>
            item.predicate.rawValue === base + 'content',
        )?.object.rawValue as string | undefined;
    };

    it(
      'stores and validates an image of 16 MiB of hex digits in a batch',
      async () => {
        const response = await batch([
          t(base + 'image/1', RDF + 'type', base + 'Image'),
          content(base + 'image/1', hex, 'xsd:hexBinary'),
        ]);
        expect(response.statusCode, response.body.slice(0, 500)).toBe(201);
        expect(await storedContent(base + 'image/1')).toBe(hex.toUpperCase());
      },
      timeout,
    );

    it(
      'validates the dry run and the commit of a transaction that inserts such an image',
      async () => {
        expect((await batch([t(base + 'image/2', RDF + 'type', base + 'Image')])).statusCode).toBe(
          201,
        );
        const request = {
          deleteTripleIds: [],
          insert: [content(base + 'image/2', hex, 'xsd:hexBinary')],
        };
        const preview = await mutate({ ...request, dryRun: true });
        expect(preview.statusCode, preview.body.slice(0, 500)).toBe(200);
        expect(preview.json().validation).toMatchObject({ valid: true, errors: [] });
        const commit = await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        });
        expect(commit.statusCode, commit.body.slice(0, 500)).toBe(200);
        expect(await storedContent(base + 'image/2')).toBe(hex.toUpperCase());
      },
      timeout,
    );

    it(
      'stores and validates a text of 8,388,608 code points',
      async () => {
        const response = await batch([
          t(base + 'text/1', RDF + 'type', base + 'Text'),
          content(base + 'text/1', text, 'xsd:string'),
        ]);
        expect(response.statusCode, response.body.slice(0, 500)).toBe(201);
        expect(await storedContent(base + 'text/1')).toBe(text);
      },
      timeout,
    );

    it(
      'refuses a large string where an xsd:hexBinary is required',
      async () => {
        // shacl-engine compares the datatypes before it checks the lexical form, so this guards the error, not rdf-validation.
        const response = await batch([
          t(base + 'image/3', RDF + 'type', base + 'Image'),
          content(base + 'image/3', text, 'xsd:string'),
        ]);
        expect(response.statusCode, response.body.slice(0, 500)).toBe(400);
        expect(response.json().errors).toEqual([
          expect.objectContaining({
            code: 'DatatypeMismatch',
            expectedDatatype: 'xsd:hexBinary',
            actualDatatype: 'xsd:string',
          }),
        ]);
      },
      timeout,
    );
  },
);
