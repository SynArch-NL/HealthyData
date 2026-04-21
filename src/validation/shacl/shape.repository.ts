import { Inject, Injectable } from '@nestjs/common';

import { inferRdfSemanticsFromStoredValue } from '../../domain/rdf/rdf-term-semantics';
import { rdfDatatypeIriToPrefixed } from '../../domain/rdf/rdf-datatype-registry';
import { DatabaseService } from '../../infrastructure/db/database.service';
import type { TripleRecord } from '../../infrastructure/onedb-triples/triple.types';
import { ValueLookupService } from '../../infrastructure/onedb-values/value-lookup.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import type { ShapeDefinition, ShapePropertyDefinition } from './shape-definition';
import {
  SH_CLASS_PREDICATE_URI,
  SH_DATATYPE_PREDICATE_URI,
  SH_IN_PREDICATE_URI,
  SH_MAX_COUNT_PREDICATE_URI,
  SH_MIN_COUNT_PREDICATE_URI,
  SH_NODE_SHAPE_URI,
  SH_NODE_KIND_PREDICATE_URI,
  SH_PATH_PREDICATE_URI,
  SH_PROPERTY_PREDICATE_URI,
  SH_TARGET_CLASS_PREDICATE_URI,
  RDF_TYPE_PREDICATE_URI,
} from './shacl.constants';
import { shaclNodeKindIriToPrefixed } from './shacl-node-kind';
import type { ShapeCatalog } from './shape-catalog';
import { SHAPE_DEFINITION_PROVIDER, type ShapeDefinitionProvider } from './shape-definition.provider';

@Injectable()
export class ShapeRepository implements ShapeCatalog {
  constructor(
    @Inject(SHAPE_DEFINITION_PROVIDER)
    private readonly shapeDefinitionProvider: ShapeDefinitionProvider,
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
    @Inject(ValueReadService)
    private readonly valueReadService: ValueReadService,
  ) {}

  async getShapeDefinitions(): Promise<ShapeDefinition[]> {
    const [codeShapes, tripleShapes] = await Promise.all([
      this.shapeDefinitionProvider.getShapeDefinitions(),
      this.readShapeDefinitionsFromTriples(),
    ]);

    return deduplicateShapes([...codeShapes, ...tripleShapes]);
  }

  async findDefinitionsForTargetClass(targetClass: string): Promise<ShapeDefinition[]> {
    const definitions = await this.getShapeDefinitions();

    return definitions.filter((definition) => definition.targetClass === targetClass);
  }

  async readShapeDefinitionsFromTriples(): Promise<ShapeDefinition[]> {
    const shapeSubjectValueListIds = await this.findNodeShapeSubjectIds();

    if (shapeSubjectValueListIds.length === 0) {
      return [];
    }

    const definitions: ShapeDefinition[] = [];

    for (const subjectValueListId of shapeSubjectValueListIds) {
      const definition = await this.readShapeDefinition(subjectValueListId);

      if (definition) {
        definitions.push(definition);
      }
    }

    return definitions;
  }

  private async findNodeShapeSubjectIds(): Promise<string[]> {
    const [rdfTypePredicateValueListIds, nodeShapeObjectValueListIds] = await Promise.all([
      this.valueLookupService.findMatchingValueListIds({
        type: 'uri',
        value: RDF_TYPE_PREDICATE_URI,
      }),
      this.valueLookupService.findMatchingValueListIds({
        type: 'uri',
        value: SH_NODE_SHAPE_URI,
      }),
    ]);

    if (rdfTypePredicateValueListIds.length === 0 || nodeShapeObjectValueListIds.length === 0) {
      return [];
    }

    const triples = await this.findTriplesByPredicateAndObject(
      rdfTypePredicateValueListIds,
      nodeShapeObjectValueListIds,
    );

    return [...new Set(triples.map((triple) => triple.subjectValueListId))];
  }

  private async readShapeDefinition(subjectValueListId: string): Promise<ShapeDefinition | null> {
    const [subjectValue, triples] = await Promise.all([
      this.valueReadService.readValue(subjectValueListId),
      this.findTriplesBySubject(subjectValueListId),
    ]);

    const targetClass = await this.readSingleUriObject(triples, SH_TARGET_CLASS_PREDICATE_URI);

    if (!targetClass || typeof subjectValue.rawValue !== 'string') {
      return null;
    }

    const propertyShapeIds = await this.readMultiUriObjectIds(triples, SH_PROPERTY_PREDICATE_URI);
    const properties: ShapePropertyDefinition[] = [];

    for (const propertyShapeId of propertyShapeIds) {
      const property = await this.readPropertyShape(propertyShapeId);

      if (property) {
        properties.push(property);
      }
    }

    return {
      id: subjectValue.rawValue,
      targetClass,
      properties,
      source: 'triples',
    };
  }

  private async readPropertyShape(subjectValueListId: string): Promise<ShapePropertyDefinition | null> {
    const triples = await this.findTriplesBySubject(subjectValueListId);
    const path = await this.readSingleUriObject(triples, SH_PATH_PREDICATE_URI);

    if (!path) {
      return null;
    }

    const property: ShapePropertyDefinition = {
      path,
    };
    const [expectedClass, expectedDatatype, expectedNodeKind, allowedValues, minCount, maxCount] = await Promise.all([
      this.readSingleUriObject(triples, SH_CLASS_PREDICATE_URI),
      this.readSingleDatatypeObject(triples, SH_DATATYPE_PREDICATE_URI),
      this.readSingleNodeKindObject(triples, SH_NODE_KIND_PREDICATE_URI),
      this.readAllowedValues(triples, SH_IN_PREDICATE_URI),
      this.readSingleIntegerObject(triples, SH_MIN_COUNT_PREDICATE_URI),
      this.readSingleIntegerObject(triples, SH_MAX_COUNT_PREDICATE_URI),
    ]);

    if (expectedClass) {
      property.class = expectedClass;
    }

    if (expectedDatatype) {
      property.datatype = expectedDatatype;
    }

    if (expectedNodeKind) {
      property.nodeKind = expectedNodeKind;
    }

    if (allowedValues.length > 0) {
      property.in = allowedValues;
    }

    if (minCount !== undefined) {
      property.minCount = minCount;
    }

    if (maxCount !== undefined) {
      property.maxCount = maxCount;
    }

    return property;
  }

  private async readSingleUriObject(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<string | undefined> {
    const triple = await this.findFirstTripleByPredicate(triples, predicateUri);

    if (!triple) {
      return undefined;
    }

    const objectValue = await this.valueReadService.readValue(triple.objectValueListId);
    const semantics = inferRdfSemanticsFromStoredValue(objectValue);

    if (semantics.rdfTermType !== 'iri' || typeof objectValue.rawValue !== 'string') {
      return undefined;
    }

    return objectValue.rawValue;
  }

  private async readMultiUriObjectIds(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<string[]> {
    const matchingTriples = await this.findTriplesByPredicate(triples, predicateUri);
    const objectIds: string[] = [];

    for (const triple of matchingTriples) {
      const objectValue = await this.valueReadService.readValue(triple.objectValueListId);
      const semantics = inferRdfSemanticsFromStoredValue(objectValue);

      if (semantics.rdfTermType === 'iri') {
        objectIds.push(triple.objectValueListId);
      }
    }

    return objectIds;
  }

  private async readSingleDatatypeObject(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<ShapePropertyDefinition['datatype'] | undefined> {
    const iri = await this.readSingleUriObject(triples, predicateUri);

    if (!iri) {
      return undefined;
    }

    return rdfDatatypeIriToPrefixed(iri);
  }

  private async readSingleNodeKindObject(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<ShapePropertyDefinition['nodeKind'] | undefined> {
    const iri = await this.readSingleUriObject(triples, predicateUri);

    if (!iri) {
      return undefined;
    }

    return shaclNodeKindIriToPrefixed(iri);
  }

  private async readAllowedValues(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<NonNullable<ShapePropertyDefinition['in']>> {
    const matchingTriples = await this.findTriplesByPredicate(triples, predicateUri);
    const allowedValues: NonNullable<ShapePropertyDefinition['in']> = [];

    for (const triple of matchingTriples) {
      const objectValue = await this.valueReadService.readValue(triple.objectValueListId);
      const semantics = inferRdfSemanticsFromStoredValue(objectValue);

      allowedValues.push({
        rdfTermType: semantics.rdfTermType,
        rawValue: objectValue.rawValue,
        ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
      });
    }

    return allowedValues;
  }

  private async readSingleIntegerObject(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<number | undefined> {
    const triple = await this.findFirstTripleByPredicate(triples, predicateUri);

    if (!triple) {
      return undefined;
    }

    const objectValue = await this.valueReadService.readValue(triple.objectValueListId);

    if (typeof objectValue.rawValue === 'number' && Number.isInteger(objectValue.rawValue)) {
      return objectValue.rawValue;
    }

    if (typeof objectValue.rawValue === 'string' && /^[+-]?\d+$/.test(objectValue.rawValue)) {
      return Number.parseInt(objectValue.rawValue, 10);
    }

    return undefined;
  }

  private async findFirstTripleByPredicate(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<TripleRecord | undefined> {
    const matches = await this.findTriplesByPredicate(triples, predicateUri);

    return matches[0];
  }

  private async findTriplesByPredicate(
    triples: readonly TripleRecord[],
    predicateUri: string,
  ): Promise<TripleRecord[]> {
    const matches: TripleRecord[] = [];

    for (const triple of triples) {
      const predicateValue = await this.valueReadService.readValue(triple.predicateValueListId);
      const semantics = inferRdfSemanticsFromStoredValue(predicateValue);

      if (semantics.rdfTermType === 'iri' && predicateValue.rawValue === predicateUri) {
        matches.push(triple);
      }
    }

    return matches;
  }

  private async findTriplesBySubject(subjectValueListId: string): Promise<TripleRecord[]> {
    const result = await this.databaseService.query<{
      id: string | number | bigint;
      subjectId: string | number | bigint;
      predicateId: string | number | bigint;
      objectId: string | number | bigint;
    }>(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 ORDER BY "id" ASC',
      [subjectValueListId],
    );

    return result.rows.map((row) => ({
      id: String(row.id),
      subjectValueListId: String(row.subjectId),
      predicateValueListId: String(row.predicateId),
      objectValueListId: String(row.objectId),
    }));
  }

  private async findTriplesByPredicateAndObject(
    predicateValueListIds: readonly string[],
    objectValueListIds: readonly string[],
  ): Promise<TripleRecord[]> {
    const predicatePlaceholders = predicateValueListIds.map((_, index) => `$${index + 1}`);
    const objectPlaceholders = objectValueListIds.map(
      (_, index) => `$${predicateValueListIds.length + index + 1}`,
    );
    const result = await this.databaseService.query<{
      id: string | number | bigint;
      subjectId: string | number | bigint;
      predicateId: string | number | bigint;
      objectId: string | number | bigint;
    }>(
      `SELECT "id", "subjectId", "predicateId", "objectId"
       FROM "Triples"
       WHERE "predicateId" IN (${predicatePlaceholders.join(', ')})
         AND "objectId" IN (${objectPlaceholders.join(', ')})
       ORDER BY "id" ASC`,
      [...predicateValueListIds, ...objectValueListIds],
    );

    return result.rows.map((row) => ({
      id: String(row.id),
      subjectValueListId: String(row.subjectId),
      predicateValueListId: String(row.predicateId),
      objectValueListId: String(row.objectId),
    }));
  }
}

function deduplicateShapes(shapes: readonly ShapeDefinition[]): ShapeDefinition[] {
  const byId = new Map<string, ShapeDefinition>();

  for (const shape of shapes) {
    byId.set(shape.id, shape);
  }

  return [...byId.values()];
}
