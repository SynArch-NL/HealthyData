import { Injectable } from '@nestjs/common';

import type { ShapeDefinition, ShapePropertyDefinition } from './shape-definition';
import { RDF_TYPE_PREDICATE_URI } from './shacl.constants';
import type {
  ShapeValidationError,
  ShapeValidationResult,
  SubjectValidationGraph,
  ValidationGraphTriple,
  ValidationServiceOptions,
} from './validation.types';

@Injectable()
export class ValidationService {
  async validateSubjectGraph(
    graph: SubjectValidationGraph,
    shape: ShapeDefinition,
    options: ValidationServiceOptions = {},
  ): Promise<ShapeValidationResult> {
    const errors: ShapeValidationError[] = [];
    const subjectIri = typeof graph.subject.rawValue === 'string' ? graph.subject.rawValue : graph.subject.valueListId;

    if (!subjectHasTargetClass(graph, shape.targetClass)) {
      errors.push({
        code: 'TargetClassMismatch',
        shapeId: shape.id,
        subject: subjectIri,
        message: `Subject ${subjectIri} does not match sh:targetClass ${shape.targetClass}`,
      });
    }

    for (const property of shape.properties) {
      const matches = graph.triples.filter((triple) => matchesPath(triple, property.path));
      appendCountErrors(errors, shape.id, subjectIri, property, matches.length);

      for (const triple of matches) {
        appendDatatypeError(errors, shape.id, subjectIri, property, triple);
        await appendClassError(errors, shape.id, subjectIri, property, triple, options);
      }
    }

    return {
      valid: errors.length === 0,
      appliedShapeIds: [shape.id],
      errors,
    };
  }

  async validateSubjectGraphAgainstShapes(
    graph: SubjectValidationGraph,
    shapes: readonly ShapeDefinition[],
    options: ValidationServiceOptions = {},
  ): Promise<ShapeValidationResult> {
    const aggregatedErrors: ShapeValidationError[] = [];
    const appliedShapeIds: string[] = [];

    for (const shape of shapes) {
      const result = await this.validateSubjectGraph(graph, shape, options);
      appliedShapeIds.push(...result.appliedShapeIds);
      aggregatedErrors.push(...result.errors);
    }

    return {
      valid: aggregatedErrors.length === 0,
      appliedShapeIds,
      errors: aggregatedErrors,
    };
  }
}

function subjectHasTargetClass(graph: SubjectValidationGraph, targetClass: string): boolean {
  return graph.triples.some(
    (triple) =>
      triple.predicate.rdfTermType === 'iri' &&
      triple.predicate.rawValue === RDF_TYPE_PREDICATE_URI &&
      triple.object.rdfTermType === 'iri' &&
      triple.object.rawValue === targetClass,
  );
}

function matchesPath(triple: ValidationGraphTriple, path: string): boolean {
  return triple.predicate.rdfTermType === 'iri' && triple.predicate.rawValue === path;
}

function appendCountErrors(
  errors: ShapeValidationError[],
  shapeId: string,
  subject: string,
  property: ShapePropertyDefinition,
  actualCount: number,
): void {
  if (property.minCount !== undefined && actualCount < property.minCount) {
    errors.push({
      code: 'MinCountViolation',
      shapeId,
      subject,
      path: property.path,
      actualCount,
      message: `Property ${property.path} requires at least ${property.minCount} value(s), but found ${actualCount}`,
    });
  }

  if (property.maxCount !== undefined && actualCount > property.maxCount) {
    errors.push({
      code: 'MaxCountViolation',
      shapeId,
      subject,
      path: property.path,
      actualCount,
      message: `Property ${property.path} allows at most ${property.maxCount} value(s), but found ${actualCount}`,
    });
  }
}

function appendDatatypeError(
  errors: ShapeValidationError[],
  shapeId: string,
  subject: string,
  property: ShapePropertyDefinition,
  triple: ValidationGraphTriple,
): void {
  if (!property.datatype) {
    return;
  }

  const actualDatatype = triple.object.rdfTermType === 'literal' ? triple.object.rdfDatatype : undefined;

  if (triple.object.rdfTermType === 'literal' && actualDatatype === property.datatype) {
    return;
  }

  errors.push({
    code: 'DatatypeMismatch',
    shapeId,
    subject,
    path: property.path,
    expectedDatatype: property.datatype,
    ...(actualDatatype ? { actualDatatype } : {}),
    message: `Property ${property.path} expects datatype ${property.datatype}, but found ${actualDatatype ?? triple.object.rdfTermType}`,
  });
}

async function appendClassError(
  errors: ShapeValidationError[],
  shapeId: string,
  subject: string,
  property: ShapePropertyDefinition,
  triple: ValidationGraphTriple,
  options: ValidationServiceOptions,
): Promise<void> {
  if (!property.class) {
    return;
  }

  if (triple.object.rdfTermType !== 'iri' || !options.hasResourceClass) {
    errors.push({
      code: 'ClassMismatch',
      shapeId,
      subject,
      path: property.path,
      expectedClass: property.class,
      message: `Property ${property.path} expects an IRI resource with class ${property.class}`,
    });
    return;
  }

  const hasExpectedClass = await options.hasResourceClass(triple.objectValueListId, property.class);

  if (hasExpectedClass) {
    return;
  }

  errors.push({
    code: 'ClassMismatch',
    shapeId,
    subject,
    path: property.path,
    expectedClass: property.class,
    message: `Property ${property.path} expects object resources of class ${property.class}`,
  });
}
