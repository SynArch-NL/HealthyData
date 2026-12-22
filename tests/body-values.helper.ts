// The forms of the triples and components that bound the JSON values of a request body
// (src/api/request-body-values.ts): the largest, with the most values, and the densest, with the
// fewest bytes per value. tests/request-body-values.spec.ts counts them against the constants, and
// tests/request-bounds.e2e-spec.ts shows that HD takes them.

/**
 * The JSON values in `value`, itself included, each object, array, string, number, boolean and
 * null once, and how many of them are objects or arrays.
 */
export function countJson(value: unknown): { values: number; containers: number } {
  if (typeof value !== 'object' || value === null) return { values: 1, containers: 0 };
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.reduce<{ values: number; containers: number }>(
    (total, child) => {
      const counted = countJson(child);
      return {
        values: total.values + counted.values,
        containers: total.containers + counted.containers,
      };
    },
    { values: 1, containers: 1 },
  );
}

/** A component of the most values: a language-tagged literal with its datatype. */
export const largestComponent = (index: number) => ({
  termType: 'literal',
  value: `v${index}`,
  datatype: 'rdf:langString',
  language: 'nl',
});

/**
 * An `in` value of a JSON shape of the most values: the component of the most values, with the two
 * fields it leaves out as `null`, which an `in` value takes.
 */
export const largestInValue = (index: number) => ({
  ...largestComponent(index),
  type: null,
  term: null,
});

/** An IRI of the most values, in the legacy form. */
const largestIri = (iri: string) => ({ type: 'uri', value: iri });

/** A triple of the most values. */
export const largestTriple = (index: number) => ({
  subject: largestIri(`https://example.org/Largest/${index}`),
  predicate: { termType: 'iri', value: 'https://example.org/largest/label' },
  object: largestComponent(index),
});

/**
 * A component with all six fields, which the ValidationPipe takes and the parse refuses: an item of
 * a best-effort batch with three of them fails alone.
 */
const fullComponent = (index: number) => ({
  type: 'uri',
  value: `https://example.org/Full/${index}`,
  term: `<https://example.org/Full/${index}>`,
  termType: 'iri',
  datatype: 'xsd:string',
  language: 'nl',
});

/** An item of a best-effort batch of the most values. */
export const largestBestEffortItem = (index: number) => ({
  subject: fullComponent(index),
  predicate: fullComponent(index),
  object: fullComponent(index),
});

/**
 * An item of a best-effort batch of the most values in the fewest bytes per value: no such item
 * that the ValidationPipe takes has fewer.
 */
export const DENSEST_BEST_EFFORT_ITEM = {
  subject: { type: '', value: 0, term: '', termType: '', datatype: '', language: '' },
  predicate: { type: '', value: 0, term: '', termType: '', datatype: '', language: '' },
  object: { type: '', value: 0, term: '', termType: '', datatype: '', language: '' },
};

/** The triple of the fewest bytes per value. */
export const DENSEST_TRIPLE = {
  subject: { term: '<a:>' },
  predicate: { term: '<a:>' },
  object: { term: '1' },
};

/** A property of a JSON shape of the most values, with `values` in values. */
export const largestShapeProperty = (values: number) => ({
  path: 'https://example.org/largest/label',
  class: 'https://example.org/Label',
  datatype: 'xsd:string',
  nodeKind: 'sh:Literal',
  in: Array.from({ length: values }, (_, index) => largestInValue(index)),
  minCount: 0,
  maxCount: 1,
});
