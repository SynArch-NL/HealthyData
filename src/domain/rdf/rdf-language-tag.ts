// The syntax of a BCP 47 language tag (RFC 5646, section 2.1), compared case-insensitively: a
// langtag, a private-use tag, or one of the irregular grandfathered tags. The regular grandfathered
// tags, such as zh-min-nan, already match the langtag syntax.
const LANGTAG =
  '(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4}|[a-z]{5,8})' + // language, with up to three extlang subtags
  '(?:-[a-z]{4})?' + // script
  '(?:-(?:[a-z]{2}|\\d{3}))?' + // region
  '(?:-(?:[a-z\\d]{5,8}|\\d[a-z\\d]{3}))*' + // variants
  '(?:-[a-wyz\\d](?:-[a-z\\d]{2,8})+)*' + // extensions
  '(?:-x(?:-[a-z\\d]{1,8})+)?'; // private use
const PRIVATE_USE = 'x(?:-[a-z\\d]{1,8})+';
const IRREGULAR =
  'en-gb-oed|i-(?:ami|bnn|default|enochian|hak|klingon|lux|mingo|navajo|pwn|tao|tay|tsu)|sgn-(?:be-fr|be-nl|ch-de)';
const LANGUAGE_TAG = new RegExp(`^(?:${LANGTAG}|${PRIVATE_USE}|${IRREGULAR})$`, 'i');

const VARIANT = /^(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3})$/;

/**
 * A well-formed BCP 47 language tag in lower case, or `undefined` for a tag that is not. Beyond
 * the syntax, RFC 5646 section 2.2.9 forbids a variant subtag or an extension singleton that
 * repeats, compared case-insensitively. RDF compares language tags case-insensitively, so HD
 * stores, matches and returns them in lower case, as RDF 1.2 recommends; `languageTags` only takes
 * lower-case tags.
 */
export function normalizeLanguageTag(tag: string): string | undefined {
  if (typeof tag !== 'string' || !LANGUAGE_TAG.test(tag)) {
    return undefined;
  }

  const normalized = tag.toLowerCase();
  const subtags = normalized.split('-');
  // The extensions start at the first singleton; the private use part (after `x`) has no uniqueness
  // rule.
  const firstSingleton = subtags.findIndex((subtag, index) => index > 0 && subtag.length === 1);
  const privateUse = subtags.indexOf('x');
  const variants = subtags
    .slice(1, firstSingleton === -1 ? undefined : firstSingleton)
    .filter((subtag) => VARIANT.test(subtag));
  const singletons = subtags
    .slice(1, privateUse === -1 ? undefined : privateUse)
    .filter((subtag) => subtag.length === 1);

  return new Set(variants).size === variants.length &&
    new Set(singletons).size === singletons.length
    ? normalized
    : undefined;
}
