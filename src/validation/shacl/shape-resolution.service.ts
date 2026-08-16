import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../../infrastructure/db/database.service';
import type { ShapeDefinition } from './shape-definition';
import { SHAPE_CATALOG, type ShapeCatalog } from './shape-catalog';
import { RDF_TYPE_PREDICATE_URI } from './shacl.constants';
import type { SubjectValidationGraph } from './validation.types';

@Injectable()
export class ShapeResolutionService {
  constructor(
    @Inject(SHAPE_CATALOG)
    private readonly shapeCatalog: ShapeCatalog,
  ) {}

  async findDefinitionsForTargetClass(
    targetClass: string,
    executor?: QueryExecutor,
  ): Promise<ShapeDefinition[]> {
    return [...(await this.shapeCatalog.findDefinitionsForTargetClass(targetClass, executor))];
  }

  async getDefinitions(executor?: QueryExecutor): Promise<readonly ShapeDefinition[]> {
    return this.shapeCatalog.getShapeDefinitions(executor);
  }

  async findDefinitionsForSubjectGraph(
    graph: SubjectValidationGraph,
    executor?: QueryExecutor,
  ): Promise<ShapeDefinition[]> {
    const subjectClasses = getSubjectClassIris(graph);

    if (subjectClasses.length === 0) {
      return [];
    }

    const definitions = await this.getDefinitions(executor);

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
