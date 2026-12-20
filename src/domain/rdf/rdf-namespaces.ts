/**
 * The namespaces of the datatypes of the registry, declared once in `src/`. The registry's rows
 * build their IRIs with them (`src/domain/datatypes/literal-datatypes.ts`), and the domain expands
 * and compacts a datatype IRI through those rows (`rdf-datatype-registry.ts`), not with a prefix.
 */
export const XSD_NAMESPACE = 'http://www.w3.org/2001/XMLSchema#';
export const RDF_NAMESPACE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
