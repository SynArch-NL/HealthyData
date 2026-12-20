// The terms and triples of the RDF input style (`{ term }`) that the e2e suites send.

/** An IRI as a term of the RDF input style. */
export const iri = (value: string) => ({ term: `<${value}>` });

/** A triple of IRIs; with `literal`, its object is the `xsd:string` literal `o`. */
export const t = (s: string, p: string, o: string, literal = false) => ({
  subject: iri(s),
  predicate: iri(p),
  object: literal ? { term: JSON.stringify(o) } : iri(o),
});
