import { describe, expect, it } from 'vitest';

import { ShapeResolutionService } from '../../src/validation/shacl/shape-resolution.service';
import type { ShapeRepository } from '../../src/validation/shacl/shape.repository';
import type { SubjectValidationGraph } from '../../src/validation/shacl/validation.types';

describe('ShapeResolutionService', () => {
  it('finds definitions for a targetClass and for a subject graph with rdf:type triples', async () => {
    const service = new ShapeResolutionService({
      getShapeDefinitions: async () => [
        {
          id: 'ObservationShape',
          targetClass: 'https://example.org/Observation',
          properties: [],
          source: 'code',
        },
        {
          id: 'EncounterShape',
          targetClass: 'https://example.org/Encounter',
          properties: [],
          source: 'code',
        },
      ],
      findDefinitionsForTargetClass: async (targetClass: string) =>
        targetClass === 'https://example.org/Observation'
          ? [
              {
                id: 'ObservationShape',
                targetClass: 'https://example.org/Observation',
                properties: [],
                source: 'code',
              },
            ]
          : [],
    } as unknown as ShapeRepository);

    await expect(
      service.findDefinitionsForTargetClass('https://example.org/Observation'),
    ).resolves.toEqual([
      {
        id: 'ObservationShape',
        targetClass: 'https://example.org/Observation',
        properties: [],
        source: 'code',
      },
    ]);

    await expect(service.findDefinitionsForSubjectGraph(createSubjectGraph())).resolves.toEqual([
      {
        id: 'ObservationShape',
        targetClass: 'https://example.org/Observation',
        properties: [],
        source: 'code',
      },
    ]);
  });
});

function createSubjectGraph(): SubjectValidationGraph {
  return {
    subjectValueListId: '101',
    subject: {
      valueListId: '101',
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'https://example.org/Observation/1',
      rdfTermType: 'iri',
    },
    triples: [
      {
        tripleId: '1',
        subjectValueListId: '101',
        predicateValueListId: '102',
        objectValueListId: '103',
        subject: {
          valueListId: '101',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Observation/1',
          rdfTermType: 'iri',
        },
        predicate: {
          valueListId: '102',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
          rdfTermType: 'iri',
        },
        object: {
          valueListId: '103',
          dataTypeId: 11,
          dataType: 'dtString',
          rawValue: 'https://example.org/Observation',
          rdfTermType: 'iri',
        },
      },
    ],
  };
}
