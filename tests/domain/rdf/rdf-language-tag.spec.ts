import { describe, expect, it } from 'vitest';

import { normalizeLanguageTag } from '../../../src/domain/rdf/rdf-language-tag';

describe('RDF language tags', () => {
  it.each([
    ['nl', 'nl'],
    ['EN', 'en'],
    ['en-GB', 'en-gb'],
    ['nl-BE', 'nl-be'],
    ['es-419', 'es-419'],
    ['zh-Hant-TW', 'zh-hant-tw'],
    ['sr-Latn-RS', 'sr-latn-rs'],
    ['de-CH-1996', 'de-ch-1996'],
    ['zh-yue-HK', 'zh-yue-hk'],
    ['en-a-bbb-x-a-ccc', 'en-a-bbb-x-a-ccc'],
    ['x-private', 'x-private'],
    ['i-klingon', 'i-klingon'],
    ['en-GB-oed', 'en-gb-oed'],
    ['zh-min-nan', 'zh-min-nan'],
  ])('accepts the well-formed BCP 47 tag %s as %s', (tag, normalized) => {
    expect(normalizeLanguageTag(tag)).toBe(normalized);
  });

  it.each([
    ['de-1901-1996', 'de-1901-1996'],
    ['en-a-foo-b-bar', 'en-a-foo-b-bar'],
    ['x-a-a', 'x-a-a'],
    ['en-x-a-a', 'en-x-a-a'],
  ])('accepts distinct variants and singletons in %s', (tag, normalized) => {
    expect(normalizeLanguageTag(tag)).toBe(normalized);
  });

  // RFC 5646 section 2.2.9: no repeated variant, no repeated extension singleton, whatever the case.
  it.each([
    'de-1901-1901',
    'de-1901-1996-1901',
    'en-a-foo-a-bar',
    'en-a-foo-A-bar',
    'en-A-foo-a-bar-x-y',
  ])('refuses the repeated subtag in %s', (tag) => {
    expect(normalizeLanguageTag(tag)).toBeUndefined();
  });

  it.each([
    '',
    'n',
    'nl_NL',
    'nl-',
    '-nl',
    'nl--be',
    'nl BE',
    ' nl',
    'abcdefghi',
    '123',
    'nl-a',
    'en-x',
    'nl@be',
    'nl"',
  ])('refuses the malformed tag %j', (tag) => {
    expect(normalizeLanguageTag(tag)).toBeUndefined();
  });

  it('refuses a tag that is not a string, such as null from a JSON body', () => {
    expect(normalizeLanguageTag(null as unknown as string)).toBeUndefined();
    expect(normalizeLanguageTag(12 as unknown as string)).toBeUndefined();
  });
});
