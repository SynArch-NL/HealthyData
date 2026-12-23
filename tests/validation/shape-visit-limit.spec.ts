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

// The worker validates a shape wherever a validation reaches it (#102), so the visits of shapes grow
// with the routes from the targets to each shape: they double with each level of shapes that reach
// the next level twice. SHACL_MAX_SHAPE_VISITS bounds them, summed over the shapes and focus nodes of
// one validation.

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
 * a node with an edge to itself: a validation visits 2^(depth + 2) - 1 shapes. The last level asks
 * for a class that the node has, so the data conforms and the visits keep no results.
 */
const pairs = (depth: number) => {
  let shapes = 'ex:S sh:targetNode ex:x; sh:property ex:B0a, ex:B0b. ';
  for (let i = 0; i < depth; i++)
    for (const x of ['a', 'b'])
      shapes += `ex:B${i}${x} sh:path ex:p; sh:property ex:B${i + 1}a, ex:B${i + 1}b. `;
  for (const x of ['a', 'b']) shapes += `ex:B${depth}${x} sh:path ex:p; sh:class ex:C. `;
  return parse(`${shapes} ex:x ex:p ex:x; a ex:C.`);
};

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

  it('counts the visits of every root shape and of every incremental validation alike', async () => {
    // Two root shapes over the same targets each visit ex:N there: 2 x (1 + 1) visits per target.
    const shared = (targets: number) =>
      parse(
        'ex:S1 sh:targetClass ex:A; sh:node ex:N. ex:S2 sh:targetClass ex:A; sh:node ex:N. ex:N sh:nodeKind sh:IRI. ' +
          Array.from({ length: targets }, (_, i) => `ex:a${i} a ex:A.`).join(' '),
      );
    const validator = service({ SHACL_MAX_SHAPE_VISITS: '100' });
    await expect(validator.validate(shared(25))).resolves.toMatchObject({ valid: true });
    await expect(validator.validate(shared(26))).rejects.toMatchObject(WORK_LIMIT);
    // Incremental validation validates each shape on its own at its focus nodes, within one bound.
    const focus = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ type: 'iri' as const, value: `${EX}a${i}` }));
    await expect(validator.validate(shared(30), { focus: focus(25) })).resolves.toMatchObject({
      valid: true,
    });
    await expect(validator.validate(shared(30), { focus: focus(26) })).rejects.toMatchObject(
      WORK_LIMIT,
    );
  });

  // The data makes routes too (#312): ex:DeptShape and its property shape are validated at each
  // department once for each person that reaches the shared employer, so m persons and k
  // departments take m·(4+2k) visits: ex:PersonShape, its property shape, ex:OrgShape and its
  // property shape for each person, and two for each department and person.
  it('counts the visits of nested shapes over a node that many focus nodes share, once for each', async () => {
    const shapes = `ex:PersonShape sh:targetClass ex:Person; sh:property [sh:path ex:employer; sh:node ex:OrgShape].
      ex:OrgShape sh:property [sh:path ex:department; sh:node ex:DeptShape].
      ex:DeptShape sh:property [sh:path ex:name; sh:datatype <http://www.w3.org/2001/XMLSchema#string>; sh:maxCount 1].`;
    const store = parse(
      `${shapes} ${Array.from({ length: 10 }, (_, i) => `ex:person${i} a ex:Person; ex:employer ex:org.`).join(' ')} ` +
        Array.from(
          { length: 7 },
          (_, i) => `ex:org ex:department ex:d${i}. ex:d${i} ex:name "d${i}".`,
        ).join(' '),
    );
    await expect(service({ SHACL_MAX_SHAPE_VISITS: '180' }).validate(store)).resolves.toMatchObject(
      {
        valid: true,
      },
    );
    await expect(service({ SHACL_MAX_SHAPE_VISITS: '179' }).validate(store)).rejects.toMatchObject(
      WORK_LIMIT,
    );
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

  // Pairs nested 30 levels deep would visit 2^32 shapes; with a bound of 20,000 the validation ends
  // at once.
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
// (lib/validations/shape.js and logical.js); its replacement calls the shape's ShapeValidator. An
// update of the engine that changes one of these files has to be looked at again.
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
