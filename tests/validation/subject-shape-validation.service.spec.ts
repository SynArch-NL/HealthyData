import { describe, expect, it, vi } from 'vitest';

import { SubjectShapeValidationService } from '../../src/validation/shacl/subject-shape-validation.service';
import type { ShapeResolutionService } from '../../src/validation/shacl/shape-resolution.service';
import type { SubjectGraphRepository } from '../../src/validation/shacl/subject-graph.repository';
import type { ValidationService } from '../../src/validation/shacl/validation.service';
import { ValidationFailedException } from '../../src/validation/shacl/validation.exception';

describe('SubjectShapeValidationService', () => {
  it('delegates subject graph access to the repository contract and validates against resolved shapes', async () => {
    const subjectGraphRepository = {
      readSubjectGraph: vi.fn().mockResolvedValue(createGraph()),
      hasResourceClass: vi.fn().mockResolvedValue(true),
    } satisfies SubjectGraphRepository;
    const shapeResolutionService = {
      findDefinitionsForSubjectGraph: vi.fn().mockResolvedValue([
        {
          id: 'ObservationShape',
          targetClass: 'https://example.org/Observation',
          properties: [],
          source: 'code',
        },
      ]),
      findDefinitionsForTargetClass: vi.fn(),
    } as unknown as ShapeResolutionService;
    const validationService = {
      validateSubjectGraphAgainstShapes: vi.fn().mockResolvedValue({
        valid: true,
        appliedShapeIds: ['ObservationShape'],
        errors: [],
      }),
      validateSubjectGraph: vi.fn(),
    } as unknown as ValidationService;

    const service = new SubjectShapeValidationService(
      subjectGraphRepository,
      shapeResolutionService,
      validationService,
    );

    await expect(service.validateSubjectAgainstResolvedShapes('101')).resolves.toEqual({
      valid: true,
      appliedShapeIds: ['ObservationShape'],
      errors: [],
    });

    expect(subjectGraphRepository.readSubjectGraph).toHaveBeenCalledWith('101', undefined);
    expect(validationService.validateSubjectGraphAgainstShapes).toHaveBeenCalledOnce();
  });

  it('throws ValidationFailedException when relevant shapes fail', async () => {
    const service = new SubjectShapeValidationService(
      {
        readSubjectGraph: vi.fn().mockResolvedValue(createGraph()),
        hasResourceClass: vi.fn().mockResolvedValue(false),
      } satisfies SubjectGraphRepository,
      {
        findDefinitionsForSubjectGraph: vi.fn().mockResolvedValue([
          {
            id: 'ObservationShape',
            targetClass: 'https://example.org/Observation',
            properties: [],
            source: 'code',
          },
        ]),
        findDefinitionsForTargetClass: vi.fn(),
      } as unknown as ShapeResolutionService,
      {
        validateSubjectGraphAgainstShapes: vi.fn().mockResolvedValue({
          valid: false,
          appliedShapeIds: ['ObservationShape'],
          errors: [
            {
              code: 'DatatypeMismatch',
              shapeId: 'ObservationShape',
              subject: 'https://example.org/Observation/1',
              path: 'https://example.org/hasStatus',
              message: 'invalid',
            },
          ],
        }),
        validateSubjectGraph: vi.fn(),
      } as unknown as ValidationService,
    );

    await expect(service.assertRelevantShapesForSubject('101')).rejects.toBeInstanceOf(
      ValidationFailedException,
    );
  });
});

function createGraph() {
  return {
    subjectValueListId: '101',
    subject: {
      valueListId: '101',
      dataTypeId: 11,
      dataType: 'dtString' as const,
      rawValue: 'https://example.org/Observation/1',
      rdfTermType: 'iri' as const,
    },
    triples: [],
  };
}
