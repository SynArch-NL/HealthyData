import { Parser, type Term as N3Term } from 'n3';
import { afterAll, describe, expect, it } from 'vitest';

import type { CoreTerm, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { type ConformingShapes, validateEachVisit } from '../../src/validation/shacl/worker/engine';
import type { WorkerRequest, WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import { conforming, validate } from '../../src/validation/shacl/worker/validate';

// Within one validation the worker remembers that a shape conforms at a node, and does not validate
// it there again (#312). Its reports must be those of a worker that remembers nothing, which
// validates a shape wherever a validation reaches it, as SHACL Core defines it (#102).

const EX = 'https://conforming-shapes.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function parse(turtle: string, firstId = 1): CoreTriple[] {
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
    id: String(firstId + index),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

let visits = 0;
const NOTHING: ConformingShapes = { has: () => false, add: () => {} };
/** The worker's validation in this process, with its memory or without, and the visits it made. */
async function run(request: WorkerRequest, memory: ConformingShapes) {
  visits = 0;
  validateEachVisit(() => (visits += 1), memory);
  let response: WorkerResponse | undefined;
  await validate(request, (answer) => (response = answer));
  return { response: response!, visits };
}
afterAll(() => validateEachVisit(() => {}, conforming));

const request = (triples: CoreTriple[], rest: Partial<WorkerRequest> = {}): WorkerRequest => ({
  triples,
  explicitShapes: undefined,
  subject: undefined,
  inspect: false,
  focus: undefined,
  maxResults: 1000,
  maxPathEdges: Number.MAX_SAFE_INTEGER,
  maxShapeVisits: Number.MAX_SAFE_INTEGER,
  maxHeldResults: Number.MAX_SAFE_INTEGER,
  ...rest,
});

/** A deterministic random source (mulberry32), so that a failing case can be run again. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'];
const PATHS = ['ex:p', 'ex:p', 'ex:r', 'ex:q', '[sh:inversePath ex:p]', '(ex:p ex:r)'];
const REPEATED = ['[sh:zeroOrMorePath ex:r]', '[sh:oneOrMorePath ex:p]'];
const NESTING = ['node', 'property', 'and', 'or', 'xone', 'not', 'qualifiedValueShape'] as const;

/**
 * Shapes ex:S0 to ex:S8, each a node shape or a property shape, that nest shapes of a higher number:
 * so a shape is reached along several routes, and one with a target is a root and nested. The first
 * has a target, and nests others.
 */
function randomShapes(next: () => number): string {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const COUNT = 9;
  const property = Array.from({ length: COUNT }, (_, i) => i > 0 && next() < 0.5);
  let turtle = '';
  for (let i = 0; i < COUNT; i++) {
    const parts = [`a sh:${property[i] ? 'PropertyShape' : 'NodeShape'}`];
    if (property[i]) parts.push(`sh:path ${pick(next() < 0.1 ? REPEATED : PATHS)}`);
    const later = Array.from({ length: COUNT - 1 - i }, (_, k) => i + 1 + k);
    const nested = () => `ex:S${pick(later)}`;
    const wanted = i === 0 ? 2 : later.length ? Math.floor(next() * 3) : 0;
    let qualified = false;
    for (let n = 0; n < wanted; n++) {
      const parameter = pick(NESTING);
      if (parameter === 'property') {
        const properties = later.filter((k) => property[k]);
        if (properties.length) parts.push(`sh:property ex:S${pick(properties)}`);
      } else if (parameter === 'qualifiedValueShape') {
        if (!property[i] || qualified) continue;
        qualified = true;
        parts.push(
          `sh:qualifiedValueShape ${nested()}; ${pick(['sh:qualifiedMinCount 1', 'sh:qualifiedMaxCount 1', 'sh:qualifiedMinCount 2; sh:qualifiedMaxCount 2'])}`,
        );
      } else if (parameter === 'node' || parameter === 'not')
        parts.push(`sh:${parameter} ${nested()}`);
      else parts.push(`sh:${parameter} (${nested()} ${nested()})`);
    }
    if (next() < (later.length ? 0.4 : 1))
      parts.push(
        pick([
          `sh:class ex:${pick(['A', 'B'])}`,
          'sh:nodeKind sh:IRI',
          `sh:in (ex:n0 ex:n1 ex:n2 ex:n3 "x")`,
          `sh:hasValue ex:${pick(NODES)}`,
          ...(property[i]
            ? ['sh:minCount 1', 'sh:maxCount 1', 'sh:maxCount 2', 'sh:datatype xsd:string']
            : ['sh:closed true; sh:ignoredProperties (rdf:type ex:p ex:r)']),
        ]),
      );
    if (next() < 0.25) parts.push(`sh:severity sh:${pick(['Warning', 'Info'])}`);
    if (next() < 0.06) parts.push('sh:deactivated true');
    if (i === 0 || next() < 0.25)
      parts.push(
        pick(['sh:targetClass ex:A', 'sh:targetSubjectsOf ex:p', 'sh:targetObjectsOf ex:r']),
      );
    turtle += `ex:S${i} ${parts.join('; ')}. `;
  }
  return turtle;
}

/** Data in which a few nodes are the values of many, and a literal that spells the IRI of one. */
function randomData(next: () => number): string {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  return Array.from({ length: 8 + Math.floor(next() * 14) }, () => {
    const kind = next(),
      subject = `ex:${pick(NODES)}`;
    if (kind < 0.35) return `${subject} a ex:${pick(['A', 'A', 'B'])}.`;
    if (kind < 0.45) return `${subject} ex:q ${pick(['"x"', '1', 'ex:n0', `"${EX}n0"`])}.`;
    return `${subject} ex:${pick(['p', 'p', 'r'])} ex:${pick(NODES)}.`;
  }).join(' ');
}

describe('a validation that remembers where a shape conforms', () => {
  // Each set of shapes validates two datasets, so that what the worker learned of one, whose
  // compiled shapes it keeps, would show in the report of the other. The report is compared as a
  // whole: the verdicts, errors, warnings and details in their order, the applied shapes and the
  // mark of a cut report.
  it('gives the report of one that remembers nothing, for random shapes over shared nodes', async () => {
    const cases = { all: 0, invalid: 0, conforming: 0, warned: 0, cut: 0, skipping: 0 };
    const skippingWith = new Map(NESTING.map((name) => [name, 0]));
    for (let seed = 1; seed <= 1500; seed++) {
      const next = random(seed);
      const turtle = randomShapes(next),
        shapes = parse(turtle);
      for (let dataset = 1; dataset <= 2; dataset++) {
        const node = () => EX + NODES[Math.floor(next() * NODES.length)]!;
        const mode = next();
        const each = request([...shapes, ...parse(randomData(next), 1000)], {
          maxResults: next() < 0.2 ? 4 : 1000,
          ...(mode < 0.25
            ? { focus: [node(), node()].map((value) => ({ type: 'iri' as const, value })) }
            : mode < 0.35
              ? { subject: node() }
              : {}),
        });
        const reference = await run(each, NOTHING);
        const remembering = await run(each, conforming);
        const label = { seed, dataset, error: undefined };
        expect({ ...label, ...remembering.response }).toEqual({ ...label, ...reference.response });
        const result = reference.response.result!;
        cases.all += 1;
        cases.invalid += Number(!result.valid);
        cases.conforming += Number(result.conforms);
        cases.warned += Number(Boolean(result.warnings?.length));
        cases.cut += Number(Boolean(result.truncated));
        if (remembering.visits === reference.visits) continue;
        cases.skipping += 1;
        for (const name of NESTING)
          if (turtle.includes(`sh:${name} `)) skippingWith.set(name, skippingWith.get(name)! + 1);
      }
    }
    // Two thirds of the cases leave visits out, and each parameter that nests a shape is in many of
    // them; shapes fail, conform and warn, and reports are cut.
    expect(cases.all).toBe(3000);
    expect(cases.skipping).toBeGreaterThan(1800);
    for (const [name, count] of skippingWith) expect(count, name).toBeGreaterThan(600);
    expect(cases.invalid).toBeGreaterThan(1500);
    expect(cases.conforming).toBeGreaterThan(500);
    expect(cases.warned).toBeGreaterThan(500);
    expect(cases.cut).toBeGreaterThan(200);
  }, 120_000);
});
