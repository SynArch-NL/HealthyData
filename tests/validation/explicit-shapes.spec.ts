import { afterAll, describe, expect, it, vi } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import { METADATA_NAMESPACE } from '../../src/infrastructure/onedb-triples/triple-rdf-metadata';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { RDF_FIRST, XSD_STRING } from '../../src/validation/shacl/shacl.constants';
import type {
  ShapeDefinition,
  ShapePropertyDefinition,
} from '../../src/validation/shacl/shape-definition';
import { testConfig } from '../test-config.helper';

// The legacy JSON shape of `POST /validation/subjects/:id`, as `CoreValidationService.explicit` gives it to
// the SHACL engine: each constraint of the format, and the subject as its only target.

const EX = 'https://explicit.test/';
const prefixes = `@prefix ex: <${EX}>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. `;

function parse(turtle: string): CoreTriple[] {
  const term = (value: Term): CoreTriple['object'] =>
    value.termType === 'Literal'
      ? {
          type: 'literal',
          value: value.value,
          datatype: value.datatype.value,
          ...(value.language ? { language: value.language } : {}),
        }
      : { type: 'iri', value: value.value };
  return new Parser().parse(prefixes + turtle).map((quad, index) => ({
    id: String(index + 1),
    subject: term(quad.subject),
    predicate: term(quad.predicate),
    object: term(quad.object),
  }));
}

let stored: CoreTriple[] = [];
const core = new CoreValidationService(
  { read: async () => stored } as unknown as CoreDatasetRepository,
  {} as DatabaseService,
  testConfig(),
);
afterAll(async () => core.onModuleDestroy());

const shape = (...properties: ShapePropertyDefinition[]): ShapeDefinition => ({
  id: `${EX}ObservationShape`,
  targetClass: `${EX}Observation`,
  properties,
});
const validate = async (turtle: string, definition: ShapeDefinition) => {
  stored = parse(turtle);
  return core.explicit(`${EX}o1`, definition);
};
const string = (rawValue: string) => ({
  rdfTermType: 'literal' as const,
  rawValue,
  rdfDatatype: 'xsd:string' as const,
});

describe('a legacy JSON shape', () => {
  const status: ShapePropertyDefinition = {
    path: `${EX}status`,
    nodeKind: 'sh:Literal',
    datatype: 'xsd:string',
    in: [string('draft'), string('final')],
    minCount: 1,
    maxCount: 1,
  };
  const performer: ShapePropertyDefinition = {
    path: `${EX}performer`,
    class: `${EX}Practitioner`,
    minCount: 1,
  };

  it('accepts a subject that meets every constraint', async () => {
    const result = await validate(
      'ex:o1 a ex:Observation; ex:status "final"; ex:performer ex:dr. ex:dr a ex:Practitioner.',
      shape(status, performer),
    );
    expect(result).toMatchObject({
      valid: true,
      errors: [],
      appliedShapeIds: [`${EX}ObservationShape`],
    });
  });

  it('reports the counts, the datatype, the allowed values and the class that are not met', async () => {
    const result = await validate(
      'ex:o1 a ex:Observation; ex:status true, "review"; ex:performer ex:p1. ex:p1 a ex:Patient.',
      shape(status, { path: `${EX}code`, datatype: 'xsd:string', minCount: 1 }, performer),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.map((error) => [error.path, error.code]).sort()).toEqual([
      [`${EX}code`, 'MinCountViolation'],
      [`${EX}performer`, 'ClassMismatch'],
      [`${EX}status`, 'DatatypeMismatch'],
      [`${EX}status`, 'InViolation'],
      [`${EX}status`, 'InViolation'],
      [`${EX}status`, 'MaxCountViolation'],
    ]);
    expect(result.errors.every((error) => error.subject === `${EX}o1`)).toBe(true);
  });

  it('judges the node kind and the allowed values by the term, not by its text', async () => {
    const result = await validate(
      'ex:o1 a ex:Observation; ex:status ex:final.',
      shape({ path: `${EX}status`, nodeKind: 'sh:Literal', in: [string(`${EX}final`)] }),
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'InViolation' }),
      expect.objectContaining({
        code: 'NodeKindMismatch',
        expectedNodeKind: 'sh:Literal',
        actualNodeKind: 'iri',
      }),
    ]);
  });

  it('judges a language-tagged value by its language too', async () => {
    const label = shape({
      path: `${EX}label`,
      in: [
        {
          rdfTermType: 'literal',
          rawValue: 'Alert',
          rdfDatatype: 'rdf:langString',
          language: 'nl',
        },
      ],
    });
    expect((await validate('ex:o1 a ex:Observation; ex:label "Alert"@nl.', label)).valid).toBe(
      true,
    );
    for (const other of ['"Alert"@en', '"Alert"']) {
      expect(
        (await validate(`ex:o1 a ex:Observation; ex:label ${other}.`, label)).errors,
        other,
      ).toEqual([expect.objectContaining({ code: 'InViolation' })]);
    }
  });

  it('looks at the stated class only, not at the classes above it', async () => {
    const classes =
      'ex:LabResult rdfs:subClassOf ex:Observation. ex:Surgeon rdfs:subClassOf ex:Practitioner. ';
    expect(
      (
        await validate(
          `${classes} ex:o1 a ex:LabResult; ex:performer ex:dr. ex:dr a ex:Practitioner.`,
          shape(performer),
        )
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'TargetClassMismatch' })]);
    expect(
      (
        await validate(
          `${classes} ex:o1 a ex:Observation; ex:performer ex:dr. ex:dr a ex:Surgeon.`,
          shape(performer),
        )
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'ClassMismatch' })]);
  });

  // #259: the worker reads the members of an sh:in list one at a time. Kept all at once, each of
  // grapoi's items holds the path to it from the shape, and 8,000 values on one property needed
  // more than 512 MiB of the heap; read one at a time, they need less than 192 MiB.
  it('validates 8,000 in values of one property on a worker heap of 256 MiB (#259)', async () => {
    const small = new CoreValidationService(
      { read: async () => stored } as unknown as CoreDatasetRepository,
      {} as DatabaseService,
      testConfig({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '256' }),
    );
    stored = parse('ex:o1 a ex:Observation; ex:code ex:absent.');
    const codes = Array.from({ length: 8000 }, (_, i) => ({
      rdfTermType: 'iri' as const,
      rawValue: `${EX}code/${i}`,
    }));
    try {
      const result = await small.explicit(`${EX}o1`, shape({ path: `${EX}code`, in: codes }));
      expect(result.errors.map((error) => error.code)).toEqual(['InViolation']);
    } finally {
      await small.onModuleDestroy();
    }
  }, 30_000);

  // #249: the nodes of an sh:in list are named without the shape's id, so that the id is not
  // repeated for each value. The property shapes keep their names, which the results show.
  it('names the nodes of an sh:in list without the shape id, whatever its length (#249)', async () => {
    stored = parse('ex:o1 a ex:Observation; ex:status "review"; ex:code ex:absent.');
    const code = { path: `${EX}code`, in: [{ rdfTermType: 'iri' as const, rawValue: `${EX}a` }] };
    const run = async (id: string) => {
      const spy = vi.spyOn(core, 'validate');
      try {
        const result = await core.explicit(`${EX}o1`, { ...shape(status, code), id });
        const nodes = spy.mock.calls[0]![1]!.explicitShapes!.filter(
          (triple) => triple.predicate.value === RDF_FIRST,
        ).map((triple) => triple.subject.value);
        return { result, nodes };
      } finally {
        spy.mockRestore();
      }
    };
    const short = await run(`${EX}S`);
    const long = await run(`${EX}S/`.padEnd(2048, 'x'));

    expect(short.nodes).toHaveLength(3);
    expect(long.nodes).toEqual(short.nodes);
    expect(long.nodes.filter((node) => node.includes(`${EX}S`))).toEqual([]);
    expect(long.result.errors.map((error) => [error.sourceShape, error.code]).sort()).toEqual([
      [`${EX}S/`.padEnd(2048, 'x') + '/property/0', 'InViolation'],
      [`${EX}S/`.padEnd(2048, 'x') + '/property/1', 'InViolation'],
    ]);
    expect(JSON.stringify([short.result, long.result])).not.toContain(METADATA_NAMESPACE);
  });

  it('is not applied to a subject of another class, nor to another subject of its class', async () => {
    const definition = shape({ path: `${EX}status`, minCount: 1 });
    expect((await validate('ex:o1 a ex:Encounter.', definition)).errors).toEqual([
      expect.objectContaining({
        code: 'TargetClassMismatch',
        subject: `${EX}o1`,
        expectedClass: `${EX}Observation`,
      }),
    ]);
    expect(
      (
        await validate(
          'ex:o1 a ex:Observation; ex:status "final". ex:o2 a ex:Observation.',
          definition,
        )
      ).valid,
    ).toBe(true);
  });
});

// #206: the path of a JSON shape is the predicate it names. Stored rdf:first or path-operator triples
// on that IRI would make it a node of a list or path of the shapes, so the route refuses such a path
// and names it.
describe('a legacy JSON shape whose path carries stored list or path triples', () => {
  const nodes =
    '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix sh: <http://www.w3.org/ns/shacl#>. ';
  const definition = shape({ path: `${EX}status`, minCount: 1 });

  it.each([
    ['a list', 'ex:status rdf:first ex:a; rdf:rest rdf:nil.'],
    [
      'a list of two',
      'ex:status rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest rdf:nil.',
    ],
    [
      'a list, on a predicate in use',
      'ex:status rdf:first ex:a; rdf:rest rdf:nil. ex:o2 ex:status "final".',
    ],
    ['the first of a list alone', 'ex:status rdf:first ex:a.'],
    ['a path operator', 'ex:status sh:inversePath ex:a.'],
  ])('is refused for %s, with its path named', async (_, triples) => {
    await expect(
      validate(`${nodes} ex:o1 a ex:Observation. ${triples}`, definition),
    ).rejects.toMatchObject({
      response: {
        code: 'InvalidShapesGraph',
        message: `The path ${EX}status carries stored rdf:first or path-operator triples, which make it a node of a list or path of the shapes instead of the predicate it names`,
      },
    });
  });

  it('is refused when another property than the first has it', async () => {
    await expect(
      validate(
        `${nodes} ex:o1 a ex:Observation; ex:code "c". ex:status rdf:first ex:a; rdf:rest rdf:nil.`,
        shape({ path: `${EX}code`, minCount: 1 }, { path: `${EX}status`, minCount: 1 }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph', message: expect.stringContaining(`${EX}status`) },
    });
  });

  it('leaves a subject without the target class its TargetClassMismatch', async () => {
    const result = await validate(
      `${nodes} ex:o1 a ex:Other. ex:status rdf:first ex:a; rdf:rest rdf:nil.`,
      definition,
    );
    expect(result.errors).toEqual([expect.objectContaining({ code: 'TargetClassMismatch' })]);
  });

  it('is judged as the predicate it names with rdf:rest alone, which makes no list', async () => {
    const result = await validate(
      `${nodes} ex:o1 a ex:Observation. ex:status rdf:rest rdf:nil.`,
      definition,
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'MinCountViolation', path: `${EX}status` }),
    ]);
  });

  it('is judged as the predicate it names when a list holds it as a member', async () => {
    const result = await validate(
      `${nodes} ex:o1 a ex:Observation. ex:l rdf:first ex:status; rdf:rest rdf:nil.`,
      definition,
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'MinCountViolation', path: `${EX}status` }),
    ]);
  });

  it('is judged as the predicate it names beside a literal subject of the same spelling', async () => {
    stored = [
      ...parse('ex:o1 a ex:Observation.'),
      {
        id: '100',
        subject: { type: 'literal', value: `${EX}status`, datatype: XSD_STRING },
        predicate: { type: 'iri', value: RDF_FIRST },
        object: { type: 'iri', value: `${EX}a` },
      },
    ];
    expect((await core.explicit(`${EX}o1`, definition)).errors).toEqual([
      expect.objectContaining({ code: 'MinCountViolation', path: `${EX}status` }),
    ]);
  });
});
