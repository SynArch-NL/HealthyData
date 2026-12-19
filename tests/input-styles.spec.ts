import { describe, expect, it } from 'vitest';

import { parseTripleBodyComponent } from '../src/api/triples/triple-rdf-term';
import { toTripleFilterInput } from '../src/api/triples/triples.request-mapper';
import { asHttpError } from '../src/common/errors/http-error.util';
import type { TripleRawDatatype } from '../src/domain/triples/triple-values';
import { resolveOneDbWriteMapping } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';

// #140: the three input styles of a value give the same stored value, or a 400 in all three. One
// row per case of the issue's table and of the owner's three decisions.
type Component = Parameters<typeof parseTripleBodyComponent>[0];
interface Case {
  legacy: { type: TripleRawDatatype; value: boolean | number | string };
  term: string;
  structured: Component;
  /** The stored value: its table and what its column gets; `400` for a refusal in every style. */
  stored: { table: string; value: unknown } | 400;
}

const literal = (value: boolean | number | string, datatype?: string): Component => ({
  termType: 'literal',
  value,
  ...(datatype ? { datatype } : {}),
});
const xsdString = (value: string): Case => ({
  legacy: { type: 'string', value },
  term: JSON.stringify(value),
  structured: literal(value),
  stored: { table: 'dtString', value },
});
const typed = (
  type: TripleRawDatatype,
  form: string,
  stored: Case['stored'],
  datatype = `xsd:${type}`,
): Case => ({
  legacy: { type, value: form },
  term: `${JSON.stringify(form)}^^${datatype}`,
  structured: literal(form, datatype),
  stored,
});

const CASES: Record<string, Case> = {
  // Decision 1: a structured literal without a datatype is an xsd:string, whatever it looks like.
  'the string "Note: call back"': xsdString('Note: call back'),
  'the string "true"': xsdString('true'),
  'the string "42"': xsdString('42'),
  'the string "1.5"': xsdString('1.5'),
  'the string "2026-04-15"': xsdString('2026-04-15'),
  'the string "13:45:00"': xsdString('13:45:00'),
  'the string "2026-04-15T13:45:00Z"': xsdString('2026-04-15T13:45:00Z'),
  'the string "urn:a"': xsdString('urn:a'),
  'the string " 42 ", whose spaces stay': xsdString(' 42 '),
  // A JSON integer or boolean without a datatype keeps its inference; another JSON number is refused.
  'the JSON integer 42': {
    legacy: { type: 'integer', value: 42 },
    term: '42',
    structured: literal(42),
    stored: { table: 'dtInteger', value: '42' },
  },
  'the JSON number 1.5 without a datatype': {
    legacy: { type: 'integer', value: 1.5 },
    term: '1.5',
    structured: literal(1.5),
    stored: 400,
  },
  // Decision 2: booleans follow XSD in every style.
  'the boolean JSON true': {
    legacy: { type: 'boolean', value: true },
    term: 'true',
    structured: literal(true),
    stored: { table: 'dtBoolean', value: true },
  },
  'the boolean "true"': typed('boolean', 'true', { table: 'dtBoolean', value: true }),
  'the boolean "false"': typed('boolean', 'false', { table: 'dtBoolean', value: false }),
  'the boolean "1"': typed('boolean', '1', { table: 'dtBoolean', value: true }),
  'the boolean "0"': typed('boolean', '0', { table: 'dtBoolean', value: false }),
  'the boolean " 1\\n", collapsed': typed('boolean', ' 1\n', { table: 'dtBoolean', value: true }),
  'the boolean "TRUE"': typed('boolean', 'TRUE', 400),
  'the boolean "True"': typed('boolean', 'True', 400),
  'the boolean "yes"': typed('boolean', 'yes', 400),
  // XSD's whitespace is tab, line feed, carriage return and space: no style takes a lexical form
  // with a no-break space or a byte order mark at an end, a bare term token included.
  'the integer "\\u00A042\\u00A0"': {
    legacy: { type: 'integer', value: '\u00A042\u00A0' },
    term: '\u00A042\u00A0',
    structured: literal('\u00A042\u00A0', 'xsd:integer'),
    stored: 400,
  },
  'the boolean "true\\uFEFF"': {
    legacy: { type: 'boolean', value: 'true\uFEFF' },
    term: 'true\uFEFF',
    structured: literal('true\uFEFF', 'xsd:boolean'),
    stored: 400,
  },
  // Decision 3: numbers follow their XSD lexical forms; Number() no longer decides.
  'the double "0x1F"': typed('double', '0x1F', 400),
  'the float "0x1F"': typed('float', '0x1F', 400),
  'the double "Infinity"': typed('double', 'Infinity', 400),
  'the double "INF"': typed('double', 'INF', 400),
  'the float "NaN"': typed('float', 'NaN', 400),
  'the double "1e3"': typed('double', '1e3', { table: 'dtDouble', value: 1000 }),
  'the double ".5"': typed('double', '.5', { table: 'dtDouble', value: 0.5 }),
  'the decimal "1."': typed('decimal', '1.', { table: 'dtDecimal', value: '1' }),
  'the decimal "+.50"': typed('decimal', '+.50', { table: 'dtDecimal', value: '0.5' }),
  'the decimal "1e3"': typed('decimal', '1e3', 400),
  'the numeric "1.50"': typed(
    'numeric',
    '1.50',
    { table: 'dtDecimal', value: '1.5' },
    'xsd:decimal',
  ),
  'the integer "0x1F"': typed('integer', '0x1F', 400),
  'the integer "1.0"': typed('integer', '1.0', 400),
  'the short "+007"': typed('short', '+007', { table: 'dtShort', value: 7 }),
  'the short "40000"': typed('short', '40000', 400),
  // A JSON number in the legacy style stays valid where its value fits the datatype; its form is
  // JavaScript's, which the other styles send as a string.
  'the decimal JSON number 0.0000001, which JavaScript writes as 1e-7': {
    legacy: { type: 'decimal', value: 0.0000001 },
    term: '"1e-7"^^xsd:decimal',
    structured: literal('1e-7', 'xsd:decimal'),
    stored: 400,
  },
  'the decimal JSON number 0.5': {
    legacy: { type: 'decimal', value: 0.5 },
    term: '"0.5"^^xsd:decimal',
    structured: literal('0.5', 'xsd:decimal'),
    stored: { table: 'dtDecimal', value: '0.5' },
  },
  'the double JSON number 31': {
    legacy: { type: 'double', value: 31 },
    term: '"31"^^xsd:double',
    structured: literal('31', 'xsd:double'),
    stored: { table: 'dtDouble', value: 31 },
  },
};

/** What a component gives: its stored table and column value, or the status and message of a refusal. */
function outcome(parse: () => ReturnType<typeof parseTripleBodyComponent>) {
  try {
    const parsed = parse();
    const { mapping, rawValue } = resolveOneDbWriteMapping({
      type: parsed.type,
      value: parsed.value,
    } as ValueStorageInput);
    return { table: mapping.tableName, value: rawValue };
  } catch (error) {
    const refusal = asHttpError(error) as { getStatus(): number; message: string };
    return { status: refusal.getStatus(), message: refusal.message };
  }
}

describe('the input styles of a value (#140)', () => {
  it.each(Object.entries(CASES))(
    'give one result for %s',
    (_name, { legacy, term, structured, stored }) => {
      const results = {
        legacy: outcome(() => parseTripleBodyComponent(legacy, 'object')),
        term: outcome(() => parseTripleBodyComponent({ term }, 'object')),
        structured: outcome(() => parseTripleBodyComponent(structured, 'object')),
      };
      for (const [style, result] of Object.entries(results)) {
        if (stored === 400) {
          expect(result, style).toMatchObject({ status: 400 });
          // The message names the field it refuses.
          expect((result as { message: string }).message, style).toMatch(
            /^object(\.value|\.term)? /,
          );
        } else expect(result, style).toEqual(stored);
      }
    },
  );

  // GET /triples parses objectValue as the legacy style of a body parses its value.
  it.each(Object.entries(CASES).filter(([, { legacy }]) => typeof legacy.value === 'string'))(
    'give the filter objectValue the result of the legacy style for %s',
    (_name, { legacy, stored }) => {
      const filter = outcome(() => {
        const { object } = toTripleFilterInput(
          { objectType: legacy.type, objectValue: legacy.value as string },
          { maxOffset: 100000 },
        );
        return object!;
      });
      if (stored === 400) {
        expect(filter).toMatchObject({ status: 400 });
        expect((filter as { message: string }).message).toMatch(/^objectValue /);
      } else expect(filter).toEqual(stored);
    },
  );
});
