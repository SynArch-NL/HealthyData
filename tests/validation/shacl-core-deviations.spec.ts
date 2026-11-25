import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { analyzeShapes } from '../../src/validation/shacl/core-read-patterns';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/validation/env.schema';

// Where shacl-engine deviates from SHACL Core, HD refuses what makes a verdict wrong or costly and
// documents the rest (#142, ADR 0006).

const prefixes = '@prefix ex: <https://deviations.test/>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ';

/** Turtle as HD stores it: blank nodes become IRIs. */
function dataset(turtle: string): CoreTriple[] {
  const term = (value: Term) => value.termType === 'Literal'
    ? { type: 'literal' as const, value: value.value, datatype: value.datatype.value, ...(value.language ? { language: value.language } : {}) }
    : { type: 'iri' as const, value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({ id: String(index + 1), subject: term(q.subject), predicate: term(q.predicate), object: term(q.object) }));
}

const service = new CoreValidationService({} as CoreDatasetRepository, {} as DatabaseService, parseEnv({ DB_HOST: 'test', DB_NAME: 'test', DB_USER: 'test', DB_SSL_MODE: 'disable', TLS_MODE: 'off', AUTH_DISABLED: 'true' }));
afterAll(async () => service.onModuleDestroy());

const refused = (turtle: string, message: string) =>
  expect(service.validate(dataset(turtle))).rejects.toMatchObject({ response: { code: 'InvalidShapesGraph', message } });

describe('sh:flags', () => {
  const shape = (flags: string) => `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:code; sh:property [sh:path ex:code; sh:pattern "^a"; sh:flags "${flags}"].`;

  it.each(['g', 'y', 'gi', 'u', 'd', 'v'])('refuses the flag set "%s"', async (flags) => {
    await refused(shape(flags), 'SHACL flags support only i, m and s');
  });

  it.each(['', 'i', 'm', 's', 'ims'])('accepts the flag set "%s"', async (flags) => {
    expect((await service.validate(dataset(shape(flags) + ' ex:x ex:code "abc".'))).valid).toBe(true);
  });

  it('no longer judges values by their order: the stateful g is refused before any value', async () => {
    await refused(shape('g') + ' ex:x ex:code "abc", "abd", "abe", "abf".', 'SHACL flags support only i, m and s');
  });
});

describe('sh:pattern', () => {
  const shape = (pattern: string) => `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:code; sh:property [sh:path ex:code; sh:pattern ${JSON.stringify(pattern)}].`;
  const message = 'SHACL pattern refused: nested quantifiers, more than 25 repetitions, or syntax outside the supported dialect';

  it.each([
    ['nested quantifiers', '^(a+)+$'],
    ['a starred group of a repeated class', '^([a-z]+)*$'],
    ['a starred star', '^(a*)*$'],
    ['more than 25 repetitions', '^' + 'a?'.repeat(26) + '$'],
    ['lookbehind', '(?<=a)b'],
  ])('refuses %s', async (_case, pattern) => {
    await refused(shape(pattern), message);
  });

  // Patterns of the known consumers' shapes, and other single-level ones.
  it.each(['^P[0-9]+[DWMY]$', '^[^@\\sA-Z]+@[^@\\sA-Z]+$', '^scrypt\\$', '^[^@\\s]+@[^@\\s]+$', '^(?:ab)+$', '^a{2,5}$', '^(?<year>\\d{4})-\\d{2}$'])('accepts %s', async (pattern) => {
    expect((await service.validate(dataset(shape(pattern)))).valid).toBe(true);
  });

  it('runs as a JavaScript expression: \\p{Lu} without the u flag is not a Unicode class', async () => {
    const result = await service.validate(dataset(shape('^\\p{Lu}+$') + ' ex:x ex:code "ABC".'));
    expect(result.errors.map((error) => error.code)).toEqual(['PatternViolation']);
  });
});

describe('sh:languageIn', () => {
  const shape = (tags: string) => `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:label; sh:property [sh:path ex:label; sh:languageIn (${tags})].`;

  it.each(['"NL"', '"nl" "en-US"'])('refuses upper-case members (%s): HD stores tags in lower case', async (tags) => {
    await refused(shape(tags), 'languageIn requires lower-case language tags');
  });

  it('accepts lower-case members, and matches a stored tag', async () => {
    expect((await service.validate(dataset(shape('"nl" "en-us"') + ' ex:x ex:label "hallo"@nl, "hi"@en-us.'))).valid).toBe(true);
  });

  // A documented deviation: the engine matches a prefix without the hyphen boundary of langMatches.
  it('accepts @eng under ("en"), unlike SHACL Core', async () => {
    expect((await service.validate(dataset(shape('"en"') + ' ex:x ex:label "hi"@eng.'))).valid).toBe(true);
  });
});

describe('sh:qualifiedValueShapesDisjoint', () => {
  const shapes = (disjoint: string) => `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint ${disjoint}].`;

  it('keeps incremental validation for false', () => {
    expect(analyzeShapes(dataset(shapes('false')))).toMatchObject({ incremental: true });
  });

  it('validates in full for true, which the worker refuses (ADR 0004)', () => {
    expect(analyzeShapes(dataset(shapes('true')))).toMatchObject({ incremental: false, reason: 'sh:qualifiedValueShapesDisjoint' });
  });
});

// Documented deviations of the engine, left as they are (ADR 0006): when an update of shacl-engine
// follows SHACL Core here, these tests fail and the README's list of deviations must change.
describe('documented deviations', () => {
  it('lets a closed shape with an inverse path allow the forward predicate', async () => {
    const turtle = 'ex:S a sh:NodeShape; sh:targetNode ex:x; sh:closed true; sh:property [sh:path [sh:inversePath ex:p]]. ex:x ex:p ex:y.';
    expect((await service.validate(dataset(turtle))).valid).toBe(true);
  });

  it('takes every node shape as an implicit class target, also without rdfs:Class', async () => {
    const turtle = 'ex:S a sh:NodeShape; sh:property [sh:path ex:name; sh:minCount 1]. ex:x a ex:S.';
    expect((await service.validate(dataset(turtle))).errors.map((error) => [error.code, error.focusNode])).toEqual([['MinCountViolation', 'https://deviations.test/x']]);
  });
});

describe('the capabilities', () => {
  it('list the constructs HD refuses', () => {
    expect(service.capabilities().unsupported).toEqual(expect.arrayContaining([
      'sh:qualifiedValueShapesDisjoint true',
      'sh:flags other than i, m and s',
      'sh:pattern with nested quantifiers, more than 25 repetitions or lookbehind',
      'sh:languageIn tags with upper-case letters',
    ]));
  });
});
