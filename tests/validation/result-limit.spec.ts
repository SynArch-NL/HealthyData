import type { ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Parser, type Term as N3Term } from 'n3';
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

// The engine builds the results of a validation, and the worker holds them until the report keeps
// SHACL_MAX_REPORT_RESULTS of them (#302). SHACL_MAX_HELD_RESULTS bounds the results that one
// validation holds, those nested in another's details included and those that the engine drops
// given back, so that a validation with very many ends with 503 ValidationWorkLimit before the
// worker's heap runs out.

const EX = 'https://result-limit.test/';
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

/** Triples built one at a time, for stores too large to parse quickly. */
function builder() {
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
  return { triples, iri, literal, add, integer: (n: number) => literal(String(n), 'integer') };
}

/**
 * `nodes` focus nodes of ex:C, each with `values` literal values of ex:p, under `shapes` node shapes
 * of ex:C that each have a property shape on ex:p with `sh:nodeKind sh:IRI`: nodes · values · shapes
 * results, each with its value. These are the results that take the most heap.
 */
function literalValues(nodes: number, values: number, shapes: number): CoreTriple[] {
  const { triples, iri, literal, add } = builder();
  for (let k = 0; k < shapes; k++) {
    add(`S${k}`, SH + 'targetClass', iri('C'));
    add(`S${k}`, SH + 'property', iri(`S${k}/p`));
    add(`S${k}/p`, SH + 'path', iri('p'));
    add(`S${k}/p`, SH + 'nodeKind', iri(SH + 'IRI'));
  }
  for (let n = 0; n < nodes; n++) {
    add(`n${n}`, RDF_TYPE, iri('C'));
    for (let v = 0; v < values; v++) add(`n${n}`, 'p', literal(`v${v}`, 'string'));
  }
  return triples;
}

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
    message: 'SHACL result limit exceeded',
    retryable: false,
  },
};

const iris = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ type: 'iri' as const, value: `${EX}a${i}` }));

describe('the bound on the results of one validation', () => {
  it('defaults to 400,000 and takes no bound below 1', () => {
    expect(testConfig().SHACL_MAX_HELD_RESULTS).toBe(400_000);
    expect(testConfig({ SHACL_MAX_HELD_RESULTS: '1' }).SHACL_MAX_HELD_RESULTS).toBe(1);
    expect(() => testConfig({ SHACL_MAX_HELD_RESULTS: '0' })).toThrow('SHACL_MAX_HELD_RESULTS');
  });

  // One result for each literal value of ex:a.
  it('passes a validation with as many results as the bound, and ends one with one more', async () => {
    const validator = service({ SHACL_MAX_HELD_RESULTS: '100' });
    const values = (count: number) =>
      parse(
        'ex:S sh:targetNode ex:a; sh:property [sh:path ex:p; sh:nodeKind sh:IRI]. ' +
          Array.from({ length: count }, (_, i) => `ex:a ex:p "v${i}".`).join(' '),
      );
    await expect(validator.validate(values(100))).resolves.toMatchObject({
      valid: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: 'NodeKindMismatch' })]),
    });
    const worker = workerOf(validator);
    const warn = vi.spyOn(Logger.prototype, 'warn');
    await expect(validator.validate(values(101))).rejects.toMatchObject(WORK_LIMIT);
    expect(warn).toHaveBeenCalledWith(
      'SHACL validation exceeded its result limit of 100 (SHACL_MAX_HELD_RESULTS); the worker ended it',
    );
    warn.mockRestore();
    // The worker ends the validation itself and goes on: the next starts from its own bound.
    await expect(validator.validate(values(100))).resolves.toMatchObject({ valid: false });
    expect(workerOf(validator)).toBe(worker);
  });

  // Each ex:A fails ex:N, whose four property shapes each give a result in the details of the
  // sh:node result: five results for each, of which the report shows one with its four details.
  it('counts the results nested in the details of another, in full and in incremental validation', async () => {
    const nested = (targets: number, extra: boolean) =>
      parse(
        'ex:S sh:targetClass ex:A; sh:node ex:N. ' +
          [1, 2, 3, 4].map((i) => `ex:N sh:property [sh:path ex:p${i}; sh:minCount 1].`).join(' ') +
          ' ' +
          Array.from({ length: targets }, (_, i) => `ex:a${i} a ex:A.`).join(' ') +
          (extra ? ' ex:T sh:targetNode ex:a0; sh:class ex:B.' : ''),
      );
    const validator = service({ SHACL_MAX_HELD_RESULTS: '100' });
    const passed = await validator.validate(nested(20, false));
    expect(passed.errors).toHaveLength(20);
    expect(passed.errors[0]!.details).toHaveLength(4);
    await expect(validator.validate(nested(20, true))).rejects.toMatchObject(WORK_LIMIT);
    // Incremental validation validates each shape on its own at its focus nodes, within one bound.
    await expect(validator.validate(nested(30, true), { focus: iris(20) })).rejects.toMatchObject(
      WORK_LIMIT,
    );
    await expect(validator.validate(nested(30, false), { focus: iris(20) })).resolves.toMatchObject(
      { valid: false },
    );
  });

  // Each target gives three results under each logical shape: one of each member, and that of the
  // logical shape after them. With a bound of 1,000, result 1,001 is one of a member at target 334,
  // so the validation ends inside a branch, which the engine validates beside the other; the worker
  // goes on, and the next validation has the whole bound.
  it('ends a validation over the bound inside the branches of a logical shape, and keeps its worker', async () => {
    const validator = service({ SHACL_MAX_HELD_RESULTS: '1000' });
    await validator.validate(parse('ex:Warm sh:targetNode ex:warm.'));
    const worker = workerOf(validator);
    const logical = (parameter: string, targets: number) =>
      parse(
        `ex:S sh:targetClass ex:A; ${parameter}. ex:N sh:property [sh:path ex:p; sh:minCount 1]. ex:M sh:class ex:B. ` +
          Array.from({ length: targets }, (_, i) => `ex:a${i} a ex:A.`).join(' '),
      );
    for (const parameter of ['sh:and (ex:N ex:N)', 'sh:or (ex:N ex:M)', 'sh:xone (ex:N ex:M)']) {
      await expect(validator.validate(logical(parameter, 334)), parameter).rejects.toMatchObject(
        WORK_LIMIT,
      );
      await expect(validator.validate(logical(parameter, 333)), parameter).resolves.toMatchObject({
        valid: false,
      });
    }
    expect(workerOf(validator)).toBe(worker);
  });

  // The engine validates every member of sh:or, sh:xone and sh:not and every value of a qualified
  // shape, and drops their results when the constraint holds: a store that conforms keeps none of
  // them. Each of 50 targets fails ex:N with four results in each member or value, 200 or 400
  // results in all, which the bound of 100 gives back.
  it('gives back the results that the engine drops when their constraint holds', async () => {
    const validator = service({ SHACL_MAX_HELD_RESULTS: '100' });
    const dropped = (parameter: string) =>
      parse(
        `ex:S sh:targetClass ex:A; ${parameter}. ex:Ok sh:class ex:A. ` +
          [1, 2, 3, 4].map((i) => `ex:N sh:property [sh:path ex:p${i}; sh:minCount 1].`).join(' ') +
          ' ' +
          Array.from({ length: 50 }, (_, i) => `ex:a${i} a ex:A; ex:q ex:b${i}x, ex:b${i}y.`).join(
            ' ',
          ),
      );
    for (const parameter of [
      'sh:or (ex:N ex:Ok)',
      'sh:xone (ex:N ex:Ok)',
      'sh:not ex:N',
      'sh:property [sh:path ex:q; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 2]',
    ]) {
      await expect(validator.validate(dropped(parameter)), parameter).resolves.toMatchObject({
        valid: true,
      });
      await expect(
        validator.validate(dropped(parameter), { focus: iris(50) }),
        parameter,
      ).resolves.toMatchObject({ valid: true });
    }
  });

  // A qualified shape hands the results of its values to sh:qualifiedMaxCount and then to
  // sh:qualifiedMinCount, and a result of the one that does not hold keeps them. Each of 20 targets
  // gives that result and the four of a value that fails ex:V: 100 results, whether the maximum
  // fails (two values conform) or the minimum (none does).
  it('keeps the results of the values of a qualified shape when either count does not hold', async () => {
    const qualified = (counts: string, values: (i: number) => string) =>
      parse(
        `ex:S sh:targetClass ex:A; sh:property [sh:path ex:q; sh:qualifiedValueShape ex:V; ${counts}]. ` +
          [1, 2, 3, 4].map((i) => `ex:V sh:property [sh:path ex:p${i}; sh:minCount 1].`).join(' ') +
          ' ' +
          Array.from({ length: 20 }, (_, i) => `ex:a${i} a ex:A; ex:q ${values(i)}.`).join(' '),
      );
    const good = (i: number, k: number) =>
      `ex:g${i}x${k}. ex:g${i}x${k} ex:p1 1; ex:p2 1; ex:p3 1; ex:p4 1`;
    const maximumFails = qualified(
      'sh:qualifiedMaxCount 1; sh:qualifiedMinCount 0',
      (i) => `ex:b${i}, ${good(i, 0)}. ex:a${i} ex:q ${good(i, 1)}`,
    );
    const minimumFails = qualified(
      'sh:qualifiedMaxCount 1; sh:qualifiedMinCount 1',
      (i) => `ex:b${i}`,
    );
    for (const [name, triples] of [
      ['maximum', maximumFails],
      ['minimum', minimumFails],
    ] as const) {
      const passed = await service({ SHACL_MAX_HELD_RESULTS: '100' }).validate(triples);
      expect(passed.errors, name).toHaveLength(20);
      expect(passed.errors[0]!.details, name).toHaveLength(4);
      await expect(
        service({ SHACL_MAX_HELD_RESULTS: '99' }).validate(triples),
        name,
      ).rejects.toMatchObject(WORK_LIMIT);
    }
  });

  // A spread passed each result to push as an argument, and V8 refuses a call with more arguments
  // than its stack holds, 400,000 to 500,000 in the worker: a full validation with more results of
  // its root shapes, and an incremental one with more of one shape, ended with 503
  // ValidationEngineFailure. 20,000 focus nodes under one shape of 25 property shapes give 500,000
  // results, here exactly at a raised bound.
  it('answers a validation with 500,000 results of one shape with a cut report, in full and in incremental validation', async () => {
    const { triples, iri, add, integer } = builder();
    add('S', SH + 'targetClass', iri('C'));
    for (let p = 0; p < 25; p++) {
      add('S', SH + 'property', iri(`S/p${p}`));
      add(`S/p${p}`, SH + 'path', iri(`p${p}`));
      add(`S/p${p}`, SH + 'minCount', integer(1));
    }
    for (let n = 0; n < 20_000; n++) add(`a${n}`, RDF_TYPE, iri('C'));
    const validator = service({
      SHACL_MAX_HELD_RESULTS: '500000',
      SHACL_MUTATION_TIMEOUT_MS: '120000',
    });
    const cut = { valid: false, truncated: true, errors: expect.any(Array) };
    await expect(validator.validate(triples)).resolves.toMatchObject(cut);
    await expect(validator.validate(triples, { focus: iris(20_000) })).resolves.toMatchObject(cut);
  }, 120_000);
});

/**
 * A store of resources of twelve classes, of about `size` triples with the shapes, under the shapes
 * of the store in shape-visit-limit.spec.ts: per class a node shape with six property shapes of
 * literals, a link to a resource of the next class with `sh:class` and a shared node shape, and
 * `sh:or` of two shapes at the resource. Every resource violates five constraints: its name is an
 * integer, its count a string, its date a date-time, it links to a resource of its own class, and
 * it has neither a code nor a URI, so that `sh:or` fails with both members in its details. A
 * resource of eight triples builds seven results.
 */
function violatingStore(size: number): CoreTriple[] {
  const { triples, iri, literal, add, integer } = builder();
  const CLASSES = 12;
  const PROPERTIES: readonly (readonly [string, string])[] = [
    ['name', 'string'],
    ['code', 'string'],
    ['count', 'integer'],
    ['flag', 'boolean'],
    ['date', 'date'],
    ['time', 'dateTime'],
  ];
  for (const [shape, path] of [
    ['Ref', 'name'],
    ['HasCode', 'code'],
    ['HasUri', 'uri'],
  ] as const) {
    add(shape, SH + 'property', iri(`${shape}/${path}`));
    add(`${shape}/${path}`, SH + 'path', iri(path));
    add(`${shape}/${path}`, SH + 'minCount', integer(1));
  }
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
  const resources = Math.floor((size - triples.length) / 8);
  const perClass = Math.ceil(resources / CLASSES);
  for (let r = 0; r < resources; r++) {
    const k = r % CLASSES,
      i = Math.floor(r / CLASSES);
    const resource = `r${k}/${i}`;
    add(resource, RDF_TYPE, iri(`C${k}`));
    add(resource, 'name', integer(r));
    add(resource, 'count', literal(`n${r}`, 'string'));
    add(resource, 'flag', literal(r % 2 ? 'true' : 'false', 'boolean'));
    add(resource, 'date', literal('2026-12-23T10:00:00Z', 'dateTime'));
    add(resource, 'time', literal('2026-12-23T10:00:00Z', 'dateTime'));
    add(resource, 'description', literal(`About resource ${r}`, 'string'));
    add(resource, 'link', iri(`r${k}/${Math.min(i + 1, perClass - 2)}`));
  }
  return triples;
}

describe('the default bound on the results of one validation', () => {
  // 218,351 results at the default triple limit: the default leaves them with a margin of 1.8, and
  // a bound of 200,000 does not. The time limit is raised, so that a loaded machine answers by the
  // bound and not by the time.
  it('leaves a store of the default triple limit in which every resource violates five constraints untouched', async () => {
    const triples = violatingStore(testConfig().SHACL_MAX_DATA_TRIPLES);
    expect(triples.length).toBeGreaterThan(249_000);
    expect(triples.length).toBeLessThanOrEqual(250_000);
    const env = { SHACL_MUTATION_TIMEOUT_MS: '120000' };
    const report = await service(env).validate(triples);
    expect(report).toMatchObject({ valid: false, truncated: true });
    expect(new Set(report.errors.map((error) => error.code))).toEqual(
      new Set(['DatatypeMismatch', 'ClassMismatch', 'OrViolation']),
    );
    await expect(
      service({ ...env, SHACL_MAX_HELD_RESULTS: '200000' }).validate(triples),
    ).rejects.toMatchObject(WORK_LIMIT);
  }, 300_000);

  // 10,000 resources with four literal values each, under 25 shapes: a million results of about
  // 1.5 KiB each, more than the default heap of 1,024 MiB holds; without the bound the worker ran
  // out of it after about 12 s, and HD answered 503 ValidationResourceLimit with a new worker. At
  // the default the validation ends after about 6 s, with its 400,000 results in about 590 MiB.
  it('ends a validation of a million results at the default bound, within the default heap', async () => {
    const validator = service({ SHACL_MUTATION_TIMEOUT_MS: '120000' });
    await validator.validate(parse('ex:Warm sh:targetNode ex:warm.'));
    const worker = workerOf(validator);
    await expect(validator.validate(literalValues(10_000, 4, 25))).rejects.toMatchObject(
      WORK_LIMIT,
    );
    expect(workerOf(validator)).toBe(worker);
  }, 150_000);
});

// The worker counts the results in the engine's Context.prototype.result, the one place where the
// engine makes a result (lib/Context.js; report-contract.spec.ts pins that file). An update of the
// engine that makes a result elsewhere has to be looked at again.
describe('the count of the results that the engine makes', () => {
  it('wraps the one method of the engine that makes a result', () => {
    const root = join(process.cwd(), 'node_modules/shacl-engine');
    const files = [
      ...readdirSync(root).filter((file) => file.endsWith('.js')),
      ...readdirSync(join(root, 'lib'), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.js'))
        .map((file) => join('lib', file)),
    ];
    const making = files.filter((file) =>
      readFileSync(join(root, file), 'utf8').includes('new Result('),
    );
    expect(making).toEqual(['lib/Context.js']);
    const context = readFileSync(join(root, 'lib/Context.js'), 'utf8');
    expect(context).toContain('  result (args) {\n    const result = new Result({');
    // The result of a constraint that holds is made only for debug, which the worker does not set,
    // so the results that the constraint hands over are dropped and given back.
    expect(context).toContain(
      '  test (success, constraintComponent, args) {\n    if (success) {\n      this.debug(constraintComponent, args)',
    );
  });
});
