import { Inject, Injectable } from '@nestjs/common';

import { inferRdfSemanticsFromStoredValue } from '../../domain/rdf/rdf-term-semantics';
import { rdfDatatypeIriToPrefixed } from '../../domain/rdf/rdf-datatype-registry';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import type { TripleRecord } from '../../infrastructure/onedb-triples/triple.types';
import { ValueLookupService } from '../../infrastructure/onedb-values/value-lookup.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import type { ValueReadResult } from '../../infrastructure/onedb-values/one-db-value.types';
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

  async getShapeDefinitions(
    executor: QueryExecutor = this.databaseService,
  ): Promise<ShapeDefinition[]> {
    const [codeShapes, tripleShapes] = await Promise.all([
      this.shapeDefinitionProvider.getShapeDefinitions(),
      this.readShapeDefinitionsFromTriples(executor),
    ]);

    return deduplicateShapes([...codeShapes, ...tripleShapes]);
  }

  async findDefinitionsForTargetClass(
    targetClass: string,
    executor?: QueryExecutor,
  ): Promise<ShapeDefinition[]> {
    const definitions = await this.getShapeDefinitions(executor);

    return definitions.filter((definition) => definition.targetClass === targetClass);
  }

  async readShapeDefinitionsFromTriples(
    executor: QueryExecutor = this.databaseService,
  ): Promise<ShapeDefinition[]> {
    const shapeSubjectValueListIds = await this.findNodeShapeSubjectIds(executor);

    if (shapeSubjectValueListIds.length === 0) {
      return [];
    }

    const shapeTriples = await this.findTriplesBySubjects(shapeSubjectValueListIds, executor);
    const shapeValues = await this.readValuesForTriples(shapeSubjectValueListIds, shapeTriples, executor);
    const propertyShapeIds = [...new Set(shapeTriples
      .filter((triple) => valueIri(shapeValues.get(triple.predicateValueListId)) === SH_PROPERTY_PREDICATE_URI)
      .map((triple) => triple.objectValueListId))];
    const propertyTriples = await this.findTriplesBySubjects(propertyShapeIds, executor);
    const propertyValueIds = valueListIdsForTriples(propertyTriples);
    const propertyValues = propertyValueIds.length === 0
      ? []
      : await this.readValues(propertyValueIds, executor);
    const values = new Map([
      ...shapeValues,
      ...propertyValues.map((value) => [value.valueListId, value] as const),
    ]);
    // Preserve the legacy summary API, but expand standard RDF-list sh:in values.
    const pending = propertyTriples.filter(triple => valueIri(values.get(triple.predicateValueListId)) === SH_IN_PREDICATE_URI && valueIri(values.get(triple.objectValueListId))).map(triple => triple.objectValueListId);
    const visited = new Set<string>();
    while(pending.length) {
      const id=pending.shift()!; if(visited.has(id))continue;visited.add(id);
      const listTriples=await this.findTriplesBySubjects([id],executor);
      for(const value of await this.readValues(valueListIdsForTriples(listTriples),executor))values.set(value.valueListId,value);
      propertyTriples.push(...listTriples);
      for(const triple of listTriples)if(valueIri(values.get(triple.predicateValueListId)) === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest' && valueIri(values.get(triple.objectValueListId)) !== 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil')pending.push(triple.objectValueListId);
    }
    const triplesBySubject = groupTriplesBySubject([...shapeTriples, ...propertyTriples]);

    return shapeSubjectValueListIds
      .map((shapeId) => buildShapeDefinition(
        shapeId,
        triplesBySubject.get(shapeId) ?? [],
        triplesBySubject,
        values,
      ))
      .filter((definition): definition is ShapeDefinition => definition !== null);
  }

  private async findNodeShapeSubjectIds(executor: QueryExecutor): Promise<string[]> {
    const [rdfTypePredicateValueListIds, nodeShapeObjectValueListIds] = await Promise.all([
      this.valueLookupService.findMatchingValueListIds({
        type: 'uri',
        value: RDF_TYPE_PREDICATE_URI,
      }, executor),
      this.valueLookupService.findMatchingValueListIds({
        type: 'uri',
        value: SH_NODE_SHAPE_URI,
      }, executor),
    ]);

    if (rdfTypePredicateValueListIds.length === 0 || nodeShapeObjectValueListIds.length === 0) {
      return [];
    }

    const triples = await this.findTriplesByPredicateAndObject(
      rdfTypePredicateValueListIds,
      nodeShapeObjectValueListIds,
      executor,
    );

    return [...new Set(triples.map((triple) => triple.subjectValueListId))];
  }

  private async findTriplesBySubjects(
    subjectValueListIds: readonly string[],
    executor: QueryExecutor,
  ): Promise<TripleRecord[]> {
    if (subjectValueListIds.length === 0) {
      return [];
    }
    const placeholders = subjectValueListIds.map((_, index) => `$${index + 1}`);
    const result = await executor.query<{
      id: string | number | bigint;
      subjectId: string | number | bigint;
      predicateId: string | number | bigint;
      objectId: string | number | bigint;
    }>(
      `SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" IN (${placeholders.join(', ')}) ORDER BY "id" ASC`,
      subjectValueListIds,
    );
    return result.rows.map(mapTripleRow);
  }

  private async readValuesForTriples(
    subjectValueListIds: readonly string[],
    triples: readonly TripleRecord[],
    executor: QueryExecutor,
  ) {
    const values = await this.readValues(
      [...subjectValueListIds, ...valueListIdsForTriples(triples)],
      executor,
    );
    return new Map(values.map((value) => [value.valueListId, value] as const));
  }

  private async readValues(
    valueListIds: readonly string[],
    executor: QueryExecutor,
  ) {
    const bulkRead = (this.valueReadService as Partial<ValueReadService>).readValues;
    const values = bulkRead
      ? await bulkRead.call(this.valueReadService, valueListIds, executor)
      : await Promise.all(valueListIds.map((valueListId) => this.valueReadService.readValue(valueListId, executor)));
    return values;
  }

  private async findTriplesByPredicateAndObject(
    predicateValueListIds: readonly string[],
    objectValueListIds: readonly string[],
    executor: QueryExecutor,
  ): Promise<TripleRecord[]> {
    const predicatePlaceholders = predicateValueListIds.map((_, index) => `$${index + 1}`);
    const objectPlaceholders = objectValueListIds.map(
      (_, index) => `$${predicateValueListIds.length + index + 1}`,
    );
    const result = await executor.query<{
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

    return result.rows.map(mapTripleRow);
  }
}

function buildShapeDefinition(
  shapeId: string,
  triples: readonly TripleRecord[],
  triplesBySubject: ReadonlyMap<string, readonly TripleRecord[]>,
  values: ReadonlyMap<string, ValueReadResult>,
): ShapeDefinition | null {
  const id = valueIri(values.get(shapeId));
  const targetClass = firstIriObject(triples, SH_TARGET_CLASS_PREDICATE_URI, values);
  if (!id || !targetClass) {
    return null;
  }
  const properties = matchingTriples(triples, SH_PROPERTY_PREDICATE_URI, values)
    .map((triple) => buildPropertyDefinition(
      triplesBySubject.get(triple.objectValueListId) ?? [],
      values,
      triplesBySubject,
    ))
    .filter((property): property is ShapePropertyDefinition => property !== null);

  return { id, targetClass, properties, source: 'triples' };
}

function buildPropertyDefinition(
  triples: readonly TripleRecord[],
  values: ReadonlyMap<string, ValueReadResult>,
  triplesBySubject: ReadonlyMap<string, readonly TripleRecord[]>,
): ShapePropertyDefinition | null {
  const path = firstIriObject(triples, SH_PATH_PREDICATE_URI, values);
  if (!path) {
    return null;
  }
  const expectedClass = firstIriObject(triples, SH_CLASS_PREDICATE_URI, values);
  const datatypeIri = firstIriObject(triples, SH_DATATYPE_PREDICATE_URI, values);
  const nodeKindIri = firstIriObject(triples, SH_NODE_KIND_PREDICATE_URI, values);
  const datatype = datatypeIri ? rdfDatatypeIriToPrefixed(datatypeIri) : undefined;
  const nodeKind = nodeKindIri ? shaclNodeKindIriToPrefixed(nodeKindIri) : undefined;
  const allowedValues = matchingTriples(triples, SH_IN_PREDICATE_URI, values)
    .flatMap((triple) => {
      const result: ReturnType<typeof allowedValue>[]=[];
      let id=triple.objectValueListId;const visited=new Set<string>();
      while(!visited.has(id)) {
        visited.add(id);const list=triplesBySubject.get(id) ?? [];
        const first=matchingTriples(list,'http://www.w3.org/1999/02/22-rdf-syntax-ns#first',values)[0];
        if(!first){if(!result.length)result.push(allowedValue(values.get(id)));break;}
        result.push(allowedValue(values.get(first.objectValueListId)));
        const rest=matchingTriples(list,'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest',values)[0];
        if(!rest || valueIri(values.get(rest.objectValueListId)) === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil')break;
        id=rest.objectValueListId;
      }
      return result;
    })
    .filter((value): value is NonNullable<ShapePropertyDefinition['in']>[number] => value !== undefined);
  const minCount = firstIntegerObject(triples, SH_MIN_COUNT_PREDICATE_URI, values);
  const maxCount = firstIntegerObject(triples, SH_MAX_COUNT_PREDICATE_URI, values);

  return {
    path,
    ...(expectedClass ? { class: expectedClass } : {}),
    ...(datatype ? { datatype } : {}),
    ...(nodeKind ? { nodeKind } : {}),
    ...(allowedValues.length > 0 ? { in: allowedValues } : {}),
    ...(minCount !== undefined ? { minCount } : {}),
    ...(maxCount !== undefined ? { maxCount } : {}),
  };
}

function matchingTriples(
  triples: readonly TripleRecord[],
  predicateIri: string,
  values: ReadonlyMap<string, ValueReadResult>,
): TripleRecord[] {
  return triples.filter((triple) => valueIri(values.get(triple.predicateValueListId)) === predicateIri);
}

function firstIriObject(
  triples: readonly TripleRecord[],
  predicateIri: string,
  values: ReadonlyMap<string, ValueReadResult>,
): string | undefined {
  const triple = matchingTriples(triples, predicateIri, values)[0];
  return triple ? valueIri(values.get(triple.objectValueListId)) : undefined;
}

function firstIntegerObject(
  triples: readonly TripleRecord[],
  predicateIri: string,
  values: ReadonlyMap<string, ValueReadResult>,
): number | undefined {
  const triple = matchingTriples(triples, predicateIri, values)[0];
  const value = triple ? values.get(triple.objectValueListId) : undefined;
  if (!value) {
    return undefined;
  }
  if (typeof value.rawValue === 'number' && Number.isInteger(value.rawValue)) {
    return value.rawValue;
  }
  return typeof value.rawValue === 'string' && /^[+-]?\d+$/.test(value.rawValue)
    ? Number.parseInt(value.rawValue, 10)
    : undefined;
}

function valueIri(value: ValueReadResult | undefined): string | undefined {
  if (!value || typeof value.rawValue !== 'string') {
    return undefined;
  }
  return inferRdfSemanticsFromStoredValue(value).rdfTermType === 'iri' ? value.rawValue : undefined;
}

function allowedValue(
  value: ValueReadResult | undefined,
): NonNullable<ShapePropertyDefinition['in']>[number] | undefined {
  if (!value || typeof value.rawValue === 'bigint') {
    return undefined;
  }
  const semantics = inferRdfSemanticsFromStoredValue(value);
  if (typeof value.rawValue !== 'boolean' && typeof value.rawValue !== 'number' && typeof value.rawValue !== 'string') {
    return undefined;
  }
  return {
    rdfTermType: semantics.rdfTermType,
    rawValue: value.rawValue,
    ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
  };
}

function valueListIdsForTriples(triples: readonly TripleRecord[]): string[] {
  return [...new Set(triples.flatMap((triple) => [
    triple.subjectValueListId,
    triple.predicateValueListId,
    triple.objectValueListId,
  ]))];
}

function groupTriplesBySubject(
  triples: readonly TripleRecord[],
): Map<string, readonly TripleRecord[]> {
  const grouped = new Map<string, TripleRecord[]>();
  for (const triple of triples) {
    const items = grouped.get(triple.subjectValueListId) ?? [];
    items.push(triple);
    grouped.set(triple.subjectValueListId, items);
  }
  return grouped;
}

function mapTripleRow(row: {
  id: string | number | bigint;
  subjectId: string | number | bigint;
  predicateId: string | number | bigint;
  objectId: string | number | bigint;
}): TripleRecord {
  return {
    id: String(row.id),
    subjectValueListId: String(row.subjectId),
    predicateValueListId: String(row.predicateId),
    objectValueListId: String(row.objectId),
  };
}

function deduplicateShapes(shapes: readonly ShapeDefinition[]): ShapeDefinition[] {
  const byId = new Map<string, ShapeDefinition>();

  for (const shape of shapes) {
    byId.set(shape.id, shape);
  }

  return [...byId.values()];
}
