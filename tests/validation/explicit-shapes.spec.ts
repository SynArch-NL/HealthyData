import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import type {
  ShapeDefinition,
  ShapePropertyDefinition,
} from '../../src/validation/shacl/shape-definition';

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
  parseEnv({
    DB_HOST: 'test',
    DB_NAME: 'test',
    DB_USER: 'test',
    DB_SSL_MODE: 'disable',
    NODE_ENV: 'test',
    TLS_MODE: 'off',
    AUTH_DISABLED: 'true',
  }),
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
