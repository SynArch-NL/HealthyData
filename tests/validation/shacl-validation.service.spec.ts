import { describe, expect, it } from 'vitest';

import type { ShapeDefinition } from '../../src/validation/shacl/shape-definition';
import { ValidationService } from '../../src/validation/shacl/validation.service';
import type {
  SubjectValidationGraph,
  ValidationGraphTriple,
  ValidationGraphValue,
} from '../../src/validation/shacl/validation.types';

describe('ValidationService', () => {
  it('accepts a subject graph that matches the explicit SHACL MVP shape', async () => {
    const service = new ValidationService();
    const graph = createSubjectGraph([
      createTriple(
        'https://example.org/Observation/1',
        'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        iriValue('https://example.org/Observation'),
      ),
      createTriple(
        'https://example.org/Observation/1',
        'https://example.org/hasStatus',
        literalValue('final', 'xsd:string'),
      ),
      createTriple(
        'https://example.org/Observation/1',
        'https://example.org/hasPerformer',
        iriValue('https://example.org/Practitioner/1', '601'),
      ),
    ]);
    const shape: ShapeDefinition = {
      id: 'ObservationShape',
      targetClass: 'https://example.org/Observation',
      properties: [
        {
          path: 'https://example.org/hasStatus',
          nodeKind: 'sh:Literal',
          datatype: 'xsd:string',
          in: [
            {
              rdfTermType: 'literal',
              rawValue: 'draft',
              rdfDatatype: 'xsd:string',
            },
            {
              rdfTermType: 'literal',
              rawValue: 'final',
              rdfDatatype: 'xsd:string',
            },
          ],
          minCount: 1,
          maxCount: 1,
        },
        {
          path: 'https://example.org/hasPerformer',
          class: 'https://example.org/Practitioner',
          minCount: 1,
        },
      ],
      source: 'code',
    };

    await expect(
      service.validateSubjectGraph(graph, shape, {
        hasResourceClass: async (valueListId, expectedClass) =>
          valueListId === '601' && expectedClass === 'https://example.org/Practitioner',
      }),
    ).resolves.toEqual({
      valid: true,
      appliedShapeIds: ['ObservationShape'],
      errors: [],
    });
  });

  it('returns clear validation errors for datatype, class and count violations', async () => {
    const service = new ValidationService();
    const graph = createSubjectGraph([
      createTriple(
        'https://example.org/Observation/2',
        'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        iriValue('https://example.org/Observation'),
      ),
      createTriple(
        'https://example.org/Observation/2',
        'https://example.org/hasStatus',
        literalValue(false, 'xsd:boolean', 'dtBoolean', 12, '303'),
      ),
      createTriple(
        'https://example.org/Observation/2',
        'https://example.org/hasStatus',
        literalValue('review', 'xsd:string', 'dtString', 11, '304'),
      ),
      createTriple(
        'https://example.org/Observation/2',
        'https://example.org/hasPerformer',
        iriValue('https://example.org/Patient/1', '701'),
      ),
    ]);
    const shape: ShapeDefinition = {
      id: 'ObservationShape',
      targetClass: 'https://example.org/Observation',
      properties: [
        {
          path: 'https://example.org/hasStatus',
          nodeKind: 'sh:Literal',
          datatype: 'xsd:string',
          in: [
            {
              rdfTermType: 'literal',
              rawValue: 'final',
              rdfDatatype: 'xsd:string',
            },
          ],
          minCount: 1,
          maxCount: 1,
        },
        {
          path: 'https://example.org/hasCode',
          datatype: 'xsd:string',
          minCount: 1,
        },
        {
          path: 'https://example.org/hasPerformer',
          class: 'https://example.org/Practitioner',
          minCount: 1,
        },
      ],
      source: 'code',
    };

    const result = await service.validateSubjectGraph(graph, shape, {
      hasResourceClass: async () => false,
    });

    expect(result.valid).toBe(false);
    expect(result.appliedShapeIds).toEqual(['ObservationShape']);
    expect(result.errors.map((error) => error.code)).toEqual([
      'MaxCountViolation',
      'DatatypeMismatch',
      'InViolation',
      'InViolation',
      'MinCountViolation',
      'ClassMismatch',
    ]);
    expect(result.errors.map((error) => error.message)).toEqual([
      'Property https://example.org/hasStatus allows at most 1 value(s), but found 2',
      'Property https://example.org/hasStatus expects datatype xsd:string, but found xsd:boolean',
      'Property https://example.org/hasStatus expects one of "final", but found false',
      'Property https://example.org/hasStatus expects one of "final", but found "review"',
      'Property https://example.org/hasCode requires at least 1 value(s), but found 0',
      'Property https://example.org/hasPerformer expects object resources of class https://example.org/Practitioner',
    ]);
  });

  it('reports nodeKind and sh:in mismatches for incompatible object terms', async () => {
    const service = new ValidationService();
    const graph = createSubjectGraph([
      createTriple(
        'https://example.org/Observation/4',
        'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        iriValue('https://example.org/Observation'),
      ),
      createTriple(
        'https://example.org/Observation/4',
        'https://example.org/hasStatus',
        iriValue('https://example.org/status/final', '777'),
      ),
    ]);

    const result = await service.validateSubjectGraph(graph, {
      id: 'ObservationShape',
      targetClass: 'https://example.org/Observation',
      properties: [
        {
          path: 'https://example.org/hasStatus',
          nodeKind: 'sh:Literal',
          in: [
            {
              rdfTermType: 'literal',
              rawValue: 'final',
              rdfDatatype: 'xsd:string',
            },
          ],
        },
      ],
      source: 'code',
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        code: 'NodeKindMismatch',
        shapeId: 'ObservationShape',
        subject: 'https://example.org/Observation/4',
        path: 'https://example.org/hasStatus',
        expectedNodeKind: 'sh:Literal',
        actualNodeKind: 'iri',
        message: 'Property https://example.org/hasStatus expects node kind sh:Literal, but found iri',
      },
      {
        code: 'InViolation',
        shapeId: 'ObservationShape',
        subject: 'https://example.org/Observation/4',
        path: 'https://example.org/hasStatus',
        message:
          'Property https://example.org/hasStatus expects one of "final", but found <https://example.org/status/final>',
      },
    ]);
  });

  it('reports targetClass mismatches for explicit shape application', async () => {
    const service = new ValidationService();
    const graph = createSubjectGraph([
      createTriple(
        'https://example.org/Observation/3',
        'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        iriValue('https://example.org/Observation'),
      ),
    ]);

    const result = await service.validateSubjectGraph(graph, {
      id: 'EncounterShape',
      targetClass: 'https://example.org/Encounter',
      properties: [],
      source: 'code',
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        code: 'TargetClassMismatch',
        shapeId: 'EncounterShape',
        subject: 'https://example.org/Observation/3',
        message:
          'Subject https://example.org/Observation/3 does not match sh:targetClass https://example.org/Encounter',
      },
    ]);
  });

  it('matches sh:in values on their language', async () => {
    const service = new ValidationService();
    const subject = 'https://example.org/Concept/1';
    const shape: ShapeDefinition = {
      id: 'LabelShape',
      targetClass: 'https://example.org/Concept',
      properties: [
        {
          path: 'http://www.w3.org/2000/01/rdf-schema#label',
          in: [{ rdfTermType: 'literal', rawValue: 'Alert', rdfDatatype: 'rdf:langString', language: 'nl' }],
        },
      ],
    };
    const validate = (label: ValidationGraphValue) => service.validateSubjectGraph(createSubjectGraph([
      createTriple(subject, 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', iriValue('https://example.org/Concept')),
      createTriple(subject, 'http://www.w3.org/2000/01/rdf-schema#label', label),
    ]), shape);

    await expect(validate({ ...literalValue('Alert', 'rdf:langString'), language: 'nl' })).resolves.toMatchObject({ valid: true });
    await expect(validate({ ...literalValue('Alert', 'rdf:langString'), language: 'en' })).resolves.toMatchObject({
      valid: false,
      errors: [{ code: 'InViolation', message: expect.stringContaining('expects one of "Alert"@nl, but found "Alert"@en') }],
    });
    await expect(validate(literalValue('Alert', 'xsd:string'))).resolves.toMatchObject({ valid: false });
  });
});

function createSubjectGraph(triples: ValidationGraphTriple[]): SubjectValidationGraph {
  return {
    subjectValueListId: '101',
    subject: iriValue(triples[0]?.subject.rawValue as string, '101'),
    triples,
  };
}

function createTriple(
  subjectIri: string,
  predicateIri: string,
  object: ValidationGraphValue,
): ValidationGraphTriple {
  return {
    tripleId: `${Math.floor(Math.random() * 100000)}`,
    subjectValueListId: '101',
    predicateValueListId: '201',
    objectValueListId: object.valueListId,
    subject: iriValue(subjectIri, '101'),
    predicate: iriValue(predicateIri, '201'),
    object,
  };
}

function iriValue(value: string, valueListId = '999'): ValidationGraphValue {
  return {
    valueListId,
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: value,
    rdfTermType: 'iri',
  };
}

function literalValue(
  value: string | boolean,
  datatype: ValidationGraphValue['rdfDatatype'],
  dataType: ValidationGraphValue['dataType'] = 'dtString',
  dataTypeId = 11,
  valueListId = '888',
): ValidationGraphValue {
  return {
    valueListId,
    dataTypeId,
    dataType,
    rawValue: value,
    rdfTermType: 'literal',
    ...(datatype ? { rdfDatatype: datatype } : {}),
  };
}
