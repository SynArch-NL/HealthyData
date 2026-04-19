import { Inject, Injectable } from '@nestjs/common';

import type { ShapeDefinition } from './shape-definition';
import { SHAPE_DEFINITION_PROVIDER, type ShapeDefinitionProvider } from './shape-definition.provider';
import { RDF_TYPE_PREDICATE_URI } from './shacl.constants';
import type { SubjectValidationGraph } from './validation.types';

@Injectable()
export class ShapeResolutionService {
  constructor(
    @Inject(SHAPE_DEFINITION_PROVIDER)
    private readonly shapeDefinitionProvider: ShapeDefinitionProvider,
  ) {}

  async findDefinitionsForTargetClass(targetClass: string): Promise<ShapeDefinition[]> {
    const definitions = await this.shapeDefinitionProvider.getShapeDefinitions();

    return definitions.filter((definition) => definition.targetClass === targetClass);
  }

  async findDefinitionsForSubjectGraph(graph: SubjectValidationGraph): Promise<ShapeDefinition[]> {
    const subjectClasses = getSubjectClassIris(graph);

    if (subjectClasses.length === 0) {
      return [];
    }

    const definitions = await this.shapeDefinitionProvider.getShapeDefinitions();

    return definitions.filter((definition) => subjectClasses.includes(definition.targetClass));
  }
}

export function getSubjectClassIris(graph: SubjectValidationGraph): string[] {
  const classSet = new Set<string>();

  for (const triple of graph.triples) {
    if (
      triple.predicate.rdfTermType === 'iri' &&
      triple.predicate.rawValue === RDF_TYPE_PREDICATE_URI &&
      triple.object.rdfTermType === 'iri' &&
      typeof triple.object.rawValue === 'string'
    ) {
      classSet.add(triple.object.rawValue);
    }
  }

  return [...classSet];
}
