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

  it.each(['', 'n', 'nl_NL', 'nl-', '-nl', 'nl--be', 'nl BE', ' nl', 'abcdefghi', '123', 'nl-a', 'en-x', 'nl@be', 'nl"'])(
    'refuses the malformed tag %j',
    (tag) => {
      expect(normalizeLanguageTag(tag)).toBeUndefined();
    },
  );

  it('refuses a tag that is not a string, such as null from a JSON body', () => {
    expect(normalizeLanguageTag(null as unknown as string)).toBeUndefined();
    expect(normalizeLanguageTag(12 as unknown as string)).toBeUndefined();
  });
});
