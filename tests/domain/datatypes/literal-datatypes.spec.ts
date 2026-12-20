import { describe, expect, it } from 'vitest';

import {
  LEXICAL_PATTERNS,
  trimXsdWhitespace,
} from '../../../src/domain/datatypes/lexical-patterns';
import {
  IRI_TERMS,
  LANG_STRING_LITERALS,
  LITERAL_DATATYPES,
  parseLiteralValue,
  type LiteralDatatype,
  type LiteralValue,
} from '../../../src/domain/datatypes/literal-datatypes';
import { InvalidValueError } from '../../../src/domain/invalid-value.error';
import {
  literalDatatypeOfLegacyName,
  TRIPLE_RAW_DATATYPES,
} from '../../../src/domain/triples/triple-values';
import {
  literalDatatypeOfIri,
  literalDatatypeOfPrefixed,
  normalizeRdfDatatype,
  rdfDatatypeIriToPrefixed,
  rdfDatatypeNameToIri,
  rdfDatatypeToIri,
  SUPPORTED_RDF_LITERAL_DATATYPES,
} from '../../../src/domain/rdf/rdf-datatype-registry';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const datatype = (prefixed: string): LiteralDatatype =>
  literalDatatypeOfPrefixed(prefixed as never)!;
const parse = (prefixed: string, value: LiteralValue) =>
  parseLiteralValue(datatype(prefixed), value, 'object.value');
const refusal = (prefixed: string, value: LiteralValue): string => {
  try {
    parse(prefixed, value);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidValueError);
    return (error as Error).message;
  }
  throw new Error(`${prefixed} took ${JSON.stringify(value)}`);
};

describe('the registry of literal datatypes (#140)', () => {
  it('has one row per literal datatype, named the ways the API names it', () => {
    expect(LITERAL_DATATYPES.map((row) => row.prefixed)).toEqual([
      'xsd:string',
      'xsd:boolean',
      'xsd:short',
      'xsd:int',
      'xsd:long',
      'xsd:integer',
      'xsd:decimal',
      'xsd:double',
      'xsd:float',
      'xsd:date',
      'xsd:time',
      'xsd:anyURI',
      'xsd:dateTime',
      'xsd:hexBinary',
    ]);
    for (const row of LITERAL_DATATYPES) {
      expect(row.iri).toBe(`${XSD}${row.prefixed.slice('xsd:'.length)}`);
      expect(literalDatatypeOfIri(row.iri)).toBe(row);
      expect(literalDatatypeOfPrefixed(row.prefixed)).toBe(row);
      expect(SUPPORTED_RDF_LITERAL_DATATYPES).toContain(row.prefixed);
      expect(rdfDatatypeToIri(row.prefixed)).toBe(row.iri);
      expect(rdfDatatypeIriToPrefixed(row.iri)).toBe(row.prefixed);
      expect(normalizeRdfDatatype(` <${row.iri}> `)).toBe(row.prefixed);
      expect(normalizeRdfDatatype(row.prefixed)).toBe(row.prefixed);
      // A row has a legacy name, or is a typed literal.
      expect(row.storedAs).toBe(row.legacyNames[0] ?? 'typedLiteral');
    }
    expect(literalDatatypeOfLegacyName('numeric')).toBe(datatype('xsd:decimal'));
    expect(datatype('xsd:decimal').storedAs).toBe('decimal');
    expect(datatype('xsd:anyURI').storedAs).toBe('typedLiteral');
    // Every legacy type names an IRI or one row.
    for (const name of TRIPLE_RAW_DATATYPES)
      expect(
        [
          literalDatatypeOfLegacyName(name),
          (IRI_TERMS.legacyNames as readonly string[]).includes(name) || undefined,
        ].filter(Boolean).length,
        name,
      ).toBe(1);
    expect(literalDatatypeOfPrefixed(LANG_STRING_LITERALS.prefixed)).toBeUndefined();
  });

  // The lists derive from the rows (#140), in the order of the Swagger enums, which clients compare.
  it('gives the lists of the API in the order of the Swagger enums', () => {
    expect(SUPPORTED_RDF_LITERAL_DATATYPES).toEqual([
      'xsd:string',
      'xsd:boolean',
      'xsd:short',
      'xsd:int',
      'xsd:long',
      'xsd:integer',
      'xsd:decimal',
      'xsd:double',
      'xsd:float',
      'xsd:date',
      'xsd:time',
      'xsd:anyURI',
      'xsd:dateTime',
      'xsd:hexBinary',
      'rdf:langString',
    ]);
    expect(TRIPLE_RAW_DATATYPES).toEqual([
      'boolean',
      'short',
      'int',
      'long',
      'integer',
      'decimal',
      'numeric',
      'double',
      'float',
      'date',
      'time',
      'dateTime',
      'hexBinary',
      'string',
      'uri',
    ]);
  });

  it('expands and compacts the IRIs of the datatypes through the rows', () => {
    const langString = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
    expect(rdfDatatypeToIri('rdf:langString')).toBe(langString);
    expect(rdfDatatypeIriToPrefixed(langString)).toBe('rdf:langString');
    expect(normalizeRdfDatatype(`<${langString}>`)).toBe('rdf:langString');
    // A datatype IRI of the XSD namespace that is no row is none of the registry.
    expect(rdfDatatypeIriToPrefixed(`${XSD}gYear`)).toBeUndefined();
    expect(() => normalizeRdfDatatype('xsd:gYear')).toThrow(
      'Unsupported RDF literal datatype xsd:gYear. Supported datatypes are xsd:string, xsd:boolean, xsd:short, xsd:int, xsd:long, xsd:integer, xsd:decimal, xsd:double, xsd:float, xsd:date, xsd:time, xsd:anyURI, xsd:dateTime, xsd:hexBinary, rdf:langString',
    );
    expect(() => normalizeRdfDatatype(`<${XSD}gYear>`)).toThrow(InvalidValueError);
    expect(() => normalizeRdfDatatype(' ')).toThrow('RDF literal datatypes must not be empty');
    // The name of a datatype that HD reads back: a prefixed name of the registry, or another IRI.
    expect(rdfDatatypeNameToIri('xsd:date')).toBe(`${XSD}date`);
    expect(rdfDatatypeNameToIri('urn:example:datatype')).toBe('urn:example:datatype');
  });

  // The canonical form is what HD reads back, and the validator looks a stored literal up by it.
  it.each([
    ['xsd:string', ' a  b ', ' a  b '],
    ['xsd:boolean', '1', 'true'],
    ['xsd:boolean', ' false\n', 'false'],
    ['xsd:short', '+007', '7'],
    ['xsd:int', '-0', '0'],
    ['xsd:long', '9223372036854775807', '9223372036854775807'],
    ['xsd:integer', '00123456789012345678901', '123456789012345678901'],
    ['xsd:decimal', '+067890.500', '67890.5'],
    ['xsd:decimal', '1.', '1'],
    ['xsd:decimal', '.5', '0.5'],
    ['xsd:decimal', '-0.0', '0'],
    ['xsd:double', '1E3', '1000'],
    ['xsd:double', '1.e-2', '0.01'],
    ['xsd:double', '1e21', '1e+21'],
    ['xsd:float', '-.5', '-0.5'],
    ['xsd:date', '2026-04-15', '2026-04-15'],
    ['xsd:time', '13:45:00.100', '13:45:00.1'],
    ['xsd:time', '13:45:00.100000', '13:45:00.1'],
    // Only the trailing zeros go, not a zero inside the fraction (#122).
    ['xsd:time', '13:45:00.120300', '13:45:00.1203'],
    ['xsd:time', '13:45:00.000', '13:45:00'],
    ['xsd:dateTime', '2026-04-15T15:45:00+02:00', '2026-04-15T13:45:00.000Z'],
    ['xsd:hexBinary', '0aFf', '0AFF'],
    ['xsd:anyURI', ' ../a ', '../a'],
  ])(
    'gives the %s %j the canonical form %j, which parses to the same value',
    (name, form, canonical) => {
      const row = datatype(name);
      const value = parse(name, form);
      expect(row.canonical(value)).toBe(canonical);
      expect(parse(name, row.canonical(value))).toEqual(value);
    },
  );

  it('removes XSD whitespace at both ends, for every datatype but xsd:string', () => {
    expect(trimXsdWhitespace('\t a \r\n  b \n')).toBe('a \r\n  b');
    expect(trimXsdWhitespace(' \n')).toBe('');
    expect(trimXsdWhitespace('\u00a0a\ufeff')).toBe('\u00a0a\ufeff');
    expect(parse('xsd:integer', '\n 42\t')).toBe(42);
    expect(parse('xsd:date', ' 2026-04-15\r\n')).toBe('2026-04-15');
    expect(parse('xsd:string', '\n 42\t')).toBe('\n 42\t');
    // XSD's whitespace is space, tab, line feed and carriage return: a no-break space stays.
    expect(refusal('xsd:boolean', '\u00a0true')).toBe(
      'object.value must be a valid xsd:boolean lexical form: true, false, 1 or 0',
    );
    // No lexical form but a string's holds whitespace inside, so XSD's collapse gives the same verdict.
    expect(refusal('xsd:integer', '4 2')).toBe('object.value must be a whole-number string');
    expect(refusal('xsd:boolean', ' tr\tue ')).toBe(
      'object.value must be a valid xsd:boolean lexical form: true, false, 1 or 0',
    );
  });

  // Replacing every run of whitespace took about half a second on 8 MiB of " a"; an end-anchored
  // regex such as /[\t\n\r ]+$/ would take seconds on a long run of spaces (#140).
  it('removes the whitespace at the ends in linear time, also of a value of many runs or one long run', () => {
    const size = 8 * 1024 * 1024;
    const started = performance.now();
    expect(refusal('xsd:integer', ' a'.repeat(size / 2))).toBe(
      'object.value must be a whole-number string',
    );
    expect(refusal('xsd:double', `${' '.repeat(size)}1 a`)).toBe(
      'object.value must be a finite double lexical form',
    );
    expect(parse('xsd:integer', `${' '.repeat(size)}1${'\t'.repeat(size)}`)).toBe(1);
    // A run inside, which an end-anchored regex tries from each of its positions: seconds for this one.
    expect(refusal('xsd:integer', `1${' '.repeat(64 * 1024)}a`)).toBe(
      'object.value must be a whole-number string',
    );
    expect(performance.now() - started).toBeLessThan(250);
  });

  // The owner's decision 2 of #140: XSD's four forms, case-sensitive; a JSON boolean in the legacy style.
  it('takes true, false, 1 and 0 as a boolean, and a JSON boolean, and nothing else', () => {
    expect(['true', 'false', '1', '0'].map((form) => parse('xsd:boolean', form))).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(parse('xsd:boolean', true)).toBe(true);
    expect(parse('xsd:boolean', false)).toBe(false);
    for (const form of ['TRUE', 'True', 'FALSE', 'yes', 't', '01', '', '+1'])
      expect(refusal('xsd:boolean', form), form).toBe(
        'object.value must be a valid xsd:boolean lexical form: true, false, 1 or 0',
      );
    expect(refusal('xsd:boolean', 1)).toBe('object.value must be a boolean-compatible value');
  });

  // The owner's decision 3 of #140: the lexical form decides, not JavaScript's Number(), which reads
  // these as finite numbers (0x1F is 31): HD stored them before.
  it.each(['0x1F', '0b11', '0o7', ' 0X1f '])(
    'refuses the double and the float %j, which Number() reads as a number',
    (form) => {
      expect(refusal('xsd:double', form)).toBe('object.value must be a finite double lexical form');
      expect(refusal('xsd:float', form)).toBe('object.value must be a finite float lexical form');
    },
  );

  // Number() gives these NaN or an infinity, which HD refused before as well (#182).
  it.each(['Infinity', '-Infinity', 'INF', '-INF', 'NaN', '1_000', '1e', 'e3', '.', '1,5'])(
    'refuses the double and the float %j, which is no finite XSD form',
    (form) => {
      expect(refusal('xsd:double', form)).toBe('object.value must be a finite double lexical form');
      expect(refusal('xsd:float', form)).toBe('object.value must be a finite float lexical form');
    },
  );

  it.each(['0x1F', '1e3', '1.5', '', 'one', '١٢'])(
    'refuses the integers %j of no XSD integer form',
    (form) => {
      for (const name of ['xsd:short', 'xsd:int', 'xsd:long', 'xsd:integer'])
        expect(refusal(name, form), name).toBe('object.value must be a whole-number string');
    },
  );

  it.each(['1e3', '0x1F', '1,5', '', '.', '+', 'Infinity', 'NaN'])(
    'refuses the decimal %j',
    (form) => {
      expect(refusal('xsd:decimal', form)).toBe(
        'object.value must be a valid xsd:decimal lexical form',
      );
    },
  );

  it('refuses an empty double or float, also one of whitespace only', () => {
    for (const form of ['', ' \n'])
      for (const name of ['xsd:double', 'xsd:float'])
        expect(refusal(name, form), name).toBe('object.value must not be empty');
  });

  it('takes a JSON number in the legacy style where its value fits the datatype', () => {
    expect(parse('xsd:short', 32767)).toBe(32767);
    expect(parse('xsd:long', 9007199254740991)).toBe(9007199254740991);
    expect(parse('xsd:integer', -0)).toBe(0);
    expect(parse('xsd:decimal', 12.5)).toBe('12.5');
    expect(parse('xsd:decimal', 1)).toBe('1');
    expect(parse('xsd:double', 1e39)).toBe(1e39);
    expect(parse('xsd:float', 3.4028235e38)).toBe(3.4028235e38);

    expect(refusal('xsd:short', 32768)).toBe('object.value must fit the xsd:short lexical range');
    expect(refusal('xsd:int', 2.5)).toBe(
      'object.value must be an integer number for datatype xsd:int',
    );
    expect(refusal('xsd:integer', 1e21)).toBe(
      'object.value must use a string lexical form for xsd:integer values outside the safe integer range',
    );
    expect(refusal('xsd:integer', true)).toBe('object.value must be an integer-compatible value');
    expect(refusal('xsd:float', 1e39)).toBe('object.value must be a finite float value');
    expect(refusal('xsd:double', false)).toBe('object.value must be a double-compatible value');
    expect(refusal('xsd:date', 20260415)).toBe(
      'object.value must be a string lexical form for datatype date',
    );
    expect(refusal('xsd:string', 5)).toBe('object.value must be a string for datatype string');
  });

  // A JSON number that JavaScript writes with an exponent has no xsd:decimal form as it stands. The storage
  // mapping refused it inside the transaction; the parse refuses it now, before any (#140).
  it.each([0.0000001, 1e21, -1.5e-10])('refuses the JSON number %d as a decimal', (value) => {
    expect(refusal('xsd:decimal', value)).toBe(
      `object.value must be a JSON number that JavaScript writes without an exponent, not ${String(value)}; send such a decimal as a string lexical form`,
    );
  });

  // JavaScript holds an integer above 2^53 - 1 rounded: 12345678901234567890 reads as
  // 12345678901234567000, which HD stored as a decimal. The integer types refused it already.
  it('refuses a JSON number as a decimal beyond the safe integers, as the integer types do', () => {
    for (const value of [12345678901234567890, -9007199254740992, 2 ** 60])
      expect(refusal('xsd:decimal', value), String(value)).toBe(
        'object.value must use a string lexical form for xsd:decimal values outside the safe integer range',
      );
    expect(parse('xsd:decimal', Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
    expect(parse('xsd:decimal', -4503599627370495.5)).toBe('-4503599627370495.5');
    expect(parse('xsd:decimal', '12345678901234567890')).toBe('12345678901234567890');
  });

  it('refuses each datatype outside its range or calendar, naming the field', () => {
    expect(refusal('xsd:short', '40000')).toBe('object.value must fit the xsd:short lexical range');
    expect(refusal('xsd:int', '999999999999')).toBe(
      'object.value must fit the xsd:int lexical range',
    );
    expect(refusal('xsd:long', '9223372036854775808')).toBe(
      'object.value must fit the xsd:long lexical range',
    );
    expect(refusal('xsd:date', '2026-02-30')).toBe(
      'object.value must be a valid xsd:date lexical form',
    );
    expect(refusal('xsd:date', '2026-04-15Z')).toBe(
      'object.value must use the lexical form YYYY-MM-DD',
    );
    expect(refusal('xsd:time', '25:00:00')).toBe(
      'object.value must be a valid xsd:time lexical form',
    );
    expect(refusal('xsd:time', '13:45:00Z')).toBe(
      'object.value must use the lexical form HH:MM:SS or HH:MM:SS.ssssss',
    );
    expect(refusal('xsd:dateTime', '2026-04-15T13:45:00')).toBe(
      'object.value must include an explicit timezone offset or Z so it can be normalized safely',
    );
    expect(refusal('xsd:hexBinary', 'ABC')).toBe(
      'object.value must contain an even number of hexadecimal digits for datatype hexBinary',
    );
    expect(refusal('xsd:anyURI', 'a b')).toContain('object.value must be an IRI reference');
    expect(() => IRI_TERMS.parse('relative/path', 'subject')).toThrow(
      'subject must be an absolute IRI',
    );
  });

  // A float is stored as a 32-bit value: a double beyond its range rounds to infinity, which HD does not store (#182).
  it('refuses a float whose 32-bit value is not finite, and keeps the largest float', () => {
    for (const value of ['1e39', '-1e39', '3.5e38', 1e39])
      expect(() => parse('xsd:float', value)).toThrow(/must be a finite float/);
    expect(parse('xsd:float', '3.4028235e38')).toBe(3.4028235e38);
    expect(parse('xsd:double', '1e39')).toBe(1e39);
    expect(refusal('xsd:double', '1e400')).toBe(
      'object.value must be a finite double lexical form',
    );
  });

  // PostgreSQL's numeric holds at most 131,072 digits before the decimal point and 16,383 after it (#178).
  it('refuses a decimal or integer beyond the limits of PostgreSQL numeric, counted on the canonical value', () => {
    const decimalLimit =
      "object.value must be an xsd:decimal of at most 131072 digits before the decimal point and 16383 after it, as PostgreSQL's numeric holds";
    const integerLimit =
      "object.value must be an xsd:integer of at most 131072 digits, as PostgreSQL's numeric holds";

    expect(() =>
      parse('xsd:decimal', `-${'9'.repeat(131_072)}.${'9'.repeat(16_383)}`),
    ).not.toThrow();
    expect(refusal('xsd:decimal', `0.${'9'.repeat(16_384)}`)).toBe(decimalLimit);
    expect(refusal('xsd:decimal', '9'.repeat(131_073))).toBe(decimalLimit);
    expect(() =>
      parseLiteralValue(
        literalDatatypeOfLegacyName('numeric')!,
        `0.${'9'.repeat(16_384)}`,
        'object',
      ),
    ).toThrow('object must be an xsd:decimal of at most 131072 digits');
    // Leading and trailing zeros are not stored, so they do not count.
    expect(() =>
      parse(
        'xsd:decimal',
        `${'0'.repeat(10)}${'9'.repeat(131_072)}.${'9'.repeat(16_383)}${'0'.repeat(10)}`,
      ),
    ).not.toThrow();

    expect(() => parse('xsd:integer', '9'.repeat(131_072))).not.toThrow();
    expect(() => parse('xsd:integer', `-${'9'.repeat(131_072)}`)).not.toThrow();
    expect(() => parse('xsd:integer', `${'0'.repeat(10)}${'9'.repeat(131_072)}`)).not.toThrow();
    expect(refusal('xsd:integer', '9'.repeat(131_073))).toBe(integerLimit);
  });

  // Stripping the trailing zeros with a regex took quadratic time on many zeros that a non-zero digit
  // ends, and BigInt took seconds on a body-sized integer; both ran before the limit was checked (#178).
  it('refuses a decimal with very many fraction zeros and a very long integer in linear time', () => {
    let started = performance.now();
    expect(refusal('xsd:decimal', `0.${'0'.repeat(200_000)}1`)).toContain(
      'object.value must be an xsd:decimal of at most',
    );
    expect(performance.now() - started).toBeLessThan(1000);
    // BigInt takes about half a second for four million digits; counting them takes a few milliseconds.
    started = performance.now();
    expect(refusal('xsd:integer', '9'.repeat(4_000_000))).toContain(
      'object.value must be an xsd:integer of at most',
    );
    expect(refusal('xsd:long', '9'.repeat(4_000_000))).toBe(
      'object.value must fit the xsd:long lexical range',
    );
    expect(performance.now() - started).toBeLessThan(200);
    // Trailing zeros alone are still stripped, also many of them.
    expect(parse('xsd:decimal', `1.5${'0'.repeat(200_000)}`)).toBe('1.5');
  });

  it('declares the lexical form of each datatype, which its parse takes', () => {
    expect(LEXICAL_PATTERNS.floatingPoint.source).toBe(
      '^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$',
    );
    for (const [name, pattern] of Object.entries(LEXICAL_PATTERNS))
      expect(pattern.flags, name).toBe('');
  });
});
