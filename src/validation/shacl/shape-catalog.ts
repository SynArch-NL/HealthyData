import type { QueryExecutor } from '../../infrastructure/db/database.service';
import type { ShapeDefinition } from './shape-definition';

export interface ShapeCatalog {
  getShapeDefinitions(executor?: QueryExecutor): Promise<readonly ShapeDefinition[]>;
  findDefinitionsForTargetClass(
    targetClass: string,
    executor?: QueryExecutor,
  ): Promise<readonly ShapeDefinition[]>;
}

export const SHAPE_CATALOG = Symbol('SHAPE_CATALOG');
