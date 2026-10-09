import { describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import { OneDbSubjectGraphRepository } from '../../src/validation/shacl/onedb-subject-graph.repository';
import type { ValueLookupService } from '../../src/infrastructure/onedb-values/value-lookup.service';
import type { ValueReadService } from '../../src/infrastructure/onedb-values/value-read.service';

describe('OneDbSubjectGraphRepository', () => {
  it('reads a subject graph through the generic repository contract', async () => {
    const repository = new OneDbSubjectGraphRepository(
      {
        query: async (sql: string, params?: readonly unknown[]) => {
          if ((params?.[0] as string) === '101') {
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

          if (sql.includes('LIMIT 1')) {
            return { rows: [] };
          }

          return { rows: [] };
        },
      } as unknown as DatabaseService,
      {
        readValue: async (valueListId: string) => {
          const values = new Map<string, Awaited<ReturnType<ValueReadService['readValue']>>>([
            ['101', iriValue('101', 'https://example.org/Observation/1')],
            ['201', iriValue('201', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type')],
            ['301', iriValue('301', 'https://example.org/Observation')],
          ]);

          const value = values.get(valueListId);

          if (!value) {
            throw new Error(`Unexpected valueListId ${valueListId}`);
          }

          return value;
        },
      } as unknown as ValueReadService,
      {
        findMatchingValueListIds: async () => [],
      } as unknown as ValueLookupService,
    );

    await expect(repository.readSubjectGraph('101')).resolves.toEqual({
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
          predicateValueListId: '201',
          objectValueListId: '301',
          subject: {
            valueListId: '101',
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'https://example.org/Observation/1',
            rdfTermType: 'iri',
          },
          predicate: {
            valueListId: '201',
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
            rdfTermType: 'iri',
          },
          object: {
            valueListId: '301',
            dataTypeId: 11,
            dataType: 'dtString',
            rawValue: 'https://example.org/Observation',
            rdfTermType: 'iri',
          },
        },
      ],
    });
  });

  it('checks class membership through Triples without exposing SQL to the validation service', async () => {
    const executedParams: unknown[][] = [];
    const repository = new OneDbSubjectGraphRepository(
      {
        query: async (sql: string, params?: readonly unknown[]) => {
          if (sql.includes('SELECT 1 AS "present"')) {
            executedParams.push([...(params ?? [])]);

            return {
              rows: [{ present: 1 }],
              rowCount: 1,
            };
          }

          return { rows: [] };
        },
      } as unknown as DatabaseService,
      {} as ValueReadService,
      {
        findMatchingValueListIds: async ({ value }: { value: string }) => {
          if (value === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type') {
            return ['201'];
          }

          if (value === 'https://example.org/Observation') {
            return ['301'];
          }

          return [];
        },
      } as unknown as ValueLookupService,
    );

    await expect(
      repository.hasResourceClass('101', 'https://example.org/Observation'),
    ).resolves.toBe(true);

    expect(executedParams).toEqual([['101', ['201'], ['301']]]);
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
