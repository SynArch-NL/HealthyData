import {
  IRI_TERMS,
  LITERAL_DATATYPES,
  type LiteralDatatype,
  type LiteralRow,
} from '../datatypes/literal-datatypes';
import type { SupportedRdfLiteralDatatype } from '../rdf/rdf-datatype-registry';

/** The datatypes of the legacy `type` field of the API: those of the rows, and `uri`. */
export type TripleRawDatatype =
  | (typeof LITERAL_DATATYPES)[number]['legacyNames'][number]
  | (typeof IRI_TERMS.legacyNames)[number];

const isString = (row: LiteralDatatype): boolean => row.prefixed === 'xsd:string';

/**
 * The legacy names, in the order of the Swagger enums, which clients compare (#140): those of the
 * rows in their order, the untyped `string` after the others, as the legacy list has always had
 * it, and `uri` last.
 */
export const TRIPLE_RAW_DATATYPES: readonly TripleRawDatatype[] = [
  ...LITERAL_DATATYPES.filter((row) => !isString(row)).flatMap<TripleRawDatatype>(
    (row) => row.legacyNames,
  ),
  ...LITERAL_DATATYPES.filter(isString).flatMap<TripleRawDatatype>((row) => row.legacyNames),
  ...IRI_TERMS.legacyNames,
];

const rowOfLegacyName = new Map<string, LiteralRow>(
  LITERAL_DATATYPES.flatMap((row) => row.legacyNames.map((name) => [name, row] as const)),
);

/** The row of a legacy `type`; `undefined` for `uri`, an IRI. */
export function literalDatatypeOfLegacyName(name: TripleRawDatatype): LiteralRow | undefined {
  return rowOfLegacyName.get(name);
}

export const RDF_TERM_TYPES = ['iri', 'literal'] as const;

export type RdfTermType = (typeof RDF_TERM_TYPES)[number];

/**
 * How a parsed component is stored: a legacy datatype, a typed literal of a datatype without a
 * table of its own, or a language-tagged literal.
 */
export type TripleStoredDatatype = TripleRawDatatype | 'typedLiteral' | 'langString';

export type TripleRawValue = boolean | number | string;

/** One component of a triple as HD writes it: a value, and the RDF term it is. */
export interface TripleValueInput {
  type: TripleStoredDatatype;
  value: TripleRawValue;
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
  /** The tag of an `rdf:langString` literal (`type` `langString`), in lower case. */
  language?: string;
}

/** A triple as HD writes it, after the API has parsed its input. */
export interface TripleCreateInput {
  subject: TripleValueInput;
  predicate: TripleValueInput;
  object: TripleValueInput;
}
