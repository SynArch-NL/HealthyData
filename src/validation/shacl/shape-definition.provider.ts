import { Injectable } from '@nestjs/common';

import type { ShapeDefinition } from './shape-definition';

export interface ShapeDefinitionProvider {
  getShapeDefinitions(): Promise<readonly ShapeDefinition[]>;
}

export const SHAPE_DEFINITION_PROVIDER = Symbol('SHAPE_DEFINITION_PROVIDER');

@Injectable()
export class EmptyShapeDefinitionProvider implements ShapeDefinitionProvider {
  async getShapeDefinitions(): Promise<readonly ShapeDefinition[]> {
    return [];
  }
}
