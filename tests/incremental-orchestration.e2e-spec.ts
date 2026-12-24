import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApps } from './test-app.helper';
import { iri } from './triple-terms.helper';

/*
 * The decisions of `CoreValidationService.validateChange` with incremental validation on, against the
 * database: when it falls back to a full validation, and which shapes it validates with. Two instances
 * share the database, as two HD processes do; each keeps the shapes it last read.
 */

const base = 'https://incremental-orchestration.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

type Term = { term: string };
const literal = (value: string, datatype = XSD + 'string'): Term => ({
  term: `${JSON.stringify(value)}^^<${datatype}>`,
});
const triple = (s: string, p: string, o: Term) => ({
  subject: iri(base + s),
  predicate: iri(p.startsWith('http') ? p : base + p),
  object: o,
});
const node = (name: string) => iri(base + name);

describe('Incremental validation decides against the stored shapes', () => {
  const apps: NestFastifyApplication[] = [];
  let db: DatabaseService;

  beforeAll(async () => {
    process.env.SHACL_INCREMENTAL_VALIDATION = 'true';
    const started = await startTestApps(2);
    apps.push(...started.map(({ app }) => app));
    db = started[0]!.db;
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
    // The instances live for the whole file. An audit of the empty store makes each keep its
    // shapes, none, so that no shapes kept in an earlier test match a fingerprint in this one.
    for (const app of apps) {
      const audit = await app.inject({ method: 'POST', url: '/validation/dataset' });
      expect(audit.statusCode, audit.body).toBe(200);
    }
  });
  afterAll(async () => {
    for (const app of apps) await app.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
  });

  const write = (app: NestFastifyApplication, items: object[]) =>
    app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });
  const dryRun = (app: NestFastifyApplication, insert: object[]) =>
    app.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: { deleteTripleIds: [], insert, dryRun: true },
    });
  /** A shape for the ex:name of the instances of ex:A, with the given parameters of its property shape. */
  const nameShape = (constraint: Array<[string, Term]>) => [
    triple('S', RDF + 'type', iri(SH + 'NodeShape')),
    triple('S', SH + 'targetClass', node('A')),
    triple('S', SH + 'property', node('P')),
    triple('P', SH + 'path', node('name')),
    ...constraint.map(([parameter, value]) => triple('P', SH + parameter, value)),
  ];

  // Shapes whose reads have no bound give no read patterns: a validation of only the affected nodes
  // would find none and accept the write.
  it('validates a write in full when the shapes read without bound', async () => {
    const [app] = apps;
    expect(
      (
        await write(app!, [
          triple('S', RDF + 'type', iri(SH + 'NodeShape')),
          triple('S', SH + 'targetClass', node('A')),
          triple('S', SH + 'property', node('P')),
          triple('P', SH + 'path', node('path')),
          triple('path', SH + 'oneOrMorePath', node('p')),
          triple('P', SH + 'class', node('B')),
        ])
      ).statusCode,
    ).toBe(201);
    expect((await write(app!, [triple('a', RDF + 'type', node('A'))])).statusCode).toBe(201);
    const refused = await write(app!, [triple('a', 'p', node('x'))]);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual([
      expect.objectContaining({ code: 'ClassMismatch', focusNode: base + 'a' }),
    ]);
  });

  // An instance keeps the shapes it last read, with a fingerprint of the stored shapes. Another
  // instance that changes the shapes changes the fingerprint, so the first one reads them again.
  it('validates with the shapes that another instance changed', async () => {
    const [first, second] = apps;
    expect((await write(first!, nameShape([['datatype', iri(XSD + 'string')]]))).statusCode).toBe(
      201,
    );
    expect(
      (
        await write(first!, [
          triple('a', RDF + 'type', node('A')),
          triple('a', 'name', literal('Ann')),
        ])
      ).statusCode,
    ).toBe(201);
    expect(
      (await write(second!, [triple('P', SH + 'minCount', literal('1', XSD + 'integer'))]))
        .statusCode,
    ).toBe(201);
    const refused = await write(first!, [triple('b', RDF + 'type', node('A'))]);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual([
      expect.objectContaining({ code: 'MinCountViolation', focusNode: base + 'b' }),
    ]);
    const planned = await dryRun(first!, [triple('c', RDF + 'type', node('A'))]);
    expect(planned.json().validation).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: 'MinCountViolation' })],
    });
  });

  // A changed fingerprint also shows a structure triple that another instance writes: a subclass makes
  // the subclass's instances targets, and a class that becomes a node shape is an implicit class target.
  it.each([
    ['a subclass', 'B', [triple('D', RDFS + 'subClassOf', node('B'))], 'D'],
    ['a class typed as a node shape', 'A', [triple('A', RDF + 'type', iri(SH + 'NodeShape'))], 'A'],
  ] as const)(
    'validates with the shapes after another instance adds %s',
    async (_case, shaped, change, typed) => {
      const [first, second] = apps;
      // A shape whose property shape the class names; for the node shape, through the class itself.
      const shape =
        shaped === 'A'
          ? [
              triple('A', RDF + 'type', iri(RDFS + 'Class')),
              triple('A', SH + 'property', node('P')),
              triple('P', SH + 'path', node('name')),
              triple('P', SH + 'minCount', literal('1', XSD + 'integer')),
            ]
          : [
              triple('S', RDF + 'type', iri(SH + 'NodeShape')),
              triple('S', SH + 'targetClass', node('B')),
              triple('S', SH + 'property', node('P')),
              triple('P', SH + 'path', node('name')),
              triple('P', SH + 'minCount', literal('1', XSD + 'integer')),
            ];
      expect((await write(first!, shape)).statusCode).toBe(201);
      // The first instance learns the shapes from a write it validates in full.
      expect((await write(first!, [triple('a', 'name', literal('Ann'))])).statusCode).toBe(201);
      expect((await write(second!, [...change])).statusCode).toBe(201);
      const refused = await write(first!, [triple('x', RDF + 'type', node(typed))]);
      expect(refused.statusCode, refused.body).toBe(400);
      expect(refused.json().errors).toEqual([
        expect.objectContaining({ code: 'MinCountViolation', focusNode: base + 'x' }),
      ]);
    },
  );

  // A dry run that changes the shapes validates them in full; the instance keeps the stored shapes, not
  // the planned ones, so a later write is judged by the stored minimum.
  it('keeps the stored shapes after a dry run that removes a constraint', async () => {
    const [app] = apps;
    const created = await write(app!, nameShape([['minCount', literal('1', XSD + 'integer')]]));
    expect(created.statusCode).toBe(201);
    const minCount = created
      .json()
      .items.map((item: { triple: { tripleId: string } }) => item.triple.tripleId)[4];
    expect(
      (
        await write(app!, [
          triple('a', RDF + 'type', node('A')),
          triple('a', 'name', literal('Ann')),
        ])
      ).statusCode,
    ).toBe(201);
    const planned = await app!.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: { deleteTripleIds: [minCount], insert: [], dryRun: true },
    });
    expect(planned.json().validation.valid).toBe(true);
    const refused = await write(app!, [triple('b', RDF + 'type', node('A'))]);
    expect(refused.statusCode, refused.body).toBe(400);
  });

  // A shape write that fails validation is rolled back; the shapes it tried are not the stored ones.
  it('validates a data write after a failed shape write with the stored shapes', async () => {
    const [app] = apps;
    expect((await write(app!, nameShape([['datatype', iri(XSD + 'string')]]))).statusCode).toBe(
      201,
    );
    expect((await write(app!, [triple('a', RDF + 'type', node('A'))])).statusCode).toBe(201);
    const failed = await write(app!, [triple('P', SH + 'minCount', literal('1', XSD + 'integer'))]);
    expect(failed.statusCode, failed.body).toBe(400);
    expect((await write(app!, [triple('b', RDF + 'type', node('A'))])).statusCode).toBe(201);
    expect(
      (await write(app!, [triple('b', 'name', literal('1', XSD + 'integer'))])).statusCode,
    ).toBe(400);
  });

  /** Deletes triples through a transaction: its dry run, then the commit with the dry run's hash. */
  const remove = async (app: NestFastifyApplication, deleteTripleIds: string[]) => {
    const planned = await app.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: { deleteTripleIds, insert: [], dryRun: true },
    });
    return app.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: {
        deleteTripleIds,
        insert: [],
        dryRun: false,
        expectedStateHash: planned.json().expectedStateHash,
      },
    });
  };

  // The target node keeps no triple, so the validation reads none (#74).
  it('refuses to delete the last triple of a target node whose shape asks for one', async () => {
    const [app] = apps;
    const shape = [
      triple('S', RDF + 'type', iri(SH + 'NodeShape')),
      triple('S', SH + 'targetNode', node('t')),
      triple('S', SH + 'property', node('P')),
      triple('P', SH + 'path', node('p')),
      triple('P', SH + 'minCount', literal('1', XSD + 'integer')),
    ];
    const created = await write(app!, [...shape, triple('t', 'p', node('x'))]);
    expect(created.statusCode, created.body).toBe(201);
    const last = created.json().items.at(-1).triple.tripleId as string;
    const planned = await app!.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: { deleteTripleIds: [last], insert: [], dryRun: true },
    });
    const violation = { code: 'MinCountViolation', focusNode: base + 't' };
    expect(planned.json().validation).toMatchObject({ valid: false, errors: [violation] });
    const refused = await remove(app!, [last]);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual([expect.objectContaining(violation)]);
    expect((await app!.inject({ url: `/triples/${last}` })).statusCode).toBe(200);
  });

  // An instance keeps every triple of a class with rdfs:subClassOf among its shapes, also those that
  // decide no shape. The fingerprint leaves those out, so when another instance deletes one, the first
  // keeps it: what it keeps is not the data of a target node that has lost its last triple (#74).
  const inScheme = [
    triple('S', RDF + 'type', iri(SH + 'NodeShape')),
    triple('S', SH + 'targetNode', node('scheme')),
    triple('S', SH + 'property', node('P')),
    triple('P', SH + 'path', node('members')),
    triple('members', SH + 'inversePath', node('inScheme')),
    triple('D', RDFS + 'subClassOf', node('B')),
  ];
  it.each([
    [
      'refuses the deletion of the last member of a scheme that needs one',
      [triple('P', SH + 'minCount', literal('1', XSD + 'integer'))],
      [triple('D', 'inScheme', node('scheme'))],
      [triple('d', 'inScheme', node('scheme'))],
      400,
    ],
    [
      'accepts the deletion of the last member of a scheme whose members need something',
      [
        triple('P', SH + 'node', node('Used')),
        triple('Used', SH + 'property', node('Q')),
        triple('Q', SH + 'path', node('users')),
        triple('users', SH + 'inversePath', node('uses')),
        triple('Q', SH + 'minCount', literal('1', XSD + 'integer')),
      ],
      [triple('D', 'inScheme', node('scheme')), triple('u', 'uses', node('D'))],
      [triple('d', 'inScheme', node('scheme')), triple('u', 'uses', node('d'))],
      200,
    ],
  ])(
    '%s, after another instance deleted a member that is a class',
    async (_name, constraint, ofClass, last, status) => {
      const [first, second] = apps;
      const created = await write(first!, [...inScheme, ...constraint, ...ofClass, ...last]);
      expect(created.statusCode, created.body).toBe(201);
      const ids: string[] = created
        .json()
        .items.map((item: { triple: { tripleId: string } }) => item.triple.tripleId);
      const audit = (app: NestFastifyApplication) =>
        app.inject({ method: 'POST', url: '/validation/dataset' });
      for (const app of apps) expect((await audit(app)).json().valid).toBe(true);

      const lasts = ids.slice(-last.length);
      const deleted = await remove(second!, ids.slice(-last.length - ofClass.length, -last.length));
      expect(deleted.statusCode, deleted.body).toBe(200);
      const answer = await remove(first!, lasts);
      expect(answer.statusCode, answer.body).toBe(status);
      expect((await audit(second!)).json().valid).toBe(true);
    },
  );

  // The fingerprint of the stored shapes is their count and highest ID. A refused write leaves a state
  // that is never committed, and a later committed state can share its fingerprint: here one subclass
  // fewer, under the same highest ID. An instance keeps the shapes of a write only once it has
  // committed (#145); before, the first instance validated with the shapes of the refused write.
  it('validates with the stored shapes after another instance commits the fingerprint of a refused write', async () => {
    const [first, second] = apps;
    const subclasses = await write(first!, [
      triple('C', RDFS + 'subClassOf', node('B')),
      triple('D', RDFS + 'subClassOf', node('B')),
    ]);
    expect(subclasses.statusCode).toBe(201);
    const [ofC, ofD] = subclasses
      .json()
      .items.map((item: { triple: { tripleId: string } }) => item.triple.tripleId);
    // Written after the subclasses, so that the highest ID of the shape triples is the shape's.
    const shape = [
      triple('S', RDF + 'type', iri(SH + 'NodeShape')),
      triple('S', SH + 'targetClass', node('A')),
      triple('S', SH + 'property', node('P')),
      triple('P', SH + 'path', node('p')),
      triple('P', SH + 'class', node('B')),
    ];
    expect((await write(first!, shape)).statusCode).toBe(201);
    const data = [
      triple('a', RDF + 'type', node('A')),
      triple('a', 'p', node('c')),
      triple('c', RDF + 'type', node('C')),
    ];
    expect((await write(first!, data)).statusCode).toBe(201);

    // ex:c is an ex:B only through the subclass of ex:C, so the first instance refuses its deletion.
    const refused = await remove(first!, [ofC]);
    expect(refused.statusCode, refused.body).toBe(400);
    // No data needs the subclass of ex:D: the second instance deletes it, which gives the same count
    // and highest ID as the refused deletion.
    const removed = await remove(second!, [ofD]);
    expect(removed.statusCode, removed.body).toBe(200);

    // Under the stored shapes ex:D is no ex:B.
    const judged = await write(first!, [
      triple('b', RDF + 'type', node('A')),
      triple('b', 'p', node('d')),
      triple('d', RDF + 'type', node('D')),
    ]);
    expect(judged.statusCode, judged.body).toBe(400);
    expect(judged.json().errors).toEqual([
      expect.objectContaining({ code: 'ClassMismatch', focusNode: base + 'b' }),
    ]);
  });

  // Each instance reports the shapes as it last read them, with their fingerprint: the other instance
  // knows them only after a full validation of its own.
  it('reports in the capabilities whether the stored shapes validate incrementally, per instance', async () => {
    const [first, second] = apps;
    const stored = async (app: NestFastifyApplication) =>
      (await app.inject({ method: 'GET', url: '/validation/capabilities' })).json().storedShapes;
    const unbounded = { validation: 'full', reason: 'a path of unbounded length' };
    const created = await write(first!, [
      triple('S', RDF + 'type', iri(SH + 'NodeShape')),
      triple('S', SH + 'targetClass', node('A')),
      triple('S', SH + 'property', node('P')),
      triple('P', SH + 'path', node('path')),
      triple('path', SH + 'oneOrMorePath', node('p')),
      triple('P', SH + 'class', node('B')),
    ]);
    expect(created.statusCode).toBe(201);
    expect(await stored(first!)).toEqual(unbounded);
    expect(await stored(second!)).toEqual({ validation: 'unknown', reason: expect.any(String) });

    expect((await write(second!, [triple('b', RDF + 'type', node('B'))])).statusCode).toBe(201);
    expect(await stored(second!)).toEqual(unbounded);

    // The second instance makes the path a single step; the first has not read the shapes since.
    const operator = created
      .json()
      .items.map((item: { triple: { tripleId: string } }) => item.triple.tripleId)[4];
    expect((await remove(second!, [operator])).statusCode).toBe(200);
    expect(await stored(second!)).toEqual({ validation: 'incremental' });
    expect(await stored(first!)).toEqual({
      validation: 'unknown',
      reason: 'the stored shapes have changed since they were read',
    });
  });

  // A dry run leaves the stored shapes and their fingerprint as they are, so only recognizing a planned
  // rdfs:subClassOf as a shape change makes it validate in full.
  it('validates a dry run that adds rdfs:subClassOf in full', async () => {
    const [app] = apps;
    expect(
      (
        await write(app!, [
          triple('S', RDF + 'type', iri(SH + 'NodeShape')),
          triple('S', SH + 'targetClass', node('B')),
          triple('S', SH + 'property', node('P')),
          triple('P', SH + 'path', node('name')),
          triple('P', SH + 'minCount', literal('1', XSD + 'integer')),
        ])
      ).statusCode,
    ).toBe(201);
    expect((await write(app!, [triple('x', RDF + 'type', node('D'))])).statusCode).toBe(201);
    const subclass = triple('D', RDFS + 'subClassOf', node('B'));
    const planned = await dryRun(app!, [subclass]);
    expect(planned.statusCode, planned.body).toBe(200);
    expect(planned.json().validation).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: 'MinCountViolation', focusNode: base + 'x' })],
    });
    expect((await write(app!, [subclass])).statusCode).toBe(400);
  });
});
