import type { AppConfig } from '../config/env.schema';

/** The JSON values of a part of a body, and how many of them are objects or arrays. */
export interface BodyValues {
  values: number;
  containers: number;
}

/**
 * The most JSON values of a triple that HD takes, the item object included: an IRI subject and
 * predicate of three each (`{ "type": "uri", "value": … }` or `{ "termType": "iri", "value": … }`),
 * and an object of at most `COMPONENT_MAX`. Four of them are objects: the item and its components.
 */
export const TRIPLE_MAX: BodyValues = { values: 1 + 3 + 3 + 5, containers: 4 };

/**
 * The most JSON values of a component that HD takes: a language-tagged literal with its datatype,
 * `{ "termType": "literal", "value": …, "datatype": "rdf:langString", "language": … }`. The same
 * holds for an object of a subject search; a component refuses a field that is `null`.
 */
export const COMPONENT_MAX: BodyValues = { values: 5, containers: 1 };

/**
 * The most JSON values of an `in` value of a JSON shape that HD takes: one with each of its six
 * fields. They are `@IsOptional()`, which lets `null` through, and the mapper leaves out a
 * `type`, `term`, `termType` or `datatype` that is `null`, so the language-tagged literal of
 * `COMPONENT_MAX` is taken with `"type": null` and `"term": null` beside it.
 */
export const IN_VALUE_MAX: BodyValues = { values: 7, containers: 1 };

/**
 * The most JSON values of an item of a best-effort batch that HD takes: an item whose components
 * have all six fields of `TripleComponentDto`, seven values each with the component. The
 * ValidationPipe takes such an item, and its parse refuses it, which in a best-effort batch fails
 * that item only. Four of them are objects, as in `TRIPLE_MAX`. Such items can have fewer bytes
 * per value than `TRIPLE_MIN_BYTES_PER` (`{"subject":{},"predicate":{},"object":{}}`), so the body
 * limit does not bound their count; `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS`, at most 10,000, does.
 */
export const BEST_EFFORT_ITEM_MAX: BodyValues = { values: 1 + 3 * 7, containers: 4 };

/**
 * The fewest bytes of JSON per value, and per object, of the triples of a body that HD takes. The
 * densest triple, `{"subject":{"term":"<a:>"},"predicate":{"term":"<a:>"},"object":{"term":"1"}}`
 * with its comma in an array, has 78 bytes for 7 values, of which 4 objects; every other form has
 * more bytes per value, and the same 4 objects.
 */
export const TRIPLE_MIN_BYTES_PER: BodyValues = { values: 11, containers: 19 };

/**
 * A pattern of a subject search beside its objects: the pattern, its predicate, counted as a
 * component, and the array of its objects.
 */
const PATTERN_MAX: BodyValues = {
  values: 1 + COMPONENT_MAX.values + 1,
  containers: 1 + COMPONENT_MAX.containers + 1,
};

/**
 * A property of a JSON shape beside its `in` values: the property and its seven fields (`path`,
 * `class`, `datatype`, `nodeKind`, `in`, `minCount`, `maxCount`), of which `in` is an array.
 */
const SHAPE_PROPERTY_MAX: BodyValues = { values: 1 + 7, containers: 2 };

/** A deletion of a transaction: its ID. */
const DELETION: BodyValues = { values: 1, containers: 0 };

/**
 * The values of a body beside those its arrays hold at their maxima: at most seven, in the body of
 * a JSON shape, with room.
 */
export const BODY_VALUES_MARGIN: BodyValues = { values: 100, containers: 100 };

/** The settings that bound the values of a request body. */
export type BodyValueSettings = Pick<
  AppConfig,
  | 'TRIPLE_BATCH_MAX_ITEMS'
  | 'TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS'
  | 'TRIPLE_TRANSACTION_MAX_INSERTS'
  | 'TRIPLE_TRANSACTION_MAX_DELETES'
  | 'TRIPLE_SEARCH_MAX_PATTERNS'
  | 'TRIPLE_SEARCH_MAX_OBJECTS'
  | 'VALIDATION_SHAPE_MAX_PROPERTIES'
  | 'VALIDATION_SHAPE_MAX_IN_VALUES'
>;

const times = (count: number, each: BodyValues): BodyValues => ({
  values: count * each.values,
  containers: count * each.containers,
});

const largest = (...parts: BodyValues[]): BodyValues => ({
  values: Math.max(...parts.map((part) => part.values)),
  containers: Math.max(...parts.map((part) => part.containers)),
});

const sum = (...parts: BodyValues[]): BodyValues => ({
  values: parts.reduce((total, part) => total + part.values, 0),
  containers: parts.reduce((total, part) => total + part.containers, 0),
});

/**
 * The most JSON values, and of them objects and arrays, of the body of each route that takes one,
 * by its method and route pattern, that HD takes by its settings and its body limit.
 * `limitJsonBodies` refuses a body with more before it is validated (#251), so that the validation
 * of a body costs work in proportion to what its route takes. Each is what the arrays of the route
 * hold at their maxima, plus `BODY_VALUES_MARGIN`:
 *
 * - one triple, `TRIPLE_MAX`;
 * - the triples of a batch or of a transaction, `TRIPLE_MAX` for each up to their maximum, but no
 *   more than one per `TRIPLE_MIN_BYTES_PER` bytes of the body limit, and the IDs of the deletions
 *   of a transaction; for a batch, at least `BEST_EFFORT_ITEM_MAX` for each item of a best-effort
 *   batch at its maximum, which the body limit does not bound;
 * - the patterns and the objects of a subject search;
 * - the properties and the `in` values of a JSON shape.
 *
 * tests/request-body-values.spec.ts checks that these are the routes whose handler takes a body.
 */
export function bodyValuesByRoute(
  settings: BodyValueSettings,
  bodyLimit: number,
): ReadonlyMap<string, BodyValues> {
  const triples = (count: number): BodyValues => ({
    values: Math.min(
      count * TRIPLE_MAX.values,
      Math.floor(bodyLimit / TRIPLE_MIN_BYTES_PER.values),
    ),
    containers: Math.min(
      count * TRIPLE_MAX.containers,
      Math.floor(bodyLimit / TRIPLE_MIN_BYTES_PER.containers),
    ),
  });
  const routes: [string, BodyValues][] = [
    ['POST /triples', TRIPLE_MAX],
    [
      'POST /triples/batch',
      largest(
        triples(settings.TRIPLE_BATCH_MAX_ITEMS),
        times(settings.TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS, BEST_EFFORT_ITEM_MAX),
      ),
    ],
    [
      'POST /triples/transaction',
      sum(
        triples(settings.TRIPLE_TRANSACTION_MAX_INSERTS),
        times(settings.TRIPLE_TRANSACTION_MAX_DELETES, DELETION),
      ),
    ],
    [
      'POST /triples/subjects/search',
      sum(
        times(settings.TRIPLE_SEARCH_MAX_PATTERNS, PATTERN_MAX),
        times(settings.TRIPLE_SEARCH_MAX_OBJECTS, COMPONENT_MAX),
      ),
    ],
    [
      'POST /validation/subjects/:subjectValueListId',
      sum(
        times(settings.VALIDATION_SHAPE_MAX_PROPERTIES, SHAPE_PROPERTY_MAX),
        times(settings.VALIDATION_SHAPE_MAX_IN_VALUES, IN_VALUE_MAX),
      ),
    ],
  ];
  return new Map(routes.map(([route, values]) => [route, sum(BODY_VALUES_MARGIN, values)]));
}

/**
 * The largest of `bodyValuesByRoute`: the limit of a body of a route that takes none, such as
 * `POST /validation/dataset`, which reads no body.
 */
export function maxBodyValues(settings: BodyValueSettings, bodyLimit: number): BodyValues {
  const routes = [...bodyValuesByRoute(settings, bodyLimit).values()];
  return {
    values: Math.max(...routes.map((route) => route.values)),
    containers: Math.max(...routes.map((route) => route.containers)),
  };
}
