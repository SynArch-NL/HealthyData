import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import type { ValueStorageInput } from '../onedb-values/one-db-value.types';
import { ValueLookupService } from '../onedb-values/value-lookup.service';
import { ValueReadService } from '../onedb-values/value-read.service';
import { ValueStorageService } from '../onedb-values/value-storage.service';
import { TripleRepository } from './triple.repository';
import {
  getRdfTermKindUri,
  getTripleComponentMetadataSubjectUri,
  parseRdfTermKindUri,
  RDF_DATATYPE_PREDICATE_URI,
  RDF_TERM_KIND_PREDICATE_URI,
} from './triple-rdf-metadata';
import type {
  TripleCreateInput,
  TripleFilterInput,
  ExpandedTriple,
  ExpandedTripleValue,
  TripleRawDatatypes,
  TripleRawDatatype,
  TripleRawValue,
  TripleValueInput,
  TripleRecord,
  RdfTermType,
} from './triple.types';

@Injectable()
export class TripleService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(TripleRepository)
    private readonly tripleRepository: TripleRepository,
    @Inject(ValueStorageService)
    private readonly valueStorageService: ValueStorageService,
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
    @Inject(ValueReadService)
    private readonly valueReadService: ValueReadService,
  ) {}

  async createTriple(input: TripleCreateInput): Promise<ExpandedTriple> {
    return this.createTripleFromInputs(input);
  }

  async createTripleFromRawValues(
    subject: TripleRawValue,
    predicate: TripleRawValue,
    object: TripleRawValue,
    theirDatatypes: TripleRawDatatypes,
  ): Promise<ExpandedTriple> {
    return this.createTripleFromInputs({
      subject: createDefaultTripleValueInput(theirDatatypes.subject, subject),
      predicate: createDefaultTripleValueInput(theirDatatypes.predicate, predicate),
      object: createDefaultTripleValueInput(theirDatatypes.object, object),
    });
  }

  async getExpandedTriplesBySubject(
    subjectValueListIdInput: string | number | bigint,
  ): Promise<ExpandedTriple[]> {
    const triples = await this.tripleRepository.findBySubject(subjectValueListIdInput);

    return Promise.all(triples.map((triple) => this.expandTriple(triple)));
  }

  async getExpandedTriplesBySubjectAndPredicate(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
  ): Promise<ExpandedTriple[]> {
    const triples = await this.tripleRepository.findBySubjectAndPredicate(
      subjectValueListIdInput,
      predicateValueListIdInput,
    );

    return Promise.all(triples.map((triple) => this.expandTriple(triple)));
  }

  async getExpandedTripleById(tripleIdInput: string | number | bigint): Promise<ExpandedTriple> {
    const triple = await this.tripleRepository.findTripleById(tripleIdInput);

    if (!triple) {
      throw new NotFoundException(`Triple ${tripleIdInput} was not found`);
    }

    return this.expandTriple(triple);
  }

  async findExpandedTriples(filters: TripleFilterInput): Promise<ExpandedTriple[]> {
    const subjectValueListIds = await this.resolveValueListFilter(
      filters.subjectValueListId,
      filters.subject,
      'subject',
    );
    const predicateValueListIds = await this.resolveValueListFilter(
      filters.predicateValueListId,
      filters.predicate,
      'predicate',
    );
    const objectValueListIds = await this.resolveValueListFilter(
      filters.objectValueListId,
      filters.object,
      'object',
    );

    if (
      isEmptyFilter(subjectValueListIds) ||
      isEmptyFilter(predicateValueListIds) ||
      isEmptyFilter(objectValueListIds)
    ) {
      return [];
    }

    const triples = await this.tripleRepository.findByFilters({
      ...(filters.tripleId ? { tripleId: filters.tripleId } : {}),
      ...(subjectValueListIds ? { subjectValueListIds } : {}),
      ...(predicateValueListIds ? { predicateValueListIds } : {}),
      ...(objectValueListIds ? { objectValueListIds } : {}),
      limit: filters.limit,
      offset: filters.offset,
    });

    return Promise.all(triples.map((triple) => this.expandTriple(triple)));
  }

  private async expandTriple(triple: TripleRecord): Promise<ExpandedTriple> {
    const [subject, predicate, object] = await Promise.all([
      this.expandTripleValue(triple.id, 'subject', triple.subjectValueListId),
      this.expandTripleValue(triple.id, 'predicate', triple.predicateValueListId),
      this.expandTripleValue(triple.id, 'object', triple.objectValueListId),
    ]);

    return {
      tripleId: triple.id,
      subjectValueListId: triple.subjectValueListId,
      predicateValueListId: triple.predicateValueListId,
      objectValueListId: triple.objectValueListId,
      subject,
      predicate,
      object,
    };
  }

  private async createTripleFromInputs(input: TripleCreateInput): Promise<ExpandedTriple> {
    const tripleId = await this.databaseService.transaction(async (executor) => {
      const subjectValueListId = await this.valueStorageService.storeValueInTransaction(
        executor,
        toValueStorageInput(input.subject.type, input.subject.value, 'subject'),
      );
      const predicateValueListId = await this.valueStorageService.storeValueInTransaction(
        executor,
        toValueStorageInput(input.predicate.type, input.predicate.value, 'predicate'),
      );
      const objectValueListId = await this.valueStorageService.storeValueInTransaction(
        executor,
        toValueStorageInput(input.object.type, input.object.value, 'object'),
      );

      const createdTripleId = await this.tripleRepository.insertTriple(
        subjectValueListId,
        predicateValueListId,
        objectValueListId,
        executor,
      );

      await this.persistTripleComponentMetadata(createdTripleId, 'subject', input.subject, executor);
      await this.persistTripleComponentMetadata(createdTripleId, 'predicate', input.predicate, executor);
      await this.persistTripleComponentMetadata(createdTripleId, 'object', input.object, executor);

      return createdTripleId;
    });

    const storedTriple = await this.tripleRepository.findTripleById(tripleId);

    if (!storedTriple) {
      throw new InternalServerErrorException(`Inserted Triple ${tripleId} could not be read back`);
    }

    return this.expandTriple(storedTriple);
  }

  private async persistTripleComponentMetadata(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    value: TripleValueInput,
    executor: QueryExecutor,
  ): Promise<void> {
    const metadataSubjectValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: getTripleComponentMetadataSubjectUri(tripleId, component),
    });
    const rdfTermKindPredicateValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: RDF_TERM_KIND_PREDICATE_URI,
    });
    const rdfTermKindObjectValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: getRdfTermKindUri(value.rdfTermType),
    });

    await this.tripleRepository.insertTriple(
      metadataSubjectValueListId,
      rdfTermKindPredicateValueListId,
      rdfTermKindObjectValueListId,
      executor,
    );

    if (!value.rdfDatatype) {
      return;
    }

    const rdfDatatypePredicateValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: RDF_DATATYPE_PREDICATE_URI,
    });
    const rdfDatatypeObjectValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: rdfDatatypeToIri(value.rdfDatatype),
    });

    await this.tripleRepository.insertTriple(
      metadataSubjectValueListId,
      rdfDatatypePredicateValueListId,
      rdfDatatypeObjectValueListId,
      executor,
    );
  }

  private async expandTripleValue(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    valueListId: string,
  ): Promise<ExpandedTripleValue> {
    const storedValue = await this.valueReadService.readValue(valueListId);
    const semantics = await this.readTripleComponentMetadata(tripleId, component, storedValue);

    return {
      ...storedValue,
      rdfTermType: semantics.rdfTermType,
      ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
      rdfTerm: buildRdfTerm(storedValue.rawValue, semantics.rdfTermType, semantics.rdfDatatype),
    };
  }

  private async readTripleComponentMetadata(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    storedValue: ExpandedTripleValue | Awaited<ReturnType<ValueReadService['readValue']>>,
  ): Promise<{ rdfTermType: RdfTermType; rdfDatatype?: string }> {
    const metadataSubjectUri = getTripleComponentMetadataSubjectUri(tripleId, component);
    const metadataSubjectIds = await this.valueLookupService.findMatchingValueListIds({
      type: 'uri',
      value: metadataSubjectUri,
    });

    if (metadataSubjectIds.length === 0) {
      return inferRdfSemanticsFromStoredValue(storedValue);
    }

    const rdfTermKindValue = await this.readMetadataObjectUri(metadataSubjectIds, RDF_TERM_KIND_PREDICATE_URI);
    const rdfDatatypeValue = await this.readMetadataObjectUri(metadataSubjectIds, RDF_DATATYPE_PREDICATE_URI);
    const rdfTermType = rdfTermKindValue ? parseRdfTermKindUri(rdfTermKindValue) : undefined;
    const rdfDatatype = rdfDatatypeValue ? rdfDatatypeIriToPrefixed(rdfDatatypeValue) : undefined;

    if (!rdfTermType) {
      return inferRdfSemanticsFromStoredValue(storedValue);
    }

    return {
      rdfTermType,
      ...(rdfDatatype ? { rdfDatatype } : {}),
    };
  }

  private async readMetadataObjectUri(
    subjectValueListIds: string[],
    predicateUri: string,
  ): Promise<string | undefined> {
    const predicateValueListIds = await this.valueLookupService.findMatchingValueListIds({
      type: 'uri',
      value: predicateUri,
    });

    if (predicateValueListIds.length === 0) {
      return undefined;
    }

    const triples = await this.tripleRepository.findByFilters({
      subjectValueListIds,
      predicateValueListIds,
      limit: 1,
      offset: 0,
    });

    const triple = triples[0];

    if (!triple) {
      return undefined;
    }

    const objectValue = await this.valueReadService.readValue(triple.objectValueListId);

    return typeof objectValue.rawValue === 'string' ? objectValue.rawValue : undefined;
  }

  private async resolveValueListFilter(
    exactValueListId: string | undefined,
    semanticFilter: TripleCreateInput['subject'] | undefined,
    position: 'subject' | 'predicate' | 'object',
  ): Promise<string[] | undefined> {
    const exactIds = exactValueListId ? [exactValueListId] : undefined;

    if (!semanticFilter) {
      return exactIds;
    }

    const matchingIds = await this.valueLookupService.findMatchingValueListIds(
      toValueStorageInput(semanticFilter.type, semanticFilter.value, position),
    );

    return intersectIdSets(exactIds, matchingIds);
  }
}

function createDefaultTripleValueInput(datatype: TripleRawDatatype, value: TripleRawValue): TripleValueInput {
  const semantics = defaultRdfSemanticsForDatatype(datatype);

  return {
    type: datatype,
    value,
    rdfTermType: semantics.rdfTermType,
    ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
  };
}

function defaultRdfSemanticsForDatatype(
  datatype: TripleRawDatatype,
): { rdfTermType: RdfTermType; rdfDatatype?: string } {
  switch (datatype) {
    case 'uri':
      return { rdfTermType: 'iri' };
    case 'boolean':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' };
    case 'short':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:short' };
    case 'int':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:int' };
    case 'long':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:long' };
    case 'integer':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:integer' };
    case 'decimal':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'numeric':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'double':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:double' };
    case 'float':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:float' };
    case 'date':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:date' };
    case 'time':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:time' };
    case 'dateTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' };
    case 'hexBinary':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:hexBinary' };
    case 'string':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
  }
}

function rdfDatatypeToIri(datatype: string): string {
  if (datatype.startsWith('xsd:')) {
    return `http://www.w3.org/2001/XMLSchema#${datatype.slice('xsd:'.length)}`;
  }

  return datatype;
}

function rdfDatatypeIriToPrefixed(datatypeIri: string): string | undefined {
  const prefix = 'http://www.w3.org/2001/XMLSchema#';

  if (!datatypeIri.startsWith(prefix)) {
    return undefined;
  }

  return `xsd:${datatypeIri.slice(prefix.length)}`;
}

function inferRdfSemanticsFromStoredValue(
  storedValue: Awaited<ReturnType<ValueReadService['readValue']>>,
): { rdfTermType: RdfTermType; rdfDatatype?: string } {
  switch (storedValue.dataType) {
    case 'dtBoolean':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' };
    case 'dtShort':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:short' };
    case 'dtInt':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:int' };
    case 'dtLong':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:long' };
    case 'dtInteger':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:integer' };
    case 'dtDecimal':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'dtFloat':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:float' };
    case 'dtDouble':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:double' };
    case 'dtDate':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:date' };
    case 'dtTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:time' };
    case 'dtDateTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' };
    case 'dtBinary':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:hexBinary' };
    case 'dtString': {
      if (typeof storedValue.rawValue === 'string' && looksLikeAbsoluteUri(storedValue.rawValue)) {
        return { rdfTermType: 'iri' };
      }

      return { rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
    }
  }
}

function buildRdfTerm(rawValue: TripleRawValue, rdfTermType: RdfTermType, rdfDatatype?: string): string {
  if (rdfTermType === 'iri') {
    return `<${String(rawValue)}>`;
  }

  switch (rdfDatatype) {
    case 'xsd:boolean':
      return rawValue ? 'true' : 'false';
    case 'xsd:integer':
      return String(rawValue);
    case 'xsd:string':
    case undefined:
      return JSON.stringify(String(rawValue));
    default:
      return `${JSON.stringify(String(rawValue))}^^${rdfDatatype}`;
  }
}

function looksLikeAbsoluteUri(value: string): boolean {
  try {
    const parsedUrl = new URL(value);

    return parsedUrl.protocol.length > 0;
  } catch {
    return false;
  }
}

function toValueStorageInput(
  datatype: TripleRawDatatype,
  value: TripleRawValue,
  position: 'subject' | 'predicate' | 'object',
): ValueStorageInput {
  switch (datatype) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new BadRequestException(`${position} must be a boolean for datatype boolean`);
      }

      return { type: 'boolean', value };
    case 'short':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype short`);
      }

      return { type: 'short', value };
    case 'int':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype int`);
      }

      return { type: 'int', value };
    case 'long':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype long`);
      }

      return { type: 'long', value };
    case 'integer':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype integer`);
      }

      return { type: 'integer', value };
    case 'decimal':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(
          `${position} must be a string, number or bigint for datatype decimal`,
        );
      }

      return { type: 'decimal', value };
    case 'numeric':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(
          `${position} must be a string, number or bigint for datatype numeric`,
        );
      }

      return { type: 'numeric', value };
    case 'double':
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new BadRequestException(`${position} must be a string or number for datatype double`);
      }

      return { type: 'double', value };
    case 'float':
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new BadRequestException(`${position} must be a string or number for datatype float`);
      }

      return { type: 'float', value };
    case 'date':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype date`);
      }

      return { type: 'date', value };
    case 'time':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype time`);
      }

      return { type: 'time', value };
    case 'dateTime':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype dateTime`);
      }

      return { type: 'dateTime', value };
    case 'hexBinary':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype hexBinary`);
      }

      return { type: 'hexBinary', value };
    case 'string':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype string`);
      }

      return { type: 'string', value };
    case 'uri':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype uri`);
      }

      return { type: 'uri', value };
  }
}

function intersectIdSets(left: string[] | undefined, right: string[]): string[] {
  if (!left) {
    return right;
  }

  const rightSet = new Set(right);

  return left.filter((value) => rightSet.has(value));
}

function isEmptyFilter(value: string[] | undefined): boolean {
  return value !== undefined && value.length === 0;
}
