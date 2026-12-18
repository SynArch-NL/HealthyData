import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { QueryExecutor } from '../../src/infrastructure/db/database.service';
import type { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import type { ShapeDefinition } from '../../src/validation/shacl/shape-definition';
import type { SubjectGraphRepository } from '../../src/validation/shacl/subject-graph.repository';
import { SubjectShapeValidationService } from '../../src/validation/shacl/subject-shape-validation.service';
import type {
  ShapeValidationResult,
  SubjectValidationGraph,
} from '../../src/validation/shacl/validation.types';

const SUBJECT = 'https://example.org/Observation/1';
const graph: SubjectValidationGraph = {
  subjectValueListId: '101',
  subject: {
    valueListId: '101',
    dataTypeId: 14,
    dataType: 'dtIri',
    rawValue: SUBJECT,
    rdfTermType: 'iri',
  },
  triples: [],
};
const shape: ShapeDefinition = {
  id: 'https://example.org/ObservationShape',
  targetClass: 'https://example.org/Observation',
  properties: [],
};
const verdict: ShapeValidationResult = { valid: true, appliedShapeIds: [shape.id], errors: [] };

/** The service over a validator that records the order of the lock, the reads and the validation. */
function setup() {
  const events: string[] = [];
  const locked = {} as QueryExecutor;
  const name = (executor?: QueryExecutor) =>
    executor === locked ? 'under the lock' : 'before the lock';
  const readSubjectGraph = vi.fn<SubjectGraphRepository['readSubjectGraph']>(
    async (_id, executor) => {
      events.push(`read ${name(executor)}`);
      return graph;
    },
  );
  const core = {
    underValidationLock: async <T>(audit: (executor: QueryExecutor) => Promise<T>) => {
      events.push('lock');
      return audit(locked);
    },
    explicit: vi.fn<CoreValidationService['explicit']>(async (_subject, _shape, executor) => {
      events.push(`validate ${name(executor)}`);
      return verdict;
    }),
    resolved: vi.fn<CoreValidationService['resolved']>(async (_subject, executor) => {
      events.push(`validate ${name(executor)}`);
      return verdict;
    }),
  };
  const service = new SubjectShapeValidationService(
    { readSubjectGraph },
    core as unknown as CoreValidationService,
  );
  return { service, core, events, locked, readSubjectGraph };
}

describe('SubjectShapeValidationService', () => {
  it.each([
    [
      'an explicit shape',
      (service: SubjectShapeValidationService) => service.validateSubjectAgainstShape('101', shape),
    ],
    [
      'the stored shapes',
      (service: SubjectShapeValidationService) =>
        service.validateSubjectAgainstResolvedShapes('101'),
    ],
  ])(
    'reads the subject and validates it against %s under the validation lock',
    async (_shapes, validate) => {
      const { service, events } = setup();

      await expect(validate(service)).resolves.toEqual(verdict);
      expect(events).toEqual([
        'read before the lock',
        'lock',
        'read under the lock',
        'validate under the lock',
      ]);
    },
  );

  it('takes the verdict on the IRI of the subject from the validator', async () => {
    const { service, core, locked } = setup();

    await service.validateSubjectAgainstShape('101', shape);
    expect(core.explicit).toHaveBeenCalledWith(SUBJECT, shape, locked);
    await service.validateSubjectAgainstResolvedShapes('101');
    expect(core.resolved).toHaveBeenCalledWith(SUBJECT, locked);
  });

  it('answers 404 for an unknown subject without waiting for the lock', async () => {
    const { service, events, readSubjectGraph } = setup();
    readSubjectGraph.mockRejectedValue(new NotFoundException());

    await expect(service.validateSubjectAgainstResolvedShapes('7')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.validateSubjectAgainstShape('7', shape)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(events).toEqual([]);
  });
});
