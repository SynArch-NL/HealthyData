import type { ShapeDefinition } from './shape-definition';

export interface ShapeCatalog {
  getShapeDefinitions(): Promise<readonly ShapeDefinition[]>;
  findDefinitionsForTargetClass(targetClass: string): Promise<readonly ShapeDefinition[]>;
}

export const SHAPE_CATALOG = Symbol('SHAPE_CATALOG');
