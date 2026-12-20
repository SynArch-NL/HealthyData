import {
  LANG_STRING_LITERALS,
  LITERAL_DATATYPES,
  type LiteralRow,
} from '../datatypes/literal-datatypes';
import { InvalidValueError } from '../invalid-value.error';

/** The prefixed name of a datatype the API takes: a row of the registry, or `rdf:langString`. */
export type SupportedRdfLiteralDatatype =
  (typeof LITERAL_DATATYPES)[number]['prefixed'] | typeof LANG_STRING_LITERALS.prefixed;

/**
 * The literal datatypes that the API takes, by prefixed name: the rows of the registry in their
 * order, then `rdf:langString`. The Swagger enums list them in this order (#140).
 */
export const SUPPORTED_RDF_LITERAL_DATATYPES: readonly SupportedRdfLiteralDatatype[] = [
  ...LITERAL_DATATYPES.map((row) => row.prefixed),
  LANG_STRING_LITERALS.prefixed,
];

const datatypes: readonly { prefixed: SupportedRdfLiteralDatatype; iri: string }[] = [
  ...LITERAL_DATATYPES,
  LANG_STRING_LITERALS,
];
const iriOfPrefixed = new Map(datatypes.map(({ prefixed, iri }) => [prefixed as string, iri]));
const prefixedOfIri = new Map(datatypes.map(({ prefixed, iri }) => [iri, prefixed]));
/** A datatype as a request names it: its prefixed name, or its IRI in `<…>`. */
const prefixedOfToken = new Map(
  datatypes.flatMap(({ prefixed, iri }) => [
    [prefixed as string, prefixed],
    [`<${iri}>`, prefixed],
  ]),
);
const rowOfPrefixed = new Map<string, LiteralRow>(
  LITERAL_DATATYPES.map((row) => [row.prefixed, row]),
);
const rowOfIri = new Map<string, LiteralRow>(LITERAL_DATATYPES.map((row) => [row.iri, row]));

export function normalizeRdfDatatype(datatypeToken: string): SupportedRdfLiteralDatatype {
  const normalizedToken = datatypeToken.trim();

  if (normalizedToken.length === 0) {
    throw new InvalidValueError('RDF literal datatypes must not be empty');
  }

  const datatype = prefixedOfToken.get(normalizedToken);
  if (datatype === undefined) {
    throw new InvalidValueError(
      `Unsupported RDF literal datatype ${normalizedToken}. Supported datatypes are ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}`,
    );
  }
  return datatype;
}

/** Whether `name` is the prefixed name of a literal datatype that the API takes. */
export function isSupportedRdfLiteralDatatype(name: string): name is SupportedRdfLiteralDatatype {
  return iriOfPrefixed.has(name);
}

/** The IRI of a datatype of the registry: the expansion of its prefixed name. */
export function rdfDatatypeToIri(datatype: SupportedRdfLiteralDatatype): string {
  const iri = iriOfPrefixed.get(datatype);
  if (iri === undefined) {
    throw new Error(`${datatype} is no datatype of the registry`);
  }
  return iri;
}

/**
 * The IRI of a datatype as `RdfTermSemantics` names it: the expansion of a prefixed name of the
 * registry, or the absolute IRI of another datatype as it is.
 */
export function rdfDatatypeNameToIri(name: string): string {
  return iriOfPrefixed.get(name) ?? name;
}

/** The prefixed name of a datatype IRI of the registry, its compaction; `undefined` for another. */
export function rdfDatatypeIriToPrefixed(iri: string): SupportedRdfLiteralDatatype | undefined {
  return prefixedOfIri.get(iri);
}

/** The row of a prefixed name; `undefined` for `rdf:langString`, which has none. */
export function literalDatatypeOfPrefixed(
  prefixed: SupportedRdfLiteralDatatype,
): LiteralRow | undefined {
  return rowOfPrefixed.get(prefixed);
}

/** The row of a datatype IRI; `undefined` for any other datatype. */
export function literalDatatypeOfIri(iri: string): LiteralRow | undefined {
  return rowOfIri.get(iri);
}
