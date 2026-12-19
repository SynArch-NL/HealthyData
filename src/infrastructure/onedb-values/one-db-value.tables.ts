import type { LITERAL_DATATYPES } from '../../domain/datatypes/literal-datatypes';

/** The type of the `value` column of a typed value table, as an array parameter casts to it. */
export type ValueColumnType =
  | 'smallint'
  | 'integer'
  | 'bigint'
  | 'numeric'
  | 'real'
  | 'double precision'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'text'
  | 'boolean'
  | 'bytea';

/**
 * A column of a typed value table that refers to a lookup table and qualifies the value, such as
 * the datatype of a typed literal. The value is unique within its qualifier, and reads return the
 * qualifier under `field`.
 */
export interface OneDbValueQualifier {
  column: string;
  lookupTable: string;
  field: 'datatype' | 'language';
}

/**
 * A typed value table: its row in the `dataTypes` catalog, its name (`dataType` in a response) and
 * the type of its `value` column.
 */
export interface OneDbValueTable {
  readonly dataTypeId: number;
  readonly dataType: string;
  readonly tableName: string;
  readonly columnType: ValueColumnType;
  readonly qualifier?: OneDbValueQualifier;
}

function table<const Name extends string>(
  dataTypeId: number,
  tableName: Name,
  columnType: ValueColumnType,
) {
  return { dataTypeId, dataType: tableName, tableName, columnType } as const;
}

/**
 * The tables of the RDF term kinds beside the rows of the registry (ADR 0002): IRIs, literals of a
 * datatype without a table of its own with their datatype IRI, and language-tagged literals with
 * their tag.
 */
export const TERM_KIND_TABLES = {
  iri: table(14, 'dtIri', 'text'),
  typedLiteral: {
    ...table(15, 'dtTypedLiteral', 'text'),
    qualifier: { column: 'datatypeId', lookupTable: 'literalDatatypes', field: 'datatype' },
  },
  langString: {
    ...table(16, 'dtLangString', 'text'),
    qualifier: { column: 'languageTagId', lookupTable: 'languageTags', field: 'language' },
  },
} as const satisfies Record<string, OneDbValueTable>;

/**
 * The table of each literal datatype of the registry (`LITERAL_DATATYPES`), by its prefixed name
 * (#140). The rows hold no storage, which stays out of `src/domain` (#143); a row without an entry
 * here, or an entry without a row, does not compile. A typed literal of the registry, a row without
 * a legacy name, is kept in the table of typed literals with its IRI. `sql/OneDB Postgres.sql`
 * creates each table and its row of the `dataTypes` catalog, which `tests/onedb-schema.e2e-spec.ts`
 * compares with these entries.
 */
export const LITERAL_TABLES = {
  'xsd:string': table(11, 'dtString', 'text'),
  'xsd:boolean': table(12, 'dtBoolean', 'boolean'),
  'xsd:short': table(1, 'dtShort', 'smallint'),
  'xsd:int': table(2, 'dtInt', 'integer'),
  'xsd:long': table(3, 'dtLong', 'bigint'),
  'xsd:integer': table(5, 'dtInteger', 'numeric'),
  'xsd:decimal': table(4, 'dtDecimal', 'numeric'),
  'xsd:double': table(7, 'dtDouble', 'double precision'),
  'xsd:float': table(6, 'dtFloat', 'real'),
  'xsd:date': table(8, 'dtDate', 'date'),
  'xsd:time': table(9, 'dtTime', 'time'),
  'xsd:anyURI': TERM_KIND_TABLES.typedLiteral,
  'xsd:dateTime': table(10, 'dtDateTime', 'timestamp'),
  'xsd:hexBinary': table(13, 'dtBinary', 'bytea'),
} as const satisfies Record<(typeof LITERAL_DATATYPES)[number]['prefixed'], OneDbValueTable>;
