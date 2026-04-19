import { Module } from '@nestjs/common';

import { DatabaseModule } from '../infrastructure/db/database.module';
import { OneDbTypedValuesModule } from '../infrastructure/onedb-values/onedb-typed-values.module';
import {
  EmptyShapeDefinitionProvider,
  SHAPE_DEFINITION_PROVIDER,
} from './shacl/shape-definition.provider';
import { ShapeRepository } from './shacl/shape.repository';
import { ShapeResolutionService } from './shacl/shape-resolution.service';
import { SubjectShapeValidationService } from './shacl/subject-shape-validation.service';
import { ValidationService } from './shacl/validation.service';

@Module({
  imports: [DatabaseModule, OneDbTypedValuesModule],
  providers: [
    ValidationService,
    ShapeRepository,
    ShapeResolutionService,
    SubjectShapeValidationService,
    EmptyShapeDefinitionProvider,
    {
      provide: SHAPE_DEFINITION_PROVIDER,
      useExisting: EmptyShapeDefinitionProvider,
    },
  ],
  exports: [
    ValidationService,
    ShapeRepository,
    ShapeResolutionService,
    SubjectShapeValidationService,
    SHAPE_DEFINITION_PROVIDER,
  ],
})
export class ValidationModule {}
