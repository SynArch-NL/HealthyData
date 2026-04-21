import { Module } from '@nestjs/common';

import { DatabaseModule } from '../infrastructure/db/database.module';
import { OneDbTypedValuesModule } from '../infrastructure/onedb-values/onedb-typed-values.module';
import {
  EmptyShapeDefinitionProvider,
  SHAPE_DEFINITION_PROVIDER,
} from './shacl/shape-definition.provider';
import { SHAPE_CATALOG } from './shacl/shape-catalog';
import { OneDbSubjectGraphRepository } from './shacl/onedb-subject-graph.repository';
import { ShapeRepository } from './shacl/shape.repository';
import { ShapeResolutionService } from './shacl/shape-resolution.service';
import { SUBJECT_GRAPH_REPOSITORY } from './shacl/subject-graph.repository';
import { SubjectShapeValidationService } from './shacl/subject-shape-validation.service';
import { ValidationService } from './shacl/validation.service';

@Module({
  imports: [DatabaseModule, OneDbTypedValuesModule],
  providers: [
    ValidationService,
    ShapeRepository,
    OneDbSubjectGraphRepository,
    ShapeResolutionService,
    SubjectShapeValidationService,
    EmptyShapeDefinitionProvider,
    {
      provide: SHAPE_CATALOG,
      useExisting: ShapeRepository,
    },
    {
      provide: SUBJECT_GRAPH_REPOSITORY,
      useExisting: OneDbSubjectGraphRepository,
    },
    {
      provide: SHAPE_DEFINITION_PROVIDER,
      useExisting: EmptyShapeDefinitionProvider,
    },
  ],
  exports: [
    ValidationService,
    ShapeRepository,
    OneDbSubjectGraphRepository,
    ShapeResolutionService,
    SubjectShapeValidationService,
    SHAPE_CATALOG,
    SUBJECT_GRAPH_REPOSITORY,
    SHAPE_DEFINITION_PROVIDER,
  ],
})
export class ValidationModule {}
