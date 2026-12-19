import { IRI_TERMS, LITERAL_DATATYPES } from '../../domain/datatypes/literal-datatypes';
import { LITERAL_TABLES, TERM_KIND_TABLES, type ValueColumnType } from './one-db-value.tables';
import type {
  OneDbValueMapping,
  OneDbWriteValue,
  SupportedPrimitiveValue,
  ValueStorageInput,
} from './one-db-value.types';

/**
 * The typed value tables, in the order of their ids: those of the registry's rows
 * (`LITERAL_TABLES`) and of the term kinds beside them (`TERM_KIND_TABLES`), each once (#140).
 */
export const ONE_DB_VALUE_MAPPINGS: readonly OneDbValueMapping[] = Object.freeze(
  [
    ...new Set<OneDbValueMapping>([
      ...Object.values(LITERAL_TABLES),
      ...Object.values(TERM_KIND_TABLES),
    ]),
  ].sort((left, right) => left.dataTypeId - right.dataTypeId),
);

const mappingsById = new Map(ONE_DB_VALUE_MAPPINGS.map((mapping) => [mapping.dataTypeId, mapping]));

/**
 * The table of each `type` of a `ValueStorageInput`: the legacy names of a row go to the row's
 * table, an IRI and the other term kinds to theirs.
 */
const mappingsByType = new Map<string, OneDbValueMapping>([
  ...LITERAL_DATATYPES.flatMap((row) =>
    row.legacyNames.map((name) => [name, LITERAL_TABLES[row.prefixed]] as const),
  ),
  ...IRI_TERMS.legacyNames.map((name) => [name, TERM_KIND_TABLES.iri] as const),
  ['typedLiteral', TERM_KIND_TABLES.typedLiteral],
  ['langString', TERM_KIND_TABLES.langString],
]);

const asWritten = (value: SupportedPrimitiveValue): OneDbWriteValue => value;

/**
 * What a column takes of a parsed value, by the column's type. The parse gave each value in its
 * canonical form and checked it (#140), so only a column that takes another form converts it.
 */
const COLUMN_VALUES: Readonly<
  Record<ValueColumnType, (value: SupportedPrimitiveValue) => OneDbWriteValue>
> = {
  smallint: asWritten,
  integer: asWritten,
  // A long or integer beyond JavaScript's safe integers is its canonical digits.
  bigint: String,
  numeric: String,
  // The 32-bit value that PostgreSQL's real stores; the parse refused one that is not finite.
  real: (value) => Math.fround(Number(value)),
  'double precision': asWritten,
  date: asWritten,
  time: asWritten,
  // A `timestamp without time zone` holds the instant in UTC.
  timestamp: (value) => String(value).replace('T', ' ').replace(/Z$/, ''),
  text: asWritten,
  boolean: asWritten,
  bytea: (value) => Buffer.from(String(value), 'hex'),
};

export interface ResolvedValueWrite {
  mapping: OneDbValueMapping;
  rawValue: OneDbWriteValue;
  /** The value of the mapping's qualifier column, such as the datatype IRI of a typed literal. */
  qualifier?: string;
}

export function getOneDbValueMappingByDataTypeId(
  dataTypeId: number,
): OneDbValueMapping | undefined {
  return mappingsById.get(dataTypeId);
}

/**
 * The table of a value and what its column gets. The value is what the parse of its datatype gave
 * (`ValueStorageInput`), so the mapping checks nothing again (#140): it looks the table up by the
 * value's `type` and only converts a value whose column takes another form.
 */
export function resolveOneDbWriteMapping(input: ValueStorageInput): ResolvedValueWrite {
  const mapping = mappingsByType.get(input.type);

  if (!mapping) {
    throw new Error('Unsupported value input');
  }

  const rawValue = COLUMN_VALUES[mapping.columnType](input.value);
  if (!mapping.qualifier) {
    return { mapping, rawValue };
  }
  const qualifier = (input as { datatype?: string; language?: string })[mapping.qualifier.field];
  return { mapping, rawValue, ...(qualifier !== undefined ? { qualifier } : {}) };
}
