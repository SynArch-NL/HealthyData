import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

const base = 'https://language.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (subject: string, predicate: string, object: object) => ({
  subject: iri(subject),
  predicate: iri(predicate),
  object,
});

// Both validation modes read the stored literals through their own path.
describe.each([
  ['full', 'false'],
  ['incremental', 'true'],
])('Language-tagged literals (%s validation)', (_mode, incremental) => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    process.env.SHACL_INCREMENTAL_VALIDATION = incremental;
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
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
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
  });

  const batch = (items: unknown[]) =>
    app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });
  const search = (objects: object[], includeMetadata = false) =>
    app.inject({
      method: 'POST',
      url: '/triples/subjects/search',
      payload: { patterns: [{ predicate: iri(LABEL), objects }], includeMetadata },
    });
  const mutate = (body: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload: body });
  const count = async (sql: string, params: unknown[] = []) =>
    (await db.query<{ count: string }>(sql, params)).rows[0]?.count;

  it('stores the same text in two languages and without one as three triples, and reads each back', async () => {
    const created = await batch([
      triple(base + 'alert', LABEL, { term: '"Alert"@nl' }),
      triple(base + 'alert', LABEL, { termType: 'literal', value: 'Alert', language: 'EN' }),
      triple(base + 'alert', LABEL, { term: '"Alert"' }),
    ]);
    expect(created.statusCode).toBe(201);
    const [nl, en, plain] = created
      .json()
      .items.map(
        (item: { triple: { tripleId: string; objectValueListId: string } }) => item.triple,
      );
    expect(new Set([nl.tripleId, en.tripleId, plain.tripleId]).size).toBe(3);
    expect(
      new Set([nl.objectValueListId, en.objectValueListId, plain.objectValueListId]).size,
    ).toBe(3);

    expect(
      (await app.inject({ method: 'GET', url: `/triples/${nl.tripleId}` })).json().object,
    ).toEqual({
      valueListId: nl.objectValueListId,
      dataTypeId: 16,
      dataType: 'dtLangString',
      rawValue: 'Alert',
      language: 'nl',
      rdfTermType: 'literal',
      rdfDatatype: 'rdf:langString',
      rdfTerm: '"Alert"@nl',
    });
    expect(
      (await app.inject({ method: 'GET', url: `/triples/${en.tripleId}` })).json().object,
    ).toMatchObject({ rawValue: 'Alert', language: 'en', rdfTerm: '"Alert"@en' });
    const plainObject = (
      await app.inject({ method: 'GET', url: `/triples/${plain.tripleId}` })
    ).json().object;
    expect(plainObject).toMatchObject({
      dataType: 'dtString',
      rawValue: 'Alert',
      rdfDatatype: 'xsd:string',
      rdfTerm: '"Alert"',
    });
    expect(plainObject).not.toHaveProperty('language');
    // The text is stored once per language, the tags once; no annotation triples.
    expect(await count('SELECT count(*)::text AS "count" FROM "dtLangString"')).toBe('2');
    expect(
      (
        await db.query<{ value: string }>('SELECT "value" FROM "languageTags" ORDER BY "value"')
      ).rows.map((row) => row.value),
    ).toEqual(['en', 'nl']);
    expect(await count('SELECT count(*)::text AS "count" FROM "Triples"')).toBe('3');

    // A tag in other case is the same term, so the same triple.
    const again = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: triple(base + 'alert', LABEL, { term: '"Alert"@NL' }),
    });
    expect(again.statusCode).toBe(201);
    expect(again.json().tripleId).toBe(nl.tripleId);

    // The language is part of the stored value, so a read without metadata has it too.
    const light = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { tripleId: nl.tripleId, includeMetadata: 'false' },
    });
    expect(light.json().items[0].object).toEqual({
      valueListId: nl.objectValueListId,
      dataTypeId: 16,
      dataType: 'dtLangString',
      rawValue: 'Alert',
      language: 'nl',
    });
    // The legacy value filter matches the plain string only: the tagged literals are in another table.
    const filtered = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { objectType: 'string', objectValue: 'Alert' },
    });
    expect(filtered.json().items.map((item: { tripleId: string }) => item.tripleId)).toEqual([
      plain.tripleId,
    ]);
  });

  it('matches a pattern on value and language', async () => {
    expect(
      (
        await batch([
          triple(base + 'dutch', LABEL, { term: '"Alert"@nl' }),
          triple(base + 'english', LABEL, { term: '"Alert"@en' }),
          triple(base + 'untagged', LABEL, { term: '"Alert"' }),
        ])
      ).statusCode,
    ).toBe(201);
    const subjects = async (objects: object[]) =>
      (await search(objects))
        .json()
        .items.map((item: { subject: { rawValue: string } }) => item.subject.rawValue)
        .sort();

    expect(await subjects([{ term: '"Alert"@nl' }])).toEqual([base + 'dutch']);
    expect(await subjects([{ termType: 'literal', value: 'Alert', language: 'EN' }])).toEqual([
      base + 'english',
    ]);
    expect(await subjects([{ term: '"Alert"' }])).toEqual([base + 'untagged']);
    expect(await subjects([{ term: '"Alert"@fr' }])).toEqual([]);
    expect(await subjects([{ term: '"Alert"@nl' }, { term: '"Alert"@en' }])).toEqual([
      base + 'dutch',
      base + 'english',
    ]);

    const graph = (await search([{ term: '"Alert"@nl' }], true)).json().items[0].triples[0].object;
    expect(graph).toMatchObject({
      rawValue: 'Alert',
      rdfDatatype: 'rdf:langString',
      language: 'nl',
      rdfTerm: '"Alert"@nl',
    });
  });

  it('replaces a literal in one language through a transaction', async () => {
    const created = (
      await batch([
        triple(base + 'concept', LABEL, { term: '"Bloeddruk"@nl' }),
        triple(base + 'concept', LABEL, { term: '"Blood pressure"@en' }),
      ])
    )
      .json()
      .items.map((item: { triple: { tripleId: string } }) => item.triple.tripleId);
    const request = {
      deleteTripleIds: [created[0]],
      insert: [triple(base + 'concept', LABEL, { term: '"Bloeddruk"@nl-BE' })],
    };

    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.statusCode).toBe(200);
    const commit = await mutate({
      ...request,
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
    });
    expect(commit.statusCode).toBe(200);

    expect((await app.inject({ method: 'GET', url: `/triples/${created[0]}` })).statusCode).toBe(
      404,
    );
    const labels = (
      await app.inject({
        method: 'GET',
        url: '/triples',
        query: { subjectType: 'uri', subjectValue: base + 'concept' },
      })
    ).json().items;
    expect(
      labels.map((item: { object: { rdfTerm: string } }) => item.object.rdfTerm).sort(),
    ).toEqual(['"Bloeddruk"@nl-be', '"Blood pressure"@en']);

    // The state now differs from the preview, if only in the language of one literal.
    expect(
      (await mutate({ ...request, deleteTripleIds: [], dryRun: true })).json().expectedStateHash,
    ).not.toBe(preview.json().expectedStateHash);
  });

  it('validates sh:languageIn, sh:uniqueLang and sh:datatype rdf:langString', async () => {
    expect(
      (
        await batch([
          triple(base + 'Shape', RDF + 'type', iri(SH + 'NodeShape')),
          triple(base + 'Shape', SH + 'targetClass', iri(base + 'Concept')),
          triple(base + 'Shape', SH + 'property', iri(base + 'LabelShape')),
          triple(base + 'LabelShape', SH + 'path', iri(LABEL)),
          triple(base + 'LabelShape', SH + 'datatype', iri(RDF + 'langString')),
          triple(base + 'LabelShape', SH + 'uniqueLang', { term: 'true' }),
          triple(base + 'LabelShape', SH + 'languageIn', iri(base + 'languages/0')),
          triple(base + 'languages/0', RDF + 'first', { term: '"nl"' }),
          triple(base + 'languages/0', RDF + 'rest', iri(base + 'languages/1')),
          triple(base + 'languages/1', RDF + 'first', { term: '"en"' }),
          triple(base + 'languages/1', RDF + 'rest', iri(RDF + 'nil')),
          triple(base + 'c', RDF + 'type', iri(base + 'Concept')),
        ])
      ).statusCode,
    ).toBe(201);

    expect(
      (
        await batch([
          triple(base + 'c', LABEL, { term: '"Hartslag"@nl' }),
          triple(base + 'c', LABEL, { term: '"Heart rate"@en-GB' }),
        ])
      ).statusCode,
    ).toBe(201);
    const refused = async (object: object) => {
      const response = await app.inject({
        method: 'POST',
        url: '/triples',
        payload: triple(base + 'c', LABEL, object),
      });
      expect(response.statusCode).toBe(400);
      return response
        .json()
        .errors.map((error: { constraintComponent: string }) => error.constraintComponent)
        .sort();
    };
    expect(await refused({ term: '"Fréquence cardiaque"@fr' })).toEqual([
      SH + 'LanguageInConstraintComponent',
    ]);
    expect(await refused({ term: '"Polsslag"@nl' })).toEqual([
      SH + 'UniqueLangConstraintComponent',
    ]);
    // A literal without a language has no tag in the list either.
    expect(await refused({ term: '"Pulse"' })).toEqual([
      SH + 'DatatypeConstraintComponent',
      SH + 'LanguageInConstraintComponent',
    ]);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });

  it('keeps the language of sh:in members in the resolved shape summaries', async () => {
    expect(
      (
        await batch([
          triple(base + 'Shape', RDF + 'type', iri(SH + 'NodeShape')),
          triple(base + 'Shape', SH + 'targetClass', iri(base + 'Concept')),
          triple(base + 'Shape', SH + 'property', iri(base + 'LabelShape')),
          triple(base + 'LabelShape', SH + 'path', iri(LABEL)),
          triple(base + 'LabelShape', SH + 'in', iri(base + 'labels/0')),
          triple(base + 'labels/0', RDF + 'first', { term: '"ja"@nl' }),
          triple(base + 'labels/0', RDF + 'rest', iri(base + 'labels/1')),
          triple(base + 'labels/1', RDF + 'first', { term: '"yes"@en' }),
          triple(base + 'labels/1', RDF + 'rest', iri(RDF + 'nil')),
        ])
      ).statusCode,
    ).toBe(201);
    const subject = (
      await app.inject({
        method: 'POST',
        url: '/triples',
        payload: triple(base + 'c', RDF + 'type', iri(base + 'Concept')),
      })
    ).json();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples',
          payload: triple(base + 'c', LABEL, { term: '"ja"@nl' }),
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples',
          payload: triple(base + 'c', LABEL, { term: '"ja"@en' }),
        })
      ).statusCode,
    ).toBe(400);

    const shapes = await app.inject({
      method: 'GET',
      url: `/validation/subjects/${subject.subjectValueListId}/shapes`,
    });
    expect(shapes.statusCode).toBe(200);
    expect(shapes.json().shapes[0].properties[0].in).toEqual([
      { rdfTermType: 'literal', rawValue: 'ja', rdfDatatype: 'rdf:langString', language: 'nl' },
      { rdfTermType: 'literal', rawValue: 'yes', rdfDatatype: 'rdf:langString', language: 'en' },
    ]);
  });

  it('refuses malformed language-tagged input with 400 and stores nothing', async () => {
    const refused = async (object: object, message: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/triples',
        payload: triple(base + 'x', LABEL, object),
      });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().message).toContain(message);
    };
    await refused({ term: '"Hallo"@nl_NL' }, 'not a well-formed BCP 47 language tag');
    await refused(
      { termType: 'literal', value: 'Hallo', datatype: 'xsd:string', language: 'nl' },
      'cannot combine a language with datatype xsd:string',
    );
    await refused(
      { termType: 'literal', value: 'Hallo', datatype: 'rdf:langString' },
      'without a language',
    );
    // null is not "absent": it is refused before any string method could run on it.
    await refused(
      { termType: 'literal', value: 'Hallo', language: null },
      'language must be a string',
    );
    await refused(
      { termType: 'literal', value: 'Hallo', datatype: null },
      'datatype must be a string',
    );
    const subjectLiteral = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: { subject: { term: '"Hallo"@nl' }, predicate: iri(LABEL), object: { term: '"x"' } },
    });
    expect(subjectLiteral.statusCode).toBe(400);
    expect(await count('SELECT count(*)::text AS "count" FROM "Triples"')).toBe('0');
    expect(await count('SELECT count(*)::text AS "count" FROM "languageTags"')).toBe('0');
  });
});
