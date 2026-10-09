import { describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import { ShapeRepository } from '../../src/validation/shacl/shape.repository';
import type { ShapeDefinitionProvider } from '../../src/validation/shacl/shape-definition.provider';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import type { ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';

describe('ShapeRepository', () => {
  it('materializes a pragmatic SHACL subset from triples plus code-backed shapes', async () => {
    const repository = new ShapeRepository(
      {
        getShapeDefinitions: async () => [
          {
            id: 'https://example.org/shapes/CodeOnlyShape',
            targetClass: 'https://example.org/CodeOnly',
            properties: [],
            source: 'code',
          },
        ],
      } satisfies ShapeDefinitionProvider,
      {
        query: async (sql: string, params?: readonly unknown[]) => {
          if (sql.includes('WHERE "predicateId" = ANY')) {
            return {
              rows: [
                {
                  id: '1',
                  subjectId: '101',
                  predicateId: '201',
                  objectId: '301',
                },
              ],
            };
          }

          if ((params?.[0] as string[] | undefined)?.includes('101')) {
            return {
              rows: [
                {
                  id: '2',
                  subjectId: '101',
                  predicateId: '202',
                  objectId: '302',
                },
                {
                  id: '3',
                  subjectId: '101',
                  predicateId: '203',
                  objectId: '401',
                },
              ],
            };
          }

          if ((params?.[0] as string[] | undefined)?.includes('401')) {
            return {
              rows: [
                {
                  id: '4',
                  subjectId: '401',
                  predicateId: '204',
                  objectId: '402',
                },
                {
                  id: '5',
                  subjectId: '401',
                  predicateId: '205',
                  objectId: '403',
                },
                {
                  id: '6',
                  subjectId: '401',
                  predicateId: '206',
                  objectId: '404',
                },
                {
                  id: '7',
                  subjectId: '401',
                  predicateId: '207',
                  objectId: '405',
                },
                {
                  id: '8',
                  subjectId: '401',
                  predicateId: '208',
                  objectId: '406',
                },
              ],
            };
          }

          return { rows: [] };
        },
      } as unknown as DatabaseService,
      {
        findMatchingValueListIds: async ({ value }: { value: string }) => {
          switch (value) {
            case 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type':
              return ['201'];
            case 'http://www.w3.org/ns/shacl#NodeShape':
              return ['301'];
            default:
              return [];
          }
        },
      } as unknown as ValueLookupService,
      {
        readValue: async (valueListId: string) => {
          const values = new Map<string, Awaited<ReturnType<ValueReadService['readValue']>>>([
            ['101', iriValue('101', 'https://example.org/shapes/ObservationShape')],
            ['201', iriValue('201', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type')],
            ['202', iriValue('202', 'http://www.w3.org/ns/shacl#targetClass')],
            ['203', iriValue('203', 'http://www.w3.org/ns/shacl#property')],
            ['204', iriValue('204', 'http://www.w3.org/ns/shacl#path')],
            ['205', iriValue('205', 'http://www.w3.org/ns/shacl#datatype')],
            ['206', iriValue('206', 'http://www.w3.org/ns/shacl#minCount')],
            ['207', iriValue('207', 'http://www.w3.org/ns/shacl#nodeKind')],
            ['208', iriValue('208', 'http://www.w3.org/ns/shacl#in')],
            ['301', iriValue('301', 'http://www.w3.org/ns/shacl#NodeShape')],
            ['302', iriValue('302', 'https://example.org/Observation')],
            ['401', iriValue('401', 'https://example.org/shapes/ObservationShape/property/status')],
            ['402', iriValue('402', 'https://example.org/hasStatus')],
            [
              '403',
              iriValue('403', 'http://www.w3.org/2001/XMLSchema#string'),
            ],
            ['404', integerValue('404', '1')],
            ['405', iriValue('405', 'http://www.w3.org/ns/shacl#Literal')],
            ['406', stringValue('406', 'final')],
          ]);

          const value = values.get(valueListId);

          if (!value) {
            throw new Error(`Unexpected valueListId ${valueListId}`);
          }

          return value;
        },
      } as unknown as ValueReadService,
    );

    const result = await repository.getShapeDefinitions();

    expect(result).toEqual([
      {
        id: 'https://example.org/shapes/CodeOnlyShape',
        targetClass: 'https://example.org/CodeOnly',
        properties: [],
        source: 'code',
      },
      {
        id: 'https://example.org/shapes/ObservationShape',
        targetClass: 'https://example.org/Observation',
        properties: [
          {
            path: 'https://example.org/hasStatus',
            datatype: 'xsd:string',
            nodeKind: 'sh:Literal',
            in: [
              {
                rdfTermType: 'literal',
                rawValue: 'final',
                rdfDatatype: 'xsd:string',
              },
            ],
            minCount: 1,
          },
        ],
        source: 'triples',
      },
    ]);
  });
});

function iriValue(valueListId: string, rawValue: string) {
  return {
    valueListId,
    dataTypeId: 11,
    dataType: 'dtString' as const,
    rawValue,
  };
}

function integerValue(valueListId: string, rawValue: string) {
  return {
    valueListId,
    dataTypeId: 5,
    dataType: 'dtInteger' as const,
    rawValue,
  };
}

function stringValue(valueListId: string, rawValue: string) {
  return {
    valueListId,
    dataTypeId: 11,
    dataType: 'dtString' as const,
    rawValue,
  };
}
