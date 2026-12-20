import type { IRI_TERMS, LITERAL_DATATYPES } from '../../domain/datatypes/literal-datatypes';
import type {
  LITERAL_TABLES,
  OneDbValueQualifier,
  TERM_KIND_TABLES,
  ValueColumnType,
} from './one-db-value.tables';

export type { OneDbValueQualifier, ValueColumnType };

/** The name of a typed value table: one of the registry's rows or of a term kind (#140). */
export type OneDbDataTypeName =
  | (typeof LITERAL_TABLES)[keyof typeof LITERAL_TABLES]['tableName']
  | (typeof TERM_KIND_TABLES)[keyof typeof TERM_KIND_TABLES]['tableName'];

export type SupportedPrimitiveValue = boolean | number | string;
export type OneDbWriteValue = SupportedPrimitiveValue | Buffer;
export type StoredPrimitiveValue = SupportedPrimitiveValue | Date | Buffer;

/** The row of the registry with the legacy name `Name`. */
type RowNamed<Name, Row = (typeof LITERAL_DATATYPES)[number]> = Row extends {
  readonly legacyNames: readonly (infer Names)[];
}
  ? Name extends Names
    ? Row
    : never
  : never;

/** The value of each legacy name: what the parse of its row gives, or of an IRI (#140). */
type ParsedValues = {
  [Name in (typeof LITERAL_DATATYPES)[number]['legacyNames'][number]]: ReturnType<
    RowNamed<Name>['parse']
  >;
} & { [Name in (typeof IRI_TERMS.legacyNames)[number]]: ReturnType<typeof IRI_TERMS.parse> };

/**
 * A value to store or look up, as the parse of its datatype gave it (`parseLiteralValue` in
 * `src/domain/datatypes/literal-datatypes.ts`, `IRI_TERMS.parse` for an IRI): in its canonical
 * form, and checked. Its `type` is a legacy name of its row, with the value that row's parse gives:
 * a `short` is a number, a `long` or an `integer` a number where JavaScript holds it exactly and
 * otherwise its canonical digits, a `decimal` a string, a `dateTime` the canonical form in UTC
 * (`YYYY-MM-DDThh:mm:ss.fffZ`), a `hexBinary` upper-case digits. The storage mapping trusts it
 * and writes it as it is (#140), so nothing may build one from input that did not go through that
 * parse.
 */
export type ValueStorageInput =
  | { [Name in keyof ParsedValues]: { type: Name; value: ParsedValues[Name] } }[keyof ParsedValues]
  /** A literal of a datatype without a value table of its own; `datatype` is its absolute IRI. */
  | { type: 'typedLiteral'; value: string; datatype: string }
  /**
   * A language-tagged literal (rdf:langString); `language` is its well-formed BCP 47 tag in lower
   * case.
   */
  | { type: 'langString'; value: string; language: string };

/** A typed value table, as `ONE_DB_VALUE_MAPPINGS` lists it. */
export interface OneDbValueMapping {
  dataTypeId: number;
  dataType: OneDbDataTypeName;
  tableName: OneDbDataTypeName;
  columnType: ValueColumnType;
  qualifier?: OneDbValueQualifier;
}

export interface ValueReadResult {
  valueListId: string;
  dataTypeId: number;
  dataType: OneDbDataTypeName;
  rawValue: SupportedPrimitiveValue;
  /** The datatype IRI of a `dtTypedLiteral` value. */
  datatype?: string;
  /** The language tag of a `dtLangString` value, in lower case. */
  language?: string;
}
