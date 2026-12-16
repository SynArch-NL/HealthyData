import { BadRequestException } from '@nestjs/common';

import type { ShapeValidationResult } from './validation.types';

export class ValidationFailedException extends BadRequestException {
  constructor(result: ShapeValidationResult) {
    super({
      message: 'SHACL validation failed',
      errors: result.errors,
      appliedShapeIds: result.appliedShapeIds,
      ...(result.truncated ? { truncated: true } : {}),
    });
  }
}
