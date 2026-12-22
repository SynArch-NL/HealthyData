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
 * holds for an object of a subject search and an `in` value of a JSON shape.
 */
export const COMPONENT_MAX: BodyValues = { values: 5, containers: 1 };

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
  | 'TRIPLE_TRANSACTION_MAX_INSERTS'
  | 'TRIPLE_TRANSACTION_MAX_DELETES'
  | 'TRIPLE_SEARCH_MAX_PATTERNS'
  | 'TRIPLE_SEARCH_MAX_OBJECTS'
  | 'VALIDATION_SHAPE_MAX_PROPERTIES'
  | 'VALIDATION_SHAPE_MAX_IN_VALUES'
>;

/**
 * The most JSON values, and of them objects and arrays, of a request body that HD takes by its
 * settings and its body limit. `limitJsonBodies` refuses a body with more before it is validated
 * (#251), so that the validation of a body costs work in proportion to what HD takes. Each is the
 * largest of what the arrays of a route hold at their maxima, plus `BODY_VALUES_MARGIN`:
 *
 * - the triples of a batch or of a transaction, `TRIPLE_MAX` for each of the larger of their
 *   maxima but no more than one per `TRIPLE_MIN_BYTES_PER` bytes of the body limit, and the IDs of
 *   the deletions of a transaction;
 * - the patterns and the objects of a subject search;
 * - the properties and the `in` values of a JSON shape.
 */
export function maxBodyValues(settings: BodyValueSettings, bodyLimit: number): BodyValues {
  const most = (kind: keyof BodyValues): number => {
    const triples =
      Math.min(
        Math.max(settings.TRIPLE_BATCH_MAX_ITEMS, settings.TRIPLE_TRANSACTION_MAX_INSERTS) *
          TRIPLE_MAX[kind],
        Math.floor(bodyLimit / TRIPLE_MIN_BYTES_PER[kind]),
      ) +
      settings.TRIPLE_TRANSACTION_MAX_DELETES * DELETION[kind];
    const search =
      settings.TRIPLE_SEARCH_MAX_PATTERNS * PATTERN_MAX[kind] +
      settings.TRIPLE_SEARCH_MAX_OBJECTS * COMPONENT_MAX[kind];
    const shape =
      settings.VALIDATION_SHAPE_MAX_PROPERTIES * SHAPE_PROPERTY_MAX[kind] +
      settings.VALIDATION_SHAPE_MAX_IN_VALUES * COMPONENT_MAX[kind];
    return BODY_VALUES_MARGIN[kind] + Math.max(triples, search, shape);
  };
  return { values: most('values'), containers: most('containers') };
}
