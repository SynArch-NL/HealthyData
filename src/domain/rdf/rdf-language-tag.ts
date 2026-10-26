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

/**
 * A well-formed BCP 47 language tag in lower case, or `undefined` for a tag that is not. RDF
 * compares language tags case-insensitively, so HD stores, matches and returns them in lower case,
 * as RDF 1.2 recommends; `languageTags` only takes lower-case tags.
 */
export function normalizeLanguageTag(tag: string): string | undefined {
  return typeof tag === 'string' && LANGUAGE_TAG.test(tag) ? tag.toLowerCase() : undefined;
}
