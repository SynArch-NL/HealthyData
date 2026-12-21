import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type {
  CoreDatasetRepository,
  CoreTerm,
  CoreTriple,
} from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { validationUnavailable } from '../../src/validation/shacl/validation-errors';
import { Parser, type Term } from 'n3';
import { testConfig } from '../test-config.helper';

const SH = 'http://www.w3.org/ns/shacl#';
const EX = 'https://generic.test/';
const prelude =
  '@prefix ex: <https://generic.test/>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>.';
/** Turtle as stored triples; a blank node becomes an IRI, as OneDB stores it. */
function dataset(turtle: string): CoreTriple[] {
  const term = (value: Term) =>
    value.termType === 'Literal'
      ? {
          type: 'literal' as const,
          value: value.value,
          datatype: value.datatype.value,
          ...(value.language ? { language: value.language } : {}),
        }
      : {
          type: 'iri' as const,
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(prelude + turtle).map((q, i) => ({
    id: String(i + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}
const services: CoreValidationService[] = [];
function service(env: Record<string, string> = {}, stored: CoreTriple[] = []) {
  const config = testConfig({
    ...env,
  });
  const datasets = { read: vi.fn(async () => stored) } as unknown as CoreDatasetRepository;
  const result = new CoreValidationService(datasets, {} as DatabaseService, config);
  services.push(result);
  return result;
}
afterEach(async () => {
  for (const each of services.splice(0)) await each.onModuleDestroy();
});

describe('the validation report contract (#129)', () => {
  describe('a bounded report', () => {
    const shapes =
      'ex:S a sh:NodeShape; sh:targetClass ex:R; sh:property [sh:path ex:a; sh:minCount 1]; sh:property [sh:path ex:b; sh:minCount 1; sh:severity sh:Warning].';
    const records = (n: number) =>
      Array.from({ length: n }, (_, i) => `ex:r${i} a ex:R.`).join(' ');

    it('cuts the report at SHACL_MAX_REPORT_RESULTS, keeps violations before warnings, and marks it truncated', async () => {
      const result = await service({ SHACL_MAX_REPORT_RESULTS: '5' }).validate(
        dataset(shapes + records(4)),
      );
      expect(result.valid).toBe(false);
      expect(result.conforms).toBe(false);
      expect(result.truncated).toBe(true);
      expect(result.errors).toHaveLength(4);
      expect(result.warnings).toHaveLength(1);
    });

    it('marks no report that fits, and counts every result for valid', async () => {
      const fits = await service({ SHACL_MAX_REPORT_RESULTS: '8' }).validate(
        dataset(shapes + records(4)),
      );
      expect(fits).not.toHaveProperty('truncated');
      expect([fits.errors.length, fits.warnings?.length]).toEqual([4, 4]);
      // Only warnings beyond the limit: the write is valid, the report is cut.
      const warningsOnly = await service({ SHACL_MAX_REPORT_RESULTS: '1' }).validate(
        dataset(shapes + Array.from({ length: 3 }, (_, i) => `ex:w${i} a ex:R; ex:a 1.`).join(' ')),
      );
      expect(warningsOnly).toMatchObject({
        valid: true,
        conforms: false,
        truncated: true,
        errors: [],
      });
      expect(warningsOnly.warnings).toHaveLength(1);
    });

    it('counts nested details against the limit', async () => {
      const nested =
        'ex:N a sh:NodeShape; sh:targetNode ex:x; sh:node ex:Inner. ex:Inner sh:property [sh:path ex:a; sh:minCount 1]; sh:property [sh:path ex:b; sh:minCount 1].';
      const full = await service().validate(dataset(nested));
      expect(full.errors[0]!.details).toHaveLength(2);
      const cut = await service({ SHACL_MAX_REPORT_RESULTS: '2' }).validate(dataset(nested));
      expect(cut.truncated).toBe(true);
      expect(cut.errors[0]!.details).toHaveLength(1);
    });

    it('bounds the length of the results too: a long sh:message fills the report sooner', async () => {
      const long = 'x'.repeat(1_500_000);
      const result = await service().validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetClass ex:R; sh:property [sh:path ex:a; sh:minCount 1; sh:message "${long}"]. ` +
            records(4),
        ),
      );
      expect(result).toMatchObject({ valid: false, truncated: true });
      expect(result.errors).toHaveLength(2);
      expect(JSON.stringify(result).length).toBeLessThan(4_100_000);
    });

    it('counts the keys and separators of the results against the length, so a full report is marked', async () => {
      const message = 'x'.repeat(3_700);
      const many = Array.from({ length: 1_100 }, (_, i) => `ex:r${i} a ex:R.`).join(' ');
      const result = await service({ SHACL_MAX_REPORT_RESULTS: '100000' }).validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetClass ex:R; sh:property [sh:path ex:a; sh:minCount 1; sh:message "${message}"]. ` +
            many,
        ),
      );
      expect(result.truncated).toBe(true);
      // Two lists, each with its brackets around the results.
      expect(
        JSON.stringify(result.errors).length + JSON.stringify(result.warnings).length,
      ).toBeLessThanOrEqual(4_000_000 + 4);
    });

    // 2,001 results of 2,000 characters each, with the comma before each: 2,000 fit exactly.
    it('counts each result to the character', async () => {
      const records = Array.from(
        { length: 2_001 },
        (_, i) => `ex:r${String(i).padStart(4, '0')} a ex:R.`,
      ).join(' ');
      const result = await service({ SHACL_MAX_REPORT_RESULTS: '100000' }).validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetClass ex:R; sh:property ex:P. ex:P sh:path ex:a; sh:minCount 1; sh:message "${'x'.repeat(1_614)}". ${records}`,
        ),
      );
      expect(JSON.stringify(result.errors[0]).length + 1).toBe(2_000);
      expect(result).toMatchObject({ valid: false, truncated: true });
      expect(result.errors).toHaveLength(2_000);
    });

    it('keeps the results in the order of their focus nodes, whatever order the engine found them in', async () => {
      // The engine reports shape by shape: ex:S1 (about ex:c) before ex:S2 (about ex:a and ex:b).
      const two =
        'ex:S1 a sh:NodeShape; sh:targetNode ex:c; sh:property [sh:path ex:a; sh:minCount 1]. ex:S2 a sh:NodeShape; sh:targetNode ex:a, ex:b; sh:property [sh:path ex:a; sh:minCount 1].';
      const result = await service({ SHACL_MAX_REPORT_RESULTS: '2' }).validate(dataset(two));
      expect(result.errors.map((error) => error.focusNode)).toEqual([`${EX}a`, `${EX}b`]);
    });

    it('keeps the same result of one constraint on one focus node whatever order the values were stored in', async () => {
      const shape =
        'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ex:p; sh:datatype xsd:string]. ';
      const kept = async (data: string) =>
        (
          await service({ SHACL_MAX_REPORT_RESULTS: '1' }).validate(dataset(shape + data))
        ).errors.map((error) => error.actualDatatype);
      expect(await kept('ex:x ex:p 1. ex:x ex:p true.')).toEqual(
        await kept('ex:x ex:p true. ex:x ex:p 1.'),
      );
    });

    it('defaults to 1000 results, reports the limit among the capabilities, and refuses 0', () => {
      const engine = service();
      expect(engine.config.SHACL_MAX_REPORT_RESULTS).toBe(1000);
      expect(engine.capabilities().limits).toMatchObject({ maxReportResults: 1000 });
      expect(() => service({ SHACL_MAX_REPORT_RESULTS: '0' })).toThrow('SHACL_MAX_REPORT_RESULTS');
    });
  });

  describe('the path of a result', () => {
    it.each([
      ['a predicate', 'ex:p', `${EX}p`],
      ['an inverse path', '[sh:inversePath ex:p]', `^<${EX}p>`],
      ['a zero-or-more path', '[sh:zeroOrMorePath ex:p]', `<${EX}p>*`],
      ['a one-or-more path', '[sh:oneOrMorePath ex:p]', `<${EX}p>+`],
      ['a zero-or-one path', '[sh:zeroOrOnePath ex:p]', `<${EX}p>?`],
      ['an alternative path', '[sh:alternativePath (ex:p ex:q)]', `(<${EX}p>|<${EX}q>)`],
      ['a sequence', '(ex:p [sh:inversePath ex:q])', `<${EX}p>/^<${EX}q>`],
    ])('keeps the operators of %s', async (_name, path, text) => {
      // sh:maxCount 0 fails on any value; a path with zero steps has the focus node itself as a value.
      const result = await service().validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ${path}; sh:maxCount 0]. ex:x ex:p ex:y; ex:q ex:y. ex:y ex:p ex:x; ex:q ex:x.`,
        ),
      );
      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'MaxCountViolation', path: text }),
      ]);
    });

    // An HD from before ADR 0009 can have stored a path IRI with a character that the IRI grammar
    // refuses. Each is percent-encoded, as in the rdfTerm of an IRI, so that the IRI cannot end its
    // term or the path (#237); a / and a ) are IRI characters, and stay. An IRI that the API takes
    // keeps its text, its percent-encodings included.
    const OUTSIDE = `${EX}a> b|c/d^e)f`;
    const ENCODED = `${EX}a%3E%20b%7Cc/d%5Ee)f`;
    const TAKEN = `${EX}a(b)/c*d+e?f%3Eé`;
    /** The dataset with `ex:odd` renamed to `iri`, which Turtle cannot write. */
    const withOdd = (turtle: string, iri: string) => {
      const rename = (term: CoreTerm) =>
        term.type === 'iri' && term.value === `${EX}odd` ? { ...term, value: iri } : term;
      return dataset(turtle).map((triple) => ({
        ...triple,
        subject: rename(triple.subject),
        predicate: rename(triple.predicate),
        object: rename(triple.object),
      }));
    };
    it.each([
      ['a predicate', 'ex:odd', OUTSIDE, ENCODED],
      ['an inverse path', '[sh:inversePath ex:odd]', OUTSIDE, `^<${ENCODED}>`],
      ['a zero-or-more path', '[sh:zeroOrMorePath ex:odd]', OUTSIDE, `<${ENCODED}>*`],
      ['a one-or-more path', '[sh:oneOrMorePath ex:odd]', OUTSIDE, `<${ENCODED}>+`],
      ['a zero-or-one path', '[sh:zeroOrOnePath ex:odd]', OUTSIDE, `<${ENCODED}>?`],
      [
        'an alternative path',
        '[sh:alternativePath (ex:q ex:odd)]',
        OUTSIDE,
        `(<${EX}q>|<${ENCODED}>)`,
      ],
      ['a sequence', '(ex:odd [sh:inversePath ex:q])', OUTSIDE, `<${ENCODED}>/^<${EX}q>`],
      [
        'a later step of a sequence',
        '([sh:inversePath ex:q] ex:odd)',
        OUTSIDE,
        `^<${EX}q>/<${ENCODED}>`,
      ],
      [
        'the first alternative',
        '[sh:alternativePath (ex:odd ex:q)]',
        OUTSIDE,
        `(<${ENCODED}>|<${EX}q>)`,
      ],
      ['a predicate the API takes', 'ex:odd', TAKEN, TAKEN],
      ['a sequence the API takes', '(ex:odd [sh:inversePath ex:q])', TAKEN, `<${TAKEN}>/^<${EX}q>`],
    ])('gives each IRI of %s as one term', async (_name, path, iri, text) => {
      const result = await service().validate(
        withOdd(
          `ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ${path}; sh:maxCount 0]. ex:x ex:odd ex:y; ex:q ex:y. ex:y ex:odd ex:x; ex:q ex:x.`,
          iri,
        ),
      );
      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'MaxCountViolation', path: text }),
      ]);
    });
  });

  describe('the messages of a result (#220)', () => {
    const messagesOf = async (turtle: string) =>
      (await service().validate(dataset(turtle))).errors.map((error) => error.message);
    const shape = (constraint: string) =>
      `ex:S a sh:NodeShape; sh:targetNode ex:x; ${constraint}. `;

    // What JavaScript reads as an instruction in a replacement string: the text before the match, the text
    // after it, the match, and a dollar sign.
    it.each(['$`', "$'", '$&', '$$'])(
      'have a value as it is when it contains %s',
      async (sequence) => {
        const value = `a${sequence}b`;
        expect(
          await messagesOf(
            shape(`sh:hasValue "${value}"; sh:message "want {$hasValue} or {?hasValue} here"`),
          ),
        ).toEqual([`want "${value}" or "${value}" here`]);
        expect(await messagesOf(shape(`sh:hasValue "${value}"`))).toEqual([
          `Value must be "${value}"`,
        ]);
        expect(await messagesOf(shape(`sh:in ("${value}" "c")`))).toEqual([
          `Value is not in ${value}, c`,
        ]);
        expect(
          await messagesOf(
            shape(`sh:pattern "${value}"; sh:flags "i"; sh:message "{$pattern} with {$flags}"`),
          ),
        ).toEqual([`${value} with i`]);
        expect(await messagesOf(shape(`sh:maxExclusive "${value}"`))).toEqual([
          `Value is not less than "${value}"`,
        ]);
        // An IRI cannot have a backtick.
        if (sequence !== '$`')
          expect(
            await messagesOf(
              `${shape(`sh:not <${EX}${value}>`)}<${EX}${value}> sh:nodeKind sh:IRI.`,
            ),
          ).toEqual([`Value does have shape <${EX}${value}>`]);
      },
    );

    it('have a value as the engine writes it: a number, a language, a datatype, escapes', async () => {
      expect(
        await messagesOf(
          shape(
            'sh:property [sh:path ex:p; sh:minCount 2; sh:message "{$minCount} of {?minCount}"]',
          ),
        ),
      ).toEqual(['2 of 2']);
      expect(await messagesOf(shape('sh:hasValue "ja"@nl'))).toEqual(['Value must be "ja"@nl']);
      expect(await messagesOf(shape('sh:hasValue 5'))).toEqual([
        'Value must be "5"^^<http://www.w3.org/2001/XMLSchema#integer>',
      ]);
      expect(await messagesOf(shape('sh:hasValue "a\\"b\\nc"'))).toEqual([
        'Value must be "a\\"b\\nc"',
      ]);
    });

    it('have a value as it is when it spells a placeholder', async () => {
      expect(await messagesOf(shape('sh:hasValue "a{?hasValue}b{$hasValue}c"'))).toEqual([
        'Value must be "a{?hasValue}b{$hasValue}c"',
      ]);
      expect(
        await messagesOf(
          shape(
            'sh:pattern "{[$]flags}"; sh:flags "i"; sh:message "{$flags} {$pattern} {$pattern} {$other}"',
          ),
        ),
      ).toEqual(['i {[$]flags} {$pattern} {$other}']);
    });

    it('name the members of sh:in and sh:languageIn', async () => {
      expect(await messagesOf(shape('sh:in ("a" "a"@nl 5 ex:m "a")'))).toEqual([
        `Value is not in a, a, 5, ${EX}m`,
      ]);
      expect(
        await messagesOf(
          'ex:S a sh:NodeShape; sh:targetNode "x"@de; sh:languageIn ("nl" "en" "nl"); sh:message "not {?languageIn}".',
        ),
      ).toEqual(['not nl, en']);
    });

    // The results of one constraint share the list of sh:in, and both results have the same nested result.
    it('have their values in each result, and each time a nested result is reported', async () => {
      const result = await service().validate(
        dataset(
          `ex:N sh:hasValue "v"; sh:in ("a" "b"). ${['S1', 'S2'].map((name) => `ex:${name} sh:targetNode ex:x, ex:y; sh:node ex:N.`).join(' ')}`,
        ),
      );
      expect(
        result.errors.map((error) => error.details!.map((detail) => detail.message).sort()),
      ).toEqual(Array.from({ length: 4 }, () => ['Value is not in a, b', 'Value must be "v"']));
    });

    // Each of these took the worker, and most of them the whole process. A warning shape of this kind can be
    // stored before any data matches its target.
    const long = 4_000_000;
    // A character that takes six in JSON.
    const control = '\u0001';
    const texts = (n: number, text: (i: number) => string) =>
      Array.from({ length: n }, (_, i) => text(i)).join(' ');
    const messages = (n: number, text: (i: number) => string) =>
      `sh:message ${Array.from({ length: n }, (_, i) => `"${text(i)}"`).join(', ')}`;
    const warning = (constraint: string) =>
      `ex:S a sh:NodeShape; sh:severity sh:Warning; sh:targetNode ${Array.from({ length: 8 }, (_, i) => `ex:x${i}`).join(', ')}; ${constraint}. `;
    it.each<[string, () => string]>([
      [
        'a value that repeats the text before it',
        () =>
          warning(`sh:hasValue "${'$`'.repeat(130)}"; sh:message "${'a'.repeat(long)}{$hasValue}"`),
      ],
      [
        'one long value in many messages',
        () =>
          warning(
            `sh:hasValue <${EX}${'a'.repeat(long)}>; ${messages(130, (i) => `${i} {$hasValue}{?hasValue}`)}`,
          ),
      ],
      [
        'one value with a long language tag in many messages',
        () =>
          warning(
            `sh:hasValue ""@en-x${'-aaaaaaaa'.repeat(long / 9)}; ${messages(130, (i) => `${i} {$hasValue}{?hasValue}`)}`,
          ),
      ],
      [
        'many long messages',
        () => warning(`sh:hasValue "v"; ${messages(45, (i) => i + 'a'.repeat(long))}`),
      ],
      [
        'many long messages with a value',
        () =>
          warning(`sh:hasValue "v"; ${messages(45, (i) => `${i} {$hasValue}${'a'.repeat(long)}`)}`),
      ],
      [
        'many long messages of the constraint component',
        () =>
          warning(`sh:class ex:C`) +
          `sh:ClassConstraintComponent ${messages(45, (i) => i + 'a'.repeat(long))}.`,
      ],
      [
        'long members of sh:in',
        () => warning(`sh:in (${texts(25, (i) => `"${i}${control.repeat(long)}"`)})`),
      ],
      [
        'long members of sh:languageIn',
        () => warning(`sh:languageIn (${texts(15, (i) => `"${'a'.repeat(long)}${i}"`)})`),
      ],
    ])(
      'are not made when a report cannot hold them: %s',
      async (_name, turtle) => {
        expect(await service().validate(dataset(turtle()))).toMatchObject({
          valid: true,
          conforms: false,
          warnings: [],
          truncated: true,
        });
      },
      30_000,
    );

    // As JSON, these shapes are longer than a text can be. The worker hashes them to see whether they changed.
    it('are left out of a report on shapes too long for one text', async () => {
      const shapes = warning(`sh:hasValue "v"; ${messages(25, (i) => i + control.repeat(long))}`);
      expect(await service().validate(dataset(shapes))).toMatchObject({
        valid: true,
        warnings: [],
        truncated: true,
      });
    }, 30_000);

    it('are kept when they just fit', async () => {
      const value = 'a'.repeat(1_990_000);
      const result = await service().validate(
        dataset(shape(`sh:hasValue "${value}"; sh:message "{$hasValue} {?hasValue}"`)),
      );
      expect(result).not.toHaveProperty('truncated');
      expect(result.errors.map((error) => error.message === `"${value}" "${value}"`)).toEqual([
        true,
      ]);
    });

    // The first result leaves about 5,000 characters. The second has 1,988, from messages of 7,990.
    it('are kept when they fit because their values are shorter than the placeholders', async () => {
      const full = `ex:A a sh:NodeShape; sh:targetNode ex:a; sh:nodeKind sh:Literal; sh:message "${'x'.repeat(3_994_500)}". `;
      const short = `ex:B a sh:NodeShape; sh:targetNode ex:b; sh:property [sh:path ex:p; sh:minCount 1; ${messages(300, (i) => `${i}{$minCount}{?minCount}`)}]. `;
      const result = await service().validate(dataset(full + short));
      expect(result).not.toHaveProperty('truncated');
      expect(result.errors.map((error) => error.message.length)).toEqual([3_994_500, 1_988]);
    });

    // Without their value the messages would fit, and the engine keeps each text that it makes.
    it('are not made for any of many results when only their values make them too long', async () => {
      const nested = `ex:N sh:hasValue "${'v'.repeat(200_000)}"; ${messages(2, (i) => `${i}{?hasValue}${'a'.repeat(1_850_000)}`)}. `;
      const shapes = `ex:S a sh:NodeShape; sh:severity sh:Warning; sh:targetNode ${Array.from({ length: 300 }, (_, i) => `ex:x${i}`).join(', ')}; sh:node ex:N. `;
      const result = await service().validate(dataset(shapes + nested));
      expect(result).toMatchObject({ valid: true, truncated: true });
      expect(result.warnings).toHaveLength(300);
    }, 30_000);

    // Each of 200 results tries the same nested constraint. To keep its 4.2 million characters for each of
    // them takes more memory than the worker has.
    it('stay out of each result when they are nested and too long', async () => {
      const nested = `ex:N sh:nodeKind sh:Literal; ${messages(2, (i) => i + 'm'.repeat(2_100_000))}. ex:S sh:targetClass ex:T; sh:node ex:N; sh:message "no". `;
      const result = await service().validate(
        dataset(nested + texts(200, (i) => `ex:x${i} a ex:T.`)),
      );
      expect(result).toMatchObject({ valid: false, truncated: true });
      expect(result.errors.map((error) => [error.message, error.details])).toEqual(
        Array.from({ length: 200 }, () => ['no', []]),
      );
    });
  });

  // The worker gives the nodes of the shapes' lists and paths a hash of their IRI as label; a client
  // knows only the IRI (#216). ex:l is such a node in each case.
  describe('a node of the lists and paths of the shapes', () => {
    const list = 'ex:L a sh:NodeShape; sh:in ex:l. ex:l rdf:first ex:m; rdf:rest rdf:nil. ';
    const shape = (constraint: string) =>
      `${list}ex:S a sh:NodeShape; sh:targetNode ex:x; ${constraint}. `;
    const only = async (turtle: string) => {
      const result = await service().validate(
        dataset('@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ' + turtle),
      );
      expect(JSON.stringify(result)).not.toMatch(/[0-9a-f]{64}/);
      expect(result.errors).toHaveLength(1);
      return { ...result.errors[0]!, applied: result.appliedShapeIds };
    };

    it('is named by its IRI as the shape of a result and among the applied shapes', async () => {
      const own = await only(
        `${list}ex:l a sh:NodeShape; sh:targetNode ex:x; sh:nodeKind sh:Literal.`,
      );
      expect(own).toMatchObject({ shapeId: `${EX}l`, sourceShape: `${EX}l`, applied: [`${EX}l`] });
    });

    it("is named by its IRI in the engine's messages", async () => {
      expect((await only(shape('sh:hasValue ex:l'))).message).toBe(`Value must be <${EX}l>`);
      expect((await only(shape('sh:not ex:l') + 'ex:l sh:nodeKind sh:IRI.')).message).toBe(
        `Value does have shape <${EX}l>`,
      );
      // The engine writes the members of sh:in without brackets, IRIs included, and each member once.
      expect((await only(shape('sh:in (ex:l ex:other ex:l)'))).message).toBe(
        `Value is not in ${EX}l, ${EX}other`,
      );
      expect((await only(shape('sh:in (ex:l); sh:message "Expected{$in}"'))).message).toBe(
        `Expected${EX}l`,
      );
    });

    // A label starts with a hexadecimal digit, so by its label ex:l would come before every IRI.
    it('keeps its place by its IRI in the order of the results', async () => {
      const result = await service().validate(
        dataset(
          `@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ${list}${['l', 'z', 'a'].map((name) => `ex:${name} a sh:NodeShape; sh:targetNode ex:x; sh:nodeKind sh:Literal.`).join(' ')}`,
        ),
      );
      expect(result.errors.map((error) => error.shapeId)).toEqual([`${EX}a`, `${EX}l`, `${EX}z`]);
    });

    it('is named by its IRI in the message of each constraint of a shape', async () => {
      const result = await service().validate(
        dataset(
          `@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ${shape('sh:hasValue ex:l; sh:class ex:C; sh:message "a {$hasValue} b"')}`,
        ),
      );
      expect(result.errors.map((error) => error.message).sort()).toEqual([
        `a <${EX}l> b`,
        'a {$hasValue} b',
      ]);
    });

    it('is named by its IRI after any character of a message, also one that a label can have', async () => {
      const label = createHash('sha256').update(`${EX}l`).digest('hex');
      expect(
        (await only(shape(`sh:nodeKind sh:Literal; sh:message "ab${label} _:${label}"`))).message,
      ).toBe(`ab${EX}l <${EX}l>`);
    });

    it('is named by its IRI where it is the message itself', async () => {
      expect((await only(shape('sh:nodeKind sh:Literal; sh:message ex:l'))).message).toBe(`${EX}l`);
    });

    // Each label in a text becomes a whole IRI: 140 of 4 MB are more than a string can hold. Such a text
    // is not built; the report leaves the result out, as it does with any that is too long.
    it('does not make a message longer than a report may be', async () => {
      const node = `${EX}${'l'.repeat(4_000_000)}`;
      const label = createHash('sha256').update(node).digest('hex');
      const shapes =
        dataset(`@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ex:L a sh:NodeShape; sh:in <${node}>. <${node}> rdf:first ex:m; rdf:rest rdf:nil.
        ex:S a sh:NodeShape; sh:targetNode ex:x; sh:nodeKind sh:Literal; sh:message "${`${label} `.repeat(140)}".`);

      expect(await service().validate(shapes)).toMatchObject({
        valid: false,
        errors: [],
        truncated: true,
      });
    });

    it('counts the IRI, not the label, against the length of the report', async () => {
      const node = `${EX}${'l'.repeat(2_500_000)}`;
      const result = await service().validate(
        dataset(`@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ex:L a sh:NodeShape; sh:in <${node}>. <${node}> rdf:first ex:m; rdf:rest rdf:nil.
        ex:S a sh:NodeShape; sh:targetNode ex:x, ex:y; sh:hasValue <${node}>.`),
      );
      expect(result).toMatchObject({ valid: false, truncated: true });
      expect(result.errors.map((error) => error.message === `Value must be <${node}>`)).toEqual([
        true,
      ]);
    });

    // Each of 100 results tries the same nested result, which fits with the label and not with its IRI. To
    // look through its 3.3 million characters each time takes over half a minute.
    it('is looked for once in a message that many results have', async () => {
      const node = `${EX}${'l'.repeat(900_000)}`;
      const message = `${'a'.repeat(3_300_000)} ${createHash('sha256').update(node).digest('hex')}`;
      const shapes =
        dataset(`@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ex:L a sh:NodeShape; sh:in <${node}>. <${node}> rdf:first ex:m; rdf:rest rdf:nil.
        ex:N sh:nodeKind sh:Literal; sh:message "${message}". ${Array.from({ length: 100 }, (_, i) => `ex:S${i} sh:targetNode ex:x; sh:node ex:N; sh:message "no".`).join(' ')}`);

      const result = await service({ SHACL_MUTATION_TIMEOUT_MS: '15000' }).validate(shapes);
      expect(result).toMatchObject({ valid: false, truncated: true });
      expect(result.errors).toHaveLength(100);
      expect(result.errors.every((error) => error.details?.length === 0)).toBe(true);
    }, 30_000);

    it('is named by its IRI after other shapes were validated on the same service', async () => {
      const core = service();
      for (const name of ['l', 'k']) {
        const turtle = `@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ex:L a sh:NodeShape; sh:in ex:${name}. ex:${name} rdf:first ex:m; rdf:rest rdf:nil. ex:S a sh:NodeShape; sh:targetNode ex:x; sh:hasValue ex:${name}.`;
        expect((await core.validate(dataset(turtle))).errors.map((error) => error.message)).toEqual(
          [`Value must be <${EX}${name}>`],
        );
      }
    });
  });

  // Each of these sizes has taken the time or the memory of the worker, for what no report can hold.
  describe('the work for a report', () => {
    const rdf = '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ';
    const targets = (n: number) =>
      Array.from({ length: n }, (_, i) => `ex:x${i} a ex:T.`).join(' ');
    const warning = (shape: string, constraint: string) =>
      `${shape} a sh:NodeShape; sh:severity sh:Warning; sh:targetClass ex:T; ${constraint}. `;
    const list = `${rdf}ex:L a sh:NodeShape; sh:in ex:long. ex:long rdf:first ex:m; rdf:rest rdf:nil. `;
    /** The triples with another IRI for ex:long, also one that Turtle cannot have. */
    const withLong = (turtle: string, iri: string) => {
      const term = (t: CoreTriple['object']) =>
        t.value === `${EX}long` ? { ...t, value: iri } : t;
      return dataset(turtle).map((t) => ({
        ...t,
        subject: term(t.subject),
        object: term(t.object),
      }));
    };
    const languages = (n: number) =>
      list +
      warning('ex:S', 'sh:node ex:N') +
      `ex:N sh:property ex:P. ex:P sh:path ex:p; sh:uniqueLang true. ${targets(n)} ` +
      Array.from(
        { length: n },
        (_, i) => `ex:x${i} ex:p "a"@a-${i.toString(36)}, "b"@a-${i.toString(36)}.`,
      ).join(' ');
    /** The triples with n messages of ex:P, made without Turtle. */
    const withMessages = (turtle: string, n: number, message: (k: number) => string) => {
      const triples = dataset(turtle);
      return [
        ...triples,
        ...Array.from({ length: n }, (_, k) => ({
          id: String(triples.length + k + 1),
          subject: { type: 'iri' as const, value: `${EX}P` },
          predicate: { type: 'iri' as const, value: `${SH}message` },
          object: {
            type: 'literal' as const,
            value: message(k),
            datatype: 'http://www.w3.org/2001/XMLSchema#string',
          },
        })),
      ];
    };
    // A character that takes six in JSON.
    const control = '\u0001';
    const node = EX + control.repeat(460_000);

    it.each<[string, number, () => CoreTriple[]]>([
      [
        'a nested message',
        990,
        () =>
          dataset(
            warning('ex:S', 'sh:node ex:N') +
              `ex:N sh:nodeKind sh:Literal; sh:message "${control.repeat(1_390_000)}". ` +
              targets(990),
          ),
      ],
      [
        'a nested message with the IRI of a list node',
        990,
        () =>
          withLong(
            list +
              warning('ex:S', 'sh:node ex:N') +
              `ex:N sh:nodeKind sh:Literal; sh:message "${`${createHash('sha256').update(node).digest('hex')} `.repeat(7)}". ` +
              targets(990),
            node,
          ),
      ],
      [
        'the IRI of a shape',
        1,
        () =>
          withLong(
            warning('ex:long', 'sh:nodeKind sh:Literal') + targets(1_000),
            EX + 's'.repeat(1_000_000),
          ),
      ],
      [
        'the IRI of a list node that is a shape',
        1,
        () =>
          withLong(
            list + warning('ex:long', 'sh:nodeKind sh:Literal') + targets(1_000),
            EX + 'l'.repeat(1_000_000),
          ),
      ],
      [
        'the predicate of a path',
        3,
        () =>
          withLong(
            warning('ex:S', 'sh:property ex:P') +
              `ex:P sh:path ex:long; sh:severity sh:Warning; sh:minCount 1. ${targets(1_000)}`,
            EX + 'p'.repeat(1_000_000),
          ),
      ],
      [
        'the IRI of a focus node',
        1,
        () =>
          withLong(
            warning(
              'ex:S',
              Array.from(
                { length: 600 },
                (_, i) => `sh:property [sh:path ex:p${i}; sh:minCount 1; sh:severity sh:Warning]`,
              ).join('; '),
            ) + 'ex:long a ex:T.',
            EX + 'f'.repeat(1_000_000),
          ),
      ],
      // A value of its own for each result, in long messages with labels, or in many messages.
      [
        'the values of long messages',
        990,
        () =>
          withMessages(
            languages(990),
            6,
            (k) => k + createHash('sha256').update(`${EX}long`).digest('hex').repeat(60_000),
          ),
      ],
      [
        'the values of many messages',
        990,
        () => withMessages(languages(990), 50_000, (k) => 'm'.repeat(80) + k),
      ],
    ])(
      'does not grow with the results that have a long text: %s',
      async (_name, kept, triples) => {
        const result = await service({ SHACL_MUTATION_TIMEOUT_MS: '10000' }).validate(triples());
        expect(result).toMatchObject({ valid: true, conforms: false, truncated: true });
        expect(result.warnings).toHaveLength(kept);
        expect(result.warnings!.every((each) => each.details!.length === 0)).toBe(true);
      },
      30_000,
    );

    // Each nested message fits with the label of the list node and not with its IRI. The messages of the 60
    // results themselves fit together.
    it('does not leave out a result that fits, whatever was looked through before it', async () => {
      const long = EX + 'l'.repeat(200_000);
      const label = createHash('sha256').update(long).digest('hex');
      const shapes = `${list}ex:S a sh:NodeShape; sh:targetClass ex:T; sh:node ex:N; sh:message "${'o'.repeat(10_000)} ${label.slice(0, 10)}". `;
      const result = await service().validate(
        withLong(
          `${shapes}ex:N sh:nodeKind sh:Literal; sh:message "${label} ${'m'.repeat(3_900_000)}". ${targets(60)}`,
          long,
        ),
      );
      expect(result).toMatchObject({ valid: false, truncated: true });
      expect(result.errors).toHaveLength(60);
      expect(result.errors.every((error) => error.details!.length === 0)).toBe(true);
    });

    it('tells texts apart that are the same for a thousand characters, and gives them a fixed order', async () => {
      const long = EX + 'a'.repeat(1_000),
        names = ['1', '2', '3', '4'];
      const shapes = `<${long}S> a sh:NodeShape; sh:targetClass ex:T; sh:nodeKind sh:Literal. <${long}R> a sh:NodeShape; sh:targetClass ex:T; sh:nodeKind sh:BlankNode. `;
      const reported = async (order: string[], limit: string) =>
        (
          await service({ SHACL_MAX_REPORT_RESULTS: limit }).validate(
            dataset(shapes + order.map((name) => `<${long}${name}> a ex:T.`).join(' ')),
          )
        ).errors.map((error) => `${error.focusNode} ${error.shapeId}`);
      const all = await reported(names, '1000');
      expect([...all].sort()).toEqual(
        names.flatMap((name) => ['R', 'S'].map((shape) => `${long}${name} ${long}${shape}`)),
      );
      expect(await reported([...names].reverse(), '1000')).toEqual(all);
      expect(await reported([...names].reverse(), '3')).toEqual(all.slice(0, 3));
    });

    it('does not grow with the results that have a long text: a pattern', async () => {
      const triples = dataset(warning('ex:S', 'sh:node ex:N') + targets(3_000));
      const pattern = {
        id: String(triples.length + 1),
        subject: { type: 'iri' as const, value: `${EX}N` },
        predicate: { type: 'iri' as const, value: `${SH}pattern` },
        object: {
          type: 'literal' as const,
          value: `[${'q'.repeat(3_999_988)}]`,
          datatype: 'http://www.w3.org/2001/XMLSchema#string',
        },
      };
      const result = await service({
        SHACL_MUTATION_TIMEOUT_MS: '10000',
        SHACL_MAX_REPORT_RESULTS: '3000',
      }).validate([...triples, pattern]);
      expect(result).toMatchObject({ valid: true, conforms: false, truncated: true });
      expect(result.warnings).toHaveLength(3_000);
      expect(result.warnings!.every((each) => each.details!.length === 0)).toBe(true);
    }, 30_000);

    // A value is kept in the order of the results by the start and hash of its text, not by a slice that
    // keeps the whole text: without that, these values take more than a worker heap of 512 MB, which
    // this test sets (the default is larger).
    it('keeps no more of a long value than its start and hash', async () => {
      const triples = dataset(
        `ex:S a sh:NodeShape; sh:targetClass ex:T; sh:property [sh:path ex:p; sh:datatype xsd:integer]. ${targets(100)}`,
      );
      const long = 'v'.repeat(2_000_000);
      const values = Array.from({ length: 100 }, (_, i) => ({
        id: String(triples.length + i + 1),
        subject: { type: 'iri' as const, value: `${EX}x${i}` },
        predicate: { type: 'iri' as const, value: `${EX}p` },
        object: {
          type: 'literal' as const,
          value: long + i,
          datatype: 'http://www.w3.org/2001/XMLSchema#string',
        },
      }));
      const result = await service({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '512' }).validate([
        ...triples,
        ...values,
      ]);
      expect(result).toMatchObject({ valid: false });
      expect(result.errors).toHaveLength(100);
    }, 30_000);

    it('orders texts by their first 300 characters, and texts that are the same for those by a hash', async () => {
      const iri = (fill: string, at: number, character: string) =>
        EX + fill.repeat(at - EX.length) + character + 'z'.repeat(100);
      const differ = [...'hgfedcba'].map((character) => iri('a', 299, character));
      const same = [...'hgfedcba'].map((character) => iri('b', 300, character));
      const hash = (text: string) => createHash('sha256').update(text).digest('hex');
      const byHash = [...same].sort((a, b) => (hash(a) < hash(b) ? -1 : 1));
      expect(byHash).not.toEqual([...same].sort());
      const result = await service().validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetNode ${[...same, ...differ].map((each) => `<${each}>`).join(', ')}; sh:nodeKind sh:Literal.`,
        ),
      );
      expect(result.errors.map((error) => error.focusNode)).toEqual([
        ...[...differ].sort(),
        ...byHash,
      ]);
    });

    // The engine knows a validation by its shape, its focus node and the paths by which it reached the value.
    it('keeps validations apart that reach one value by other paths or from other focus nodes', async () => {
      const nested = 'ex:N a sh:NodeShape; sh:property [sh:path ex:r; sh:minCount 1]. ';
      const paths = await service().validate(
        dataset(
          `${nested}ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ex:p; sh:node ex:N; sh:severity sh:Warning], [sh:path ex:q; sh:node ex:N]. ex:x ex:p ex:v; ex:q ex:v.`,
        ),
      );
      expect(paths).toMatchObject({
        valid: false,
        errors: [expect.objectContaining({ path: `${EX}q` })],
        warnings: [expect.objectContaining({ path: `${EX}p` })],
      });
      const nodes = await service().validate(
        dataset(
          `${nested}ex:S a sh:NodeShape; sh:targetNode ex:x1, ex:x2; sh:property [sh:path ex:p; sh:node ex:N]. ex:x1 ex:p ex:v. ex:x2 ex:p ex:v.`,
        ),
      );
      expect(nodes.errors.map((error) => error.focusNode)).toEqual([`${EX}x1`, `${EX}x2`]);
    });

    // The worker replaces the engine's Context.prototype.id (ADR 0006). An update of the engine that changes
    // the file of that method, or the text it makes of the paths, has to be looked at again.
    it('replaces a method of the engine that is as it was when it was replaced', () => {
      const source = (file: string) =>
        readFileSync(join(process.cwd(), 'node_modules/shacl-engine/lib', file), 'utf8');
      expect(source('Context.js')).toContain(
        '  id ({ shape = this.shape } = {}) {\n    return `${toNT(shape.ptr.term)} - ${toNT(this.focusNode.term)} - ${pathsToString(this.valuePaths)}`\n  }',
      );
      expect(
        ['Context.js', 'pathsToString.js'].map((file) =>
          createHash('sha256').update(source(file)).digest('hex'),
        ),
      ).toEqual([
        'd990ad78d1a7edf2530675dc1815c829f4f66d66187238ae4484c67872957024',
        'd7a7f1905935dd9893ab1c30759f66dd98d2822cf4733409bf78c4e790c558ee',
      ]);
    });

    it('counts long values as terms', async () => {
      const long = 'v'.repeat(1_000);
      const result = await service().validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ex:p; sh:maxCount 1]. ex:x ex:p "${long}1", "${long}2", "${long}1"@nl, "${long}1"@en.`,
        ),
      );
      expect(result.errors).toEqual([expect.objectContaining({ actualCount: 4 })]);
    });

    // What is known of the messages of one constraint must not reach another one of the same shape.
    it('gives each constraint of a shape its own message', async () => {
      const result = await service().validate(
        dataset(
          'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:node ex:A, ex:B; sh:hasValue ex:C; sh:nodeKind sh:Literal; sh:class ex:C; sh:or (ex:A ex:B); sh:closed true. ex:x ex:p 1. ex:A sh:nodeKind sh:Literal. ex:B sh:nodeKind sh:Literal.',
        ),
      );
      expect(result.errors.map((error) => error.message).sort()).toEqual(
        [
          'Predicate is not allowed (closed shape)',
          'SHACL Class constraint failed',
          'SHACL Or constraint failed',
          `Value does not have node kind <${SH}Literal>`,
          `Value does not have shape <${EX}A>`,
          `Value does not have shape <${EX}B>`,
          `Value must be <${EX}C>`,
        ].sort(),
      );
    });

    it('counts what separates many messages against the length', async () => {
      const messages = Array.from({ length: 2_000 }, (_, i) => `"${i}"`).join(', ');
      const result = await service().validate(
        dataset(
          `ex:S a sh:NodeShape; sh:targetClass ex:T; sh:nodeKind sh:Literal; sh:message ${messages}. ${targets(450)}`,
        ),
      );
      expect(result.truncated).toBe(true);
      expect(result.errors[0]!.message.split('; ')).toHaveLength(2_000);
      const length = JSON.stringify(result.errors).length;
      expect([length > 3_980_000, length <= 4_000_002]).toEqual([true, true]);
    });

    it('has the message that the shapes give a constraint component, unless the shape has its own', async () => {
      const result = await service().validate(
        dataset(
          'sh:ClassConstraintComponent sh:message "no class", "at all". ex:S a sh:NodeShape; sh:targetNode ex:x; sh:class ex:C, ex:D. ex:R a sh:NodeShape; sh:targetNode ex:x; sh:class ex:C; sh:message "own".',
        ),
      );
      expect(result.errors.map((error) => error.message).sort()).toEqual([
        'no class; at all',
        'no class; at all',
        'own',
      ]);
    });
  });

  it('counts values as terms: two language tags of one lexical form are two values', async () => {
    const result = await service().validate(
      dataset(
        'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ex:label; sh:maxCount 1]. ex:x ex:label "x"@nl, "x"@en.',
      ),
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'MaxCountViolation', actualCount: 2 }),
    ]);
    const typed = await service().validate(
      dataset(
        'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ex:n; sh:maxCount 1]. ex:x ex:n "1", 1.',
      ),
    );
    expect(typed.errors).toEqual([expect.objectContaining({ actualCount: 2 })]);
  });

  it('does not return the value of a result (a recorded choice)', async () => {
    const result = await service().validate(
      dataset(
        'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ex:p; sh:datatype xsd:integer]. ex:x ex:p "secret".',
      ),
    );
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).not.toHaveProperty('value');
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('gives the resolved route the verdicts of its subject, conforms included', async () => {
    const stored = dataset(
      'ex:S a sh:NodeShape; sh:targetClass ex:R; sh:property [sh:path ex:a; sh:minCount 1]. ex:good a ex:R; ex:a 1. ex:bad a ex:R.',
    );
    const engine = service({}, stored);
    expect(await engine.resolved(`${EX}good`)).toMatchObject({
      valid: true,
      conforms: true,
      errors: [],
      warnings: [],
    });
    const bad = await engine.resolved(`${EX}bad`);
    expect(bad).toMatchObject({ valid: false, conforms: false });
    expect(bad.errors.map((error) => error.subject)).toEqual([`${EX}bad`]);
  });

  it('gives TargetClassMismatch the fields of a report result', async () => {
    const engine = service({}, dataset('ex:x a ex:Other.'));
    const result = await engine.explicit(`${EX}x`, {
      id: `${EX}Shape`,
      targetClass: `${EX}R`,
      properties: [],
    });
    expect(result).toMatchObject({ valid: false, conforms: false, warnings: [] });
    expect(result.errors).toEqual([
      {
        code: 'TargetClassMismatch',
        shapeId: `${EX}Shape`,
        sourceShape: `${EX}Shape`,
        subject: `${EX}x`,
        focusNode: `${EX}x`,
        expectedClass: `${EX}R`,
        severity: `${SH}Violation`,
        message: 'Subject does not match explicit targetClass',
        details: [],
      },
    ]);
  });

  describe('a 503 of the validation layer', () => {
    it.each([
      'ValidationEngineFailure',
      'ValidationTimeout',
      'ValidationResourceLimit',
      'ValidationWorkLimit',
    ] as const)('carries code and retryable for %s', (code) => {
      expect(validationUnavailable(code, 'm').getResponse()).toEqual({
        code,
        message: 'm',
        retryable: false,
      });
    });

    it('sets retryable on a timeout, the triple limit and an engine failure that the worker reports', async () => {
      const choice =
        'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:xone ([sh:property [sh:path ex:p; sh:minCount 1]] [sh:property [sh:path ex:q; sh:minCount 1]]). ex:a a ex:A; ex:p 1.';
      await expect(
        service({ SHACL_MUTATION_TIMEOUT_MS: '1' }).validate(dataset(choice)),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'ValidationTimeout', retryable: false },
      });
      await expect(
        service({ SHACL_MAX_DATA_TRIPLES: '1' }).validate(dataset('ex:a ex:p 1; ex:q 2.')),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'ValidationResourceLimit', retryable: false },
      });
      // A term the worker cannot read fails in the engine, not as a refusal of the shapes.
      const broken = [
        {
          id: '1',
          subject: { type: 'iri', value: `${EX}a` },
          predicate: { type: 'iri', value: `${EX}p` },
          object: null,
        },
      ] as unknown as CoreTriple[];
      // The engine's own message, which can name paths of the installation, stays in the log.
      await expect(service().validate(broken)).rejects.toMatchObject({
        status: 503,
        response: {
          code: 'ValidationEngineFailure',
          message: 'SHACL validation engine failure',
          retryable: false,
        },
      });
    });

    it('marks a validation retryable whose worker was stopped from outside', async () => {
      const choice =
        'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:xone ([sh:property [sh:path ex:p; sh:minCount 1]] [sh:property [sh:path ex:q; sh:minCount 1]]). ex:a a ex:A; ex:p 1.';
      const engine = service();
      const running = engine.validate(dataset(choice));
      await new Promise((resolve) => setTimeout(resolve, 0));
      (engine as unknown as { worker: { kill(signal: string): boolean } }).worker.kill('SIGTERM');
      await expect(running).rejects.toMatchObject({
        status: 503,
        response: { code: 'ValidationEngineFailure', retryable: true },
      });
    });
  });
});
