import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { analyzeShapes } from '../../src/validation/shacl/core-read-patterns';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { testConfig } from '../test-config.helper';

// Where shacl-engine deviates from SHACL Core, HD refuses what makes a verdict wrong or costly and
// documents the rest (#142, ADR 0006).

const prefixes =
  '@prefix ex: <https://deviations.test/>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ';

/** Turtle as HD stores it: blank nodes become IRIs. */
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
  return new Parser().parse(prefixes + turtle).map((q, index) => ({
    id: String(index + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

const service = new CoreValidationService(
  {} as CoreDatasetRepository,
  {} as DatabaseService,
  testConfig(),
);
afterAll(async () => service.onModuleDestroy());

const refused = (turtle: string, message: string) =>
  expect(service.validate(dataset(turtle))).rejects.toMatchObject({
    response: { code: 'InvalidShapesGraph', message },
  });

describe('sh:flags', () => {
  const shape = (flags: string) =>
    `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:code; sh:property [sh:path ex:code; sh:pattern "^a"; sh:flags "${flags}"].`;

  it.each(['g', 'y', 'gi', 'u', 'd', 'v'])('refuses the flag set "%s"', async (flags) => {
    await refused(shape(flags), 'SHACL flags support only i, m and s');
  });

  it.each(['', 'i', 'm', 's', 'ims'])('accepts the flag set "%s"', async (flags) => {
    expect((await service.validate(dataset(shape(flags) + ' ex:x ex:code "abc".'))).valid).toBe(
      true,
    );
  });

  it('no longer judges values by their order: the stateful g is refused before any value', async () => {
    await refused(
      shape('g') + ' ex:x ex:code "abc", "abd", "abe", "abf".',
      'SHACL flags support only i, m and s',
    );
  });
});

describe('sh:pattern', () => {
  const shape = (pattern: string) =>
    `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:code; sh:property [sh:path ex:code; sh:pattern ${JSON.stringify(pattern)}].`;
  const message =
    'SHACL pattern refused: a repeated part with a varying quantifier, more than 25 varying quantifiers, or syntax outside the supported dialect';

  it.each([
    ['a repeated part with a repeated quantifier', '^(a+)+$'],
    ['a starred group of a repeated class', '^([a-z]+)*$'],
    ['a starred star', '^(a*)*$'],
    ['an alternative with a repeated quantifier under a star', '^(a|b+)*$'],
    ['a fixed count of an optional part', '^(a?){25}a{25}$'],
    ['more than 25 varying quantifiers', '^' + 'a?'.repeat(26) + '$'],
    ['lookbehind', '(?<=a)b'],
    // Linear, but the check does not see that the separator makes the split unique.
    ['a starred group that starts with a separator', '^[a-z]+(-[a-z]+)*$'],
  ])('refuses %s', async (_case, pattern) => {
    await refused(shape(pattern), message);
  });

  // The patterns of the known consumers' shapes, and common ones with optional parts and fixed counts.
  it.each([
    '^P[0-9]+[DWMY]$',
    '^[^@\\sA-Z]+@[^@\\sA-Z]+$',
    '^scrypt\\$',
    '^[^@\\s]+@[^@\\s]+$',
    '^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2})?$',
    '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$',
    '^[1-9][0-9]{3}( ?[A-Z]{2})?$',
    '^(\\+\\d{1,3})?\\d{9}$',
    '^[a-z](-[a-z]|[a-z])*$',
    '^(?:ab)+$',
    '^a{2,5}$',
    '^(\\d{2})*$',
    '^(?<year>\\d{4})-\\d{2}$',
    '^' + '\\d{2}'.repeat(26) + '$',
    '^\\d{30}$',
  ])('accepts %s', async (pattern) => {
    expect((await service.validate(dataset(shape(pattern)))).valid).toBe(true);
  });

  it('judges values with an accepted pattern that has an optional part', async () => {
    const result = await service.validate(
      dataset(
        shape('^[1-9][0-9]{3}( ?[A-Z]{2})?$') +
          ' ex:x ex:code "1234 AB", "1234AB", "1234", "0123 AB".',
      ),
    );
    expect(result.errors.map((error) => error.code)).toEqual(['PatternViolation']);
  });

  // The engine would test the label of the blank node, a hash of 64 hexadecimal digits (#221).
  it.each(['^[0-9a-f]{64}$', '^https://', '', '.'])(
    'holds for no node of the lists and paths of the shapes, which are blank nodes: %j',
    async (pattern) => {
      const structure =
        'ex:A a sh:NodeShape; sh:in ex:l; sh:property [sh:path ex:path]. ex:l rdf:first ex:m; rdf:rest rdf:nil. ex:path sh:inversePath ex:p. ';
      const result = await service.validate(
        dataset(
          `${structure}ex:S a sh:NodeShape; sh:targetNode ex:l, ex:path; sh:pattern ${JSON.stringify(pattern)}.`,
        ),
      );
      expect(
        result.errors.map(({ code, focusNode, constraintComponent, message }) => [
          code,
          focusNode,
          constraintComponent,
          message,
        ]),
      ).toEqual(
        ['l', 'path'].map((node) => [
          'PatternViolation',
          `https://deviations.test/${node}`,
          'http://www.w3.org/ns/shacl#PatternConstraintComponent',
          `Value does not match pattern "${pattern}"`,
        ]),
      );
    },
  );

  // HD's check replaces the engine's, so without this test no one would see that it can go (ADR 0006).
  it('holds for a blank node in shacl-engine itself when its label matches', async () => {
    const [{ default: model }, { default: datasets }, { Validator }] = await Promise.all(
      ['@rdfjs/data-model', '@rdfjs/dataset', 'shacl-engine'].map((name) => import(name)),
    );
    const factory = Object.assign(Object.create(model), {
      dataset: datasets.dataset.bind(datasets),
    });
    const iri = (name: string) =>
      factory.namedNode(name.replace(/^sh:/, 'http://www.w3.org/ns/shacl#'));
    const shapes = factory.dataset([
      factory.quad(iri('ex:S'), iri('sh:targetObjectsOf'), iri('ex:p')),
      factory.quad(iri('ex:S'), iri('sh:pattern'), factory.literal('^label$')),
    ]);
    const conforms = async (label: string) =>
      (
        await new Validator(shapes, { factory }).validate({
          dataset: factory.dataset([
            factory.quad(iri('ex:x'), iri('ex:p'), factory.blankNode(label)),
          ]),
        })
      ).conforms;
    expect([await conforms('label'), await conforms('other')]).toEqual([true, false]);
  });

  it('holds for an IRI and a literal that match, with and without flags', async () => {
    const judged = async (constraint: string) =>
      (
        await service.validate(
          dataset(
            `ex:S a sh:NodeShape; sh:targetNode ex:Match, "a match", "other"; ${constraint}.`,
          ),
        )
      ).errors.map((error) => [error.focusNode, error.message]);
    expect(await judged('sh:pattern "match"')).toEqual([
      ['https://deviations.test/Match', 'Value does not match pattern "match"'],
      ['other', 'Value does not match pattern "match"'],
    ]);
    expect(await judged('sh:pattern "match"; sh:flags "i"')).toEqual([
      ['other', 'Value does not match pattern "match"'],
    ]);
  });

  it('runs as a JavaScript expression: \\p{Lu} without the u flag is not a Unicode class', async () => {
    const result = await service.validate(dataset(shape('^\\p{Lu}+$') + ' ex:x ex:code "ABC".'));
    expect(result.errors.map((error) => error.code)).toEqual(['PatternViolation']);
  });
});

describe('sh:languageIn', () => {
  const shape = (tags: string) =>
    `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:label; sh:property [sh:path ex:label; sh:languageIn (${tags})].`;

  it.each(['"NL"', '"nl" "en-US"'])(
    'refuses upper-case members (%s): HD stores tags in lower case',
    async (tags) => {
      await refused(shape(tags), 'languageIn requires lower-case language tags');
    },
  );

  it('refuses the wildcard, which the engine compares as a prefix and so never matches', async () => {
    await refused(shape('"*"'), 'languageIn does not support the wildcard *');
  });

  it('accepts lower-case members, and matches a stored tag', async () => {
    expect(
      (
        await service.validate(
          dataset(shape('"nl" "en-us"') + ' ex:x ex:label "hallo"@nl, "hi"@en-us.'),
        )
      ).valid,
    ).toBe(true);
  });

  // A documented deviation: the engine matches a prefix without the hyphen boundary of langMatches.
  it('accepts @eng under ("en"), unlike SHACL Core', async () => {
    expect(
      (await service.validate(dataset(shape('"en"') + ' ex:x ex:label "hi"@eng.'))).valid,
    ).toBe(true);
  });
});

describe('sh:qualifiedValueShapesDisjoint', () => {
  const shapes = (disjoint: string) =>
    `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint ${disjoint}].`;

  it('keeps incremental validation for false', () => {
    expect(analyzeShapes(dataset(shapes('false')))).toMatchObject({ incremental: true });
  });

  // true also applies the qualified value shapes of the siblings to each value, which the read
  // analysis does not model.
  it('validates in full for true', () => {
    expect(analyzeShapes(dataset(shapes('true')))).toMatchObject({
      incremental: false,
      reason: 'a disjoint qualified value shape',
    });
  });
});

// Documented deviations of the engine, left as they are (ADR 0006): when an update of shacl-engine
// follows SHACL Core here, these tests fail and the list of deviations in docs/api/api-layer.md
// ("Storing shapes") must change.
describe('documented deviations', () => {
  // A closed shape allows the first predicate of every property shape's path, and not the path of a
  // deactivated property shape; SHACL Core allows exactly the paths that are IRIs.
  it.each([
    ['an inverse path', '[sh:inversePath ex:p]', 'ex:p', true],
    ['a sequence path', '(ex:p ex:q)', 'ex:p', true],
    ['a zero-or-more path', '[sh:zeroOrMorePath ex:p]', 'ex:p', true],
    ['a one-or-more path', '[sh:oneOrMorePath ex:p]', 'ex:p', true],
    ['a zero-or-one path', '[sh:zeroOrOnePath ex:p]', 'ex:p', true],
    ['an alternative path, its first member', '[sh:alternativePath (ex:p ex:q)]', 'ex:p', true],
    ['an alternative path, its second member', '[sh:alternativePath (ex:p ex:q)]', 'ex:q', false],
  ] as const)(
    'lets a closed shape with %s allow the predicate it names',
    async (_case, path, predicate, valid) => {
      const turtle = `ex:S a sh:NodeShape; sh:targetNode ex:x; sh:closed true; sh:property [sh:path ${path}]. ex:x ${predicate} ex:y.`;
      expect((await service.validate(dataset(turtle))).valid).toBe(valid);
    },
  );

  it('lets a closed shape refuse the path of a deactivated property shape', async () => {
    const turtle =
      'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:closed true; sh:property [sh:path ex:p; sh:deactivated true]. ex:x ex:p ex:y.';
    expect((await service.validate(dataset(turtle))).errors.map((error) => error.code)).toEqual([
      'ClosedViolation',
    ]);
  });

  it('takes every node shape as an implicit class target, also without rdfs:Class', async () => {
    const turtle =
      'ex:S a sh:NodeShape; sh:property [sh:path ex:name; sh:minCount 1]. ex:x a ex:S.';
    expect(
      (await service.validate(dataset(turtle))).errors.map((error) => [
        error.code,
        error.focusNode,
      ]),
    ).toEqual([['MinCountViolation', 'https://deviations.test/x']]);
  });

  it('takes no property shape as an implicit class target, also with rdfs:Class', async () => {
    const turtle =
      '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. ex:P a sh:PropertyShape, rdfs:Class; sh:path ex:name; sh:minCount 1. ex:x a ex:P.';
    expect((await service.validate(dataset(turtle))).valid).toBe(true);
  });
});

describe('the capabilities', () => {
  it('list the constructs HD refuses', () => {
    expect(service.capabilities().unsupported).toEqual(
      expect.arrayContaining([
        'sh:flags other than i, m and s',
        'sh:pattern with a repeated part that holds a varying quantifier, more than 25 varying quantifiers, or lookbehind',
        'sh:languageIn tags with upper-case letters',
        'sh:languageIn wildcard *',
      ]),
    );
  });

  // The worker validates disjoint qualified value shapes as SHACL does again (#102).
  it('do not list sh:qualifiedValueShapesDisjoint', () => {
    expect(
      service.capabilities().unsupported.filter((each) => each.includes('qualifiedValueShapes')),
    ).toEqual([]);
  });
});
