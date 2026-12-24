import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Parser, type Term as N3Term } from 'n3';
import { Logger } from '@nestjs/common';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type {
  CoreDatasetRepository,
  CoreTerm,
  CoreTriple,
} from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import {
  RDF_FIRST,
  RDF_NIL,
  RDF_REST,
  RDF_TYPE,
  SHACL_NAMESPACE as SH,
  XSD_NAMESPACE as XSD,
} from '../../src/validation/shacl/shacl.constants';
import { testConfig } from '../test-config.helper';

// The worker validates a shape wherever a validation reaches it (#102), unless it knows that the shape
// conforms there (#312), so the visits of shapes grow with the routes from the targets to each shape
// that fails: they double with each level of failing shapes that reach the next level twice.
// SHACL_MAX_SHAPE_VISITS bounds them, summed over the shapes and focus nodes of one validation.

const EX = 'https://shape-visit-limit.test/';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function parse(turtle: string): CoreTriple[] {
  const term = (value: N3Term): CoreTerm =>
    value.termType === 'Literal'
      ? {
          type: 'literal' as const,
          value: value.value,
          ...(value.language ? { language: value.language } : { datatype: value.datatype.value }),
        }
      : {
          type: 'iri' as const,
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({
    id: String(index + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

/**
 * Two property shapes on one path at each of `depth` levels, each nesting the next level's pair, on
 * a node with an edge to itself. In the pairs that fail, every shape fails on its own `sh:nodeKind`
 * and has the next pair under `sh:not`, so a validation visits each along every route to it:
 * 2^(depth + 2) - 1 visits. `sh:not` drops their results, so the data conforms and the visits keep
 * none. In the pairs that conform, with the next pair under `sh:property`, each is visited once.
 */
const pairs = (depth: number, conform = false) => {
  const [kind, nest] = conform ? ['sh:IRI', 'sh:property'] : ['sh:Literal', 'sh:not'];
  let shapes = `ex:S sh:targetNode ex:x; ${nest} ex:B0a, ex:B0b. `;
  for (let i = 0; i <= depth; i++)
    for (const x of ['a', 'b'])
      shapes += `ex:B${i}${x} sh:path ex:p; sh:nodeKind ${kind}${i < depth ? `; ${nest} ex:B${i + 1}a, ex:B${i + 1}b` : ''}. `;
  return parse(`${shapes} ex:x ex:p ex:x.`);
};

/**
 * `persons` that share one employer with `count` departments, under two levels of `sh:node`; the
 * names of the first `failing` departments are integers, where ex:DeptShape asks for strings.
 */
const departments = (persons: number, count: number, failing: number) =>
  parse(
    `ex:PersonShape sh:targetClass ex:Person; sh:property ex:employed. ex:employed sh:path ex:employer; sh:node ex:OrgShape.
     ex:OrgShape sh:property ex:divided. ex:divided sh:path ex:department; sh:node ex:DeptShape.
     ex:DeptShape sh:property ex:named. ex:named sh:path ex:name; sh:datatype <${XSD}string>; sh:maxCount 1. ` +
      Array.from({ length: persons }, (_, i) => `ex:person${i} a ex:Person; ex:employer ex:org.`)
        .concat(
          Array.from(
            { length: count },
            (_, i) =>
              `ex:org ex:department ex:d${i}. ex:d${i} ex:name ${i < failing ? i : `"d${i}"`}.`,
          ),
        )
        .join(' '),
  );

const services: CoreValidationService[] = [];
function service(env: Record<string, string> = {}) {
  const created = new CoreValidationService(
    {} as CoreDatasetRepository,
    {} as DatabaseService,
    testConfig(env),
  );
  services.push(created);
  return created;
}
afterAll(async () => {
  for (const each of services) await each.onModuleDestroy();
});

/** The validation process of a service. */
const workerOf = (validator: CoreValidationService) =>
  (validator as unknown as { worker: ChildProcess | undefined }).worker;

const WORK_LIMIT = {
  status: 503,
  response: {
    code: 'ValidationWorkLimit',
    message: 'SHACL shape visit limit exceeded',
    retryable: false,
  },
};

describe('the bound on the visits of shapes in one validation', () => {
  it('defaults to 1,000,000 and takes no bound below 1', () => {
    expect(testConfig().SHACL_MAX_SHAPE_VISITS).toBe(1_000_000);
    expect(testConfig({ SHACL_MAX_SHAPE_VISITS: '1' }).SHACL_MAX_SHAPE_VISITS).toBe(1);
    expect(() => testConfig({ SHACL_MAX_SHAPE_VISITS: '0' })).toThrow('SHACL_MAX_SHAPE_VISITS');
  });

  // ex:S at ex:a, its property shape there, and ex:N at each value: two visits and one for each
  // value.
  it('passes a validation with as many visits as the bound, and ends one with one more', async () => {
    const validator = service({ SHACL_MAX_SHAPE_VISITS: '100' });
    const shapes =
      'ex:S a sh:NodeShape; sh:targetNode ex:a; sh:property ex:P. ex:P sh:path ex:p; sh:node ex:N. ex:N sh:nodeKind sh:IRI.';
    const values = (count: number) =>
      parse(
        `${shapes} ${Array.from({ length: count }, (_, i) => `ex:a ex:p ex:v${i}.`).join(' ')}`,
      );
    await expect(validator.validate(values(98))).resolves.toMatchObject({ valid: true });
    const worker = workerOf(validator);
    const warn = vi.spyOn(Logger.prototype, 'warn');
    await expect(validator.validate(values(99))).rejects.toMatchObject(WORK_LIMIT);
    expect(warn).toHaveBeenCalledWith(
      'SHACL validation exceeded its shape visit limit of 100 (SHACL_MAX_SHAPE_VISITS); the worker ended it',
    );
    warn.mockRestore();
    // The worker ends the validation itself and goes on: the next starts from its own bound.
    await expect(validator.validate(values(98))).resolves.toMatchObject({ valid: true });
    expect(workerOf(validator)).toBe(worker);
  });

  // Two root shapes over the same targets each reach ex:N there: 2 x (1 + 1) visits per target where
  // ex:N fails, and one less where it conforms.
  it('counts the visits of every root shape and of every incremental validation alike', async () => {
    const validator = service({ SHACL_MAX_SHAPE_VISITS: '100' });
    const focus = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ type: 'iri' as const, value: `${EX}a${i}` }));
    for (const [kind, valid, most] of [
      ['sh:Literal', false, 25],
      ['sh:IRI', true, 33],
    ] as const) {
      const shared = (targets: number) =>
        parse(
          `ex:S1 sh:targetClass ex:A; sh:node ex:N. ex:S2 sh:targetClass ex:A; sh:node ex:N. ex:N sh:nodeKind ${kind}. ` +
            Array.from({ length: targets }, (_, i) => `ex:a${i} a ex:A.`).join(' '),
        );
      await expect(validator.validate(shared(most))).resolves.toMatchObject({ valid });
      await expect(validator.validate(shared(most + 1))).rejects.toMatchObject(WORK_LIMIT);
      // Incremental validation validates each shape on its own at its focus nodes, within one bound.
      await expect(validator.validate(shared(40), { focus: focus(most) })).resolves.toMatchObject({
        valid,
      });
      await expect(
        validator.validate(shared(40), { focus: focus(most + 1) }),
      ).rejects.toMatchObject(WORK_LIMIT);
    }
  });

  // The data makes routes too (#312): m persons that share an employer with k departments, f of
  // which fail. Each person takes two visits, of ex:PersonShape and its property shape. While no
  // department fails, ex:OrgShape conforms at the employer and is visited once, with its property
  // shape, and so are ex:DeptShape and its property shape at each department: 2m + 2 + 2k. When one
  // fails, ex:OrgShape fails too, and each person takes the visits of the four shapes that fail
  // again: m·(4 + 2f) + 2(k - f).
  it('counts the visits of nested shapes over a node that many focus nodes share, again only where they fail', async () => {
    for (const [failing, visits] of [
      [0, 36],
      [1, 72],
      [7, 180],
    ] as const) {
      const triples = departments(10, 7, failing);
      const bounded = (most: number) =>
        service({ SHACL_MAX_SHAPE_VISITS: String(most) }).validate(triples);
      await expect(bounded(visits), `${failing}`).resolves.toMatchObject({ valid: failing === 0 });
      await expect(bounded(visits - 1), `${failing}`).rejects.toMatchObject(WORK_LIMIT);
    }
  });

  // Shapes nested by sh:property write to one report, so a shape conforms when it adds nothing to it,
  // whatever it has already: here the result of ex:S, before 21 levels of pairs that conform.
  it('leaves out a visit of a shape that conforms after a result of another in the same report', async () => {
    const triples = [
      ...parse('ex:S sh:targetNode ex:x; sh:nodeKind sh:Literal.'),
      ...pairs(20, true),
    ];
    const bounded = (most: number) =>
      service({ SHACL_MAX_SHAPE_VISITS: String(most) }).validate(triples);
    await expect(bounded(1 + 2 * 21)).resolves.toMatchObject({
      valid: false,
      errors: [{ code: 'NodeKindMismatch' }],
    });
    await expect(bounded(2 * 21)).rejects.toMatchObject(WORK_LIMIT);
  });

  // Pairs of node shapes that each nest the next pair, and conform. Only a node with an IRI is
  // remembered, so at a literal each route takes its own visit.
  it('counts the visits of a shape that conforms at a literal once for each route', async () => {
    const nested = (target: string, kind: string) =>
      parse(
        [0, 1, 2]
          .flatMap((level) => ['a', 'b'].map((name) => [level, name] as const))
          .map(
            ([level, name]) =>
              `ex:N${level}${name} sh:nodeKind ${kind}${level < 2 ? `; sh:node ex:N${level + 1}a, ex:N${level + 1}b` : ''}. `,
          )
          .join('') + `ex:S sh:targetNode ${target}; sh:node ex:N0a, ex:N0b.`,
      );
    for (const [target, kind, visits] of [
      ['ex:x', 'sh:IRI', 1 + 3 * 2],
      ['"x"', 'sh:Literal', 1 + 2 + 4 + 8],
    ] as const) {
      const bounded = (most: number) =>
        service({ SHACL_MAX_SHAPE_VISITS: String(most) }).validate(nested(target, kind));
      await expect(bounded(visits), target).resolves.toMatchObject({ valid: true });
      await expect(bounded(visits - 1), target).rejects.toMatchObject(WORK_LIMIT);
    }
  });

  // Each target takes five visits under sh:and (ex:S, ex:N twice and its property shape twice) and
  // four under sh:or and sh:xone (ex:S, ex:N, its property shape and ex:M). With a bound of 1,001,
  // visit 1,001 is ex:S at the next target and visit 1,002 a member of the logical shape, so the
  // validation ends inside a branch, which the engine validates beside the others; the worker goes on.
  it('ends a validation over the bound inside the branches of a logical shape, and keeps its worker', async () => {
    const validator = service({ SHACL_MAX_SHAPE_VISITS: '1001' });
    await validator.validate(parse('ex:Warm sh:targetNode ex:warm.'));
    const worker = workerOf(validator);
    for (const parameter of ['sh:and (ex:N ex:N)', 'sh:or (ex:N ex:M)', 'sh:xone (ex:N ex:M)'])
      await expect(
        validator.validate(
          parse(
            `ex:S sh:targetClass ex:A; ${parameter}. ex:N sh:property [sh:path ex:p; sh:minCount 1]. ex:M sh:class ex:B. ` +
              Array.from({ length: 300 }, (_, i) => `ex:a${i} a ex:A.`).join(' '),
          ),
        ),
        parameter,
      ).rejects.toMatchObject(WORK_LIMIT);
    await expect(validator.validate(pairs(3))).resolves.toMatchObject({ valid: true });
    expect(workerOf(validator)).toBe(worker);
  });

  // Pairs that fail, nested 30 levels deep, would visit 2^32 shapes; with a bound of 20,000 the
  // validation ends at once.
  it('ends a validation whose visits double with each level within a fraction of its time limit', async () => {
    const validator = service({ SHACL_MAX_SHAPE_VISITS: '20000' });
    await validator.validate(parse('ex:Warm sh:targetNode ex:warm.'));
    const started = performance.now();
    await expect(validator.validate(pairs(30))).rejects.toMatchObject(WORK_LIMIT);
    // Measured: about 0.3 s, against the time limit of 30 s.
    expect((performance.now() - started) / 1000).toBeLessThan(3);
    // Twelve levels visit 2^14 - 1 shapes, within the bound.
    await expect(validator.validate(pairs(12))).resolves.toMatchObject({ valid: true });
  }, 30_000);

  // ex:S and the 31 pairs, each shape once (#312). But the engine validates the members of sh:and,
  // sh:or and sh:xone, and the values of a qualified shape, side by side: both visits of ex:N start
  // before either has ended, and visit its property shape, so ex:T takes five.
  it('visits a shape once where it conforms, but for the visits that start before the first has ended', async () => {
    const members =
      'ex:T sh:targetNode ex:x; sh:and (ex:N ex:N). ex:N sh:property [sh:path ex:p; sh:maxCount 1]. ex:x ex:p ex:x.';
    for (const [triples, visits] of [
      [pairs(30, true), 63],
      [parse(members), 5],
    ] as const) {
      const bounded = (most: number) =>
        service({ SHACL_MAX_SHAPE_VISITS: String(most) }).validate(triples);
      await expect(bounded(visits)).resolves.toMatchObject({ valid: true });
      await expect(bounded(visits - 1)).rejects.toMatchObject(WORK_LIMIT);
    }
  });

  // With the default, the pairs end after about 13 s in the worker's function on a free machine,
  // before the mutation timeout of 30 s; with the engine's replay they took 20 ms. The time limit
  // is raised here, so that a loaded machine answers by the bound too.
  it('ends a validation whose visits double with each level at the default bound', async () => {
    await expect(
      service({ SHACL_MUTATION_TIMEOUT_MS: '120000' }).validate(pairs(30)),
    ).rejects.toMatchObject(WORK_LIMIT);
  }, 150_000);
});

/**
 * A store of resources of twelve classes, of about `size` triples with the shapes, under shapes as
 * applications write them: per class a node shape with six property shapes of literals, a link to a
 * resource of the next class with `sh:class` and a shared node shape, and `sh:or` of two shapes at
 * the resource, and a description without a shape. A resource of nine triples takes fourteen
 * visits, about 1.56 for each triple: stores of 250,000 triples under three sets of shapes in use
 * took 1.15 to 1.53.
 */
function store(size: number): CoreTriple[] {
  const triples: CoreTriple[] = [];
  const iri = (value: string): CoreTerm => ({
    type: 'iri',
    value: value.includes(':') ? value : EX + value,
  });
  const literal = (value: string, datatype: string): CoreTerm => ({
    type: 'literal',
    value,
    datatype: XSD + datatype,
  });
  const add = (s: string, p: string, o: CoreTerm) =>
    triples.push({ id: String(triples.length + 1), subject: iri(s), predicate: iri(p), object: o });
  const integer = (n: number) => literal(String(n), 'integer');
  const CLASSES = 12;
  const PROPERTIES: readonly (readonly [string, string])[] = [
    ['name', 'string'],
    ['code', 'string'],
    ['count', 'integer'],
    ['flag', 'boolean'],
    ['date', 'date'],
    ['time', 'dateTime'],
  ];
  add('Ref', SH + 'property', iri('Ref/name'));
  add('Ref/name', SH + 'path', iri('name'));
  add('Ref/name', SH + 'minCount', integer(1));
  add('HasCode', SH + 'property', iri('HasCode/code'));
  add('HasCode/code', SH + 'path', iri('code'));
  add('HasCode/code', SH + 'minCount', integer(1));
  add('HasUri', SH + 'property', iri('HasUri/uri'));
  add('HasUri/uri', SH + 'path', iri('uri'));
  add('HasUri/uri', SH + 'minCount', integer(1));
  for (let k = 0; k < CLASSES; k++) {
    const shape = `S${k}`;
    add(shape, RDF_TYPE, iri(SH + 'NodeShape'));
    add(shape, SH + 'targetClass', iri(`C${k}`));
    for (const [name, datatype] of PROPERTIES) {
      const property = `${shape}/${name}`;
      add(shape, SH + 'property', iri(property));
      add(property, SH + 'path', iri(name));
      add(property, SH + 'datatype', iri(XSD + datatype));
      add(property, SH + 'maxCount', integer(1));
    }
    add(`${shape}/name`, SH + 'minCount', integer(1));
    add(`${shape}/code`, SH + 'pattern', literal('^[A-Z]{2}[0-9]+$', 'string'));
    add(shape, SH + 'property', iri(`${shape}/link`));
    add(`${shape}/link`, SH + 'path', iri('link'));
    add(`${shape}/link`, SH + 'class', iri(`C${(k + 1) % CLASSES}`));
    add(`${shape}/link`, SH + 'node', iri('Ref'));
    add(shape, SH + 'or', iri(`${shape}/or1`));
    add(`${shape}/or1`, RDF_FIRST, iri('HasCode'));
    add(`${shape}/or1`, RDF_REST, iri(`${shape}/or2`));
    add(`${shape}/or2`, RDF_FIRST, iri('HasUri'));
    add(`${shape}/or2`, RDF_REST, iri(RDF_NIL));
  }
  const resources = Math.floor((size - triples.length) / 9);
  const perClass = Math.ceil(resources / CLASSES);
  for (let r = 0; r < resources; r++) {
    const k = r % CLASSES,
      i = Math.floor(r / CLASSES);
    const resource = `r${k}/${i}`;
    add(resource, RDF_TYPE, iri(`C${k}`));
    add(resource, 'name', literal(`Resource ${r}`, 'string'));
    add(resource, 'code', literal(`AB${r}`, 'string'));
    add(resource, 'count', integer(r));
    add(resource, 'flag', literal(r % 2 ? 'true' : 'false', 'boolean'));
    add(resource, 'date', literal('2026-12-23', 'date'));
    add(resource, 'time', literal('2026-12-23T10:00:00Z', 'dateTime'));
    add(resource, 'description', literal(`About resource ${r}`, 'string'));
    const next = (k + 1) % CLASSES;
    add(resource, 'link', iri(`r${next}/${Math.min(i, perClass - 2)}`));
  }
  return triples;
}

describe('the default bound on the visits of shapes', () => {
  // The example of #312: 2,000 persons that share an employer with 250 departments. Visiting every
  // shape along every route would take 1,008,000 visits, more than the default bound.
  it('leaves nested shapes over a node that many focus nodes share untouched', async () => {
    const validator = service();
    await expect(validator.validate(departments(2000, 250, 0))).resolves.toEqual({
      valid: true,
      conforms: true,
      errors: [],
      warnings: [],
      appliedShapeIds: [`${EX}PersonShape`],
    });
    // Each person's employer fails through the department that fails, and through no other: three
    // results for each, cut at SHACL_MAX_REPORT_RESULTS.
    const report = await validator.validate(departments(2000, 250, 1));
    expect(report).toMatchObject({ valid: false, truncated: true, warnings: [] });
    const [first, second] = report.errors;
    for (const [error, person] of [
      [first, 'person0'],
      [second, 'person1'],
    ] as const)
      expect(error).toMatchObject({
        code: 'NodeViolation',
        focusNode: EX + person,
        sourceShape: `${EX}employed`,
        details: [
          {
            code: 'NodeViolation',
            focusNode: `${EX}org`,
            sourceShape: `${EX}divided`,
            details: [
              { code: 'DatatypeMismatch', focusNode: `${EX}d0`, sourceShape: `${EX}named` },
            ],
          },
        ],
      });
    expect(report.errors).toHaveLength(334);
  }, 60_000);

  // About 390,000 visits at the default triple limit: the default leaves them with a margin of
  // two and a half, and a bound of 300,000 does not. The time limit is raised, so that a loaded
  // machine answers by the bound and not by the time.
  it('leaves a store of the default triple limit under shapes as applications write them untouched', async () => {
    const triples = store(testConfig().SHACL_MAX_DATA_TRIPLES);
    expect(triples.length).toBeGreaterThan(249_000);
    expect(triples.length).toBeLessThanOrEqual(250_000);
    const env = { SHACL_MUTATION_TIMEOUT_MS: '120000' };
    await expect(service(env).validate(triples)).resolves.toMatchObject({
      valid: true,
      conforms: true,
    });
    await expect(
      service({ ...env, SHACL_MAX_SHAPE_VISITS: '300000' }).validate(triples),
    ).rejects.toMatchObject(WORK_LIMIT);
  }, 300_000);
});

// The worker replaces the engine's Shape.prototype.validate, which the engine calls wherever a
// validation reaches a shape: at a target (Validator.js) and from the nesting parameters
// (lib/validations/shape.js and logical.js); its replacement calls the shape's ShapeValidator. That
// it may leave out a visit where the shape conforms (#312) follows from the contexts that these files
// make. An update of the engine that changes one of them has to be looked at again.
describe('the validation of a shape at each visit', () => {
  it('replaces a method of the engine that is as it was when it was replaced', () => {
    const source = (file: string) =>
      readFileSync(join(process.cwd(), 'node_modules/shacl-engine', file), 'utf8');
    expect(source('lib/Shape.js')).toContain(
      '  async validate (context) {\n    const id = context.id({ shape: this })\n\n    if (context.processed.has(id)) {',
    );
    expect(
      Object.fromEntries(
        [
          'lib/Shape.js',
          'lib/ShapeValidator.js',
          'Validator.js',
          'lib/validations/shape.js',
          'lib/validations/logical.js',
        ].map((file) => [file, createHash('sha256').update(source(file)).digest('hex')]),
      ),
    ).toEqual({
      'lib/Shape.js': '68c2d9fdde0389ab3e93254e1907945c7a006c118a2a7142b1c9736d87fadc67',
      'lib/ShapeValidator.js': '826dc1c14225e9da4456876e1e30fd6470144174f2fde51309e5a72009bd9ef2',
      'Validator.js': '0c87b9c73794fe78e8be693a5f791e3360189de37cc76eeb6133172717aa1f4f',
      'lib/validations/shape.js':
        'e3f7c4cf2a3dc27f06567c24e7169e02691a065977a6bb484cc94899b1b03ada',
      'lib/validations/logical.js':
        '641f692cf2c418e07a7de74a55738e5e96ad9c925ebcb627b2d7c2396a8e9fb3',
    });
  });
});
