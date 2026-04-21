import {
  inferRdfSemanticsFromStoredValue,
  type RdfTermSemantics,
} from '../../domain/rdf/rdf-term-semantics';
import { rdfDatatypeIriToPrefixed } from '../../domain/rdf/rdf-datatype-registry';
import type { QueryExecutor } from '../db/database.service';
import type { ValueLookupService } from '../onedb-values/value-lookup.service';
import type { ValueReadService } from '../onedb-values/value-read.service';
import {
  getTripleComponentMetadataSubjectUri,
  parseRdfTermKindUri,
  RDF_DATATYPE_PREDICATE_URI,
  RDF_TERM_KIND_PREDICATE_URI,
} from './triple-rdf-metadata';

interface TripleRow {
  objectId: string | number | bigint;
}

interface TripleSemanticsDependencies {
  executor: QueryExecutor;
  valueLookupService: Pick<ValueLookupService, 'findMatchingValueListIds'>;
  valueReadService: Pick<ValueReadService, 'readValue'>;
}

interface TripleComponentSemanticsInput extends TripleSemanticsDependencies {
  tripleId: string;
  component: 'subject' | 'predicate' | 'object';
  storedValue: Awaited<ReturnType<ValueReadService['readValue']>>;
}

export async function resolveTripleComponentSemantics(
  input: TripleComponentSemanticsInput,
): Promise<RdfTermSemantics> {
  const metadataSubjectUri = getTripleComponentMetadataSubjectUri(input.tripleId, input.component);
  const metadataSubjectIds = await input.valueLookupService.findMatchingValueListIds(
    {
      type: 'uri',
      value: metadataSubjectUri,
    },
    input.executor,
  );

  if (metadataSubjectIds.length === 0) {
    return inferRdfSemanticsFromStoredValue(input.storedValue);
  }

  const rdfTermKindValue = await readMetadataObjectUri({
    ...input,
    subjectValueListIds: metadataSubjectIds,
    predicateUri: RDF_TERM_KIND_PREDICATE_URI,
  });
  const rdfDatatypeValue = await readMetadataObjectUri({
    ...input,
    subjectValueListIds: metadataSubjectIds,
    predicateUri: RDF_DATATYPE_PREDICATE_URI,
  });
  const rdfTermType = rdfTermKindValue ? parseRdfTermKindUri(rdfTermKindValue) : undefined;
  const rdfDatatype = rdfDatatypeValue ? rdfDatatypeIriToPrefixed(rdfDatatypeValue) : undefined;

  if (!rdfTermType) {
    return inferRdfSemanticsFromStoredValue(input.storedValue);
  }

  return {
    rdfTermType,
    ...(rdfDatatype ? { rdfDatatype } : {}),
  };
}

interface MetadataObjectUriInput extends TripleSemanticsDependencies {
  predicateUri: string;
  subjectValueListIds: readonly string[];
}

async function readMetadataObjectUri(
  input: MetadataObjectUriInput,
): Promise<string | undefined> {
  const predicateValueListIds = await input.valueLookupService.findMatchingValueListIds(
    {
      type: 'uri',
      value: input.predicateUri,
    },
    input.executor,
  );

  if (predicateValueListIds.length === 0) {
    return undefined;
  }

  const subjectPlaceholders = input.subjectValueListIds.map((_, index) => `$${index + 1}`);
  const predicatePlaceholders = predicateValueListIds.map(
    (_, index) => `$${input.subjectValueListIds.length + index + 1}`,
  );
  const result = await input.executor.query<TripleRow>(
    `SELECT "objectId"
     FROM "Triples"
     WHERE "subjectId" IN (${subjectPlaceholders.join(', ')})
       AND "predicateId" IN (${predicatePlaceholders.join(', ')})
     ORDER BY "id" ASC
     LIMIT 1`,
    [...input.subjectValueListIds, ...predicateValueListIds],
  );
  const triple = result.rows[0];

  if (!triple) {
    return undefined;
  }

  const objectValue = await input.valueReadService.readValue(String(triple.objectId), input.executor);

  return typeof objectValue.rawValue === 'string' ? objectValue.rawValue : undefined;
}
