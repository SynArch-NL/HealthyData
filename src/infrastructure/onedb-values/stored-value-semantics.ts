import { LANG_STRING_LITERALS } from '../../domain/datatypes/literal-datatypes';
import {
  isSupportedRdfLiteralDatatype,
  rdfDatatypeIriToPrefixed,
} from '../../domain/rdf/rdf-datatype-registry';
import type { RdfTermSemantics } from '../../domain/rdf/rdf-term-semantics';
import { LITERAL_TABLES, TERM_KIND_TABLES } from './one-db-value.tables';
import type { ValueReadResult } from './one-db-value.types';

/** The datatype of the literals of each table that holds those of one row of the registry. */
const datatypesByTable = new Map<string, string>(
  Object.entries(LITERAL_TABLES)
    .filter(([, table]) => table !== TERM_KIND_TABLES.typedLiteral)
    .map(([prefixed, table]) => [table.tableName, prefixed]),
);

/**
 * The RDF term that a stored value is: each typed value table holds one term kind (ADR 0002), so
 * the table decides (#140): `dtIri` holds IRIs, the table of a row of the registry its literals,
 * `dtTypedLiteral` literals with the datatype IRI it stores beside them, and `dtLangString`
 * language-tagged literals with their tag.
 */
export function inferRdfSemanticsFromStoredValue(storedValue: ValueReadResult): RdfTermSemantics {
  switch (storedValue.dataType) {
    case TERM_KIND_TABLES.iri.tableName:
      return { rdfTermType: 'iri' };
    case TERM_KIND_TABLES.typedLiteral.tableName: {
      // A datatype of the registry by its prefixed name, as the API names it; another one, which
      // only SQL outside the API stores, by its IRI, as the validator names it (#140). A literal
      // without a datatype is an xsd:string, and so is one whose datatype IRI is spelled like a
      // prefixed name of the registry (the absolute IRI `xsd:boolean`): a name of the registry
      // always means its own datatype, which that IRI is not.
      const datatype = storedValue.datatype;
      const compacted = datatype === undefined ? undefined : rdfDatatypeIriToPrefixed(datatype);
      return {
        rdfTermType: 'literal',
        rdfDatatype:
          compacted ??
          (datatype === undefined || isSupportedRdfLiteralDatatype(datatype)
            ? 'xsd:string'
            : datatype),
      };
    }
    case TERM_KIND_TABLES.langString.tableName:
      return {
        rdfTermType: 'literal',
        rdfDatatype: LANG_STRING_LITERALS.prefixed,
        ...(storedValue.language !== undefined ? { language: storedValue.language } : {}),
      };
  }
  const datatype = datatypesByTable.get(storedValue.dataType);
  if (datatype === undefined) {
    throw new Error(`${storedValue.dataType} is no typed value table of HD`);
  }
  return { rdfTermType: 'literal', rdfDatatype: datatype };
}
