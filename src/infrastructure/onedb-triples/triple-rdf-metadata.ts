const METADATA_NAMESPACE = 'urn:healthydata:onedb:meta:';

/**
 * HD's own namespace. Until the split of the term kinds into their own tables (ADR 0002), HD recorded
 * the RDF term kind and datatype of an object in annotation triples here; `sql/OneDB Postgres.sql`
 * migrates that state away. The namespace stays reserved for HD: a triple sent to the API whose
 * subject or predicate is in it is refused, so that nothing can masquerade as HD's own records.
 */
export const RESERVED_METADATA_NAMESPACE = METADATA_NAMESPACE;
export const RESERVED_NAMESPACE_MESSAGE = `The ${METADATA_NAMESPACE} namespace is reserved for HD's own use`;

/** Whether a triple's subject or predicate is in the reserved namespace. */
export function isReservedMetadataTriple(subject: unknown, predicate: unknown): boolean {
  return String(subject).startsWith(METADATA_NAMESPACE) || String(predicate).startsWith(METADATA_NAMESPACE);
}
