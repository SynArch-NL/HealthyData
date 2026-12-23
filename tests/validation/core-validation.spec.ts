import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { type CoreTriple, stateHash } from '../../src/validation/shacl/core-dataset';
import type { CoreDatasetRepository } from '../../src/validation/shacl/core-dataset';
import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import { testConfig } from '../test-config.helper';

const prelude =
  '@prefix ex: <https://generic.test/>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>.';
export function dataset(turtle: string): CoreTriple[] {
  const parser = new Parser();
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
  return parser.parse(prelude + turtle).map((q, i) => ({
    id: String(i + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}
const services: CoreValidationService[] = [];
function service(timeout = 30000) {
  const config = testConfig({
    SHACL_MUTATION_TIMEOUT_MS: String(timeout),
  });
  const result = new CoreValidationService(
    {} as CoreDatasetRepository,
    {} as DatabaseService,
    config,
  );
  services.push(result);
  return result;
}
afterEach(async () => {
  for (const s of services.splice(0)) await s.onModuleDestroy();
});

describe('generic SHACL Core adapter', () => {
  const choice =
    'ex:Shape a sh:NodeShape; sh:targetClass ex:Assignment; sh:xone ([sh:property [sh:path ex:person;sh:class ex:Person;sh:minCount 1;sh:maxCount 1]] [sh:property [sh:path ex:team;sh:class ex:Team;sh:minCount 1;sh:maxCount 1]]). ex:p a ex:Person. ex:t a ex:Team.';
  it.each([
    ['ex:a a ex:Assignment;ex:person ex:p.', true],
    ['ex:a a ex:Assignment;ex:team ex:t.', true],
    ['ex:a a ex:Assignment;ex:team ex:t;ex:person ex:p.', false],
    ['ex:a a ex:Assignment.', false],
    ['ex:a a ex:Assignment;ex:team ex:p.', false],
  ])('validates generic exclusive alternatives %s', async (data, valid) => {
    const result = await service().validate(dataset(choice + ' ' + data));
    expect(result.valid).toBe(valid);
    if (!valid)
      expect(result.errors[0]).toMatchObject({
        constraintComponent: 'http://www.w3.org/ns/shacl#XoneConstraintComponent',
        focusNode: 'https://generic.test/a',
      });
  });
  it('validates an unrelated product domain with nested paths, lists and range constraints', async () => {
    const shapes =
      'ex:S a sh:NodeShape;sh:targetSubjectsOf ex:product;sh:property [sh:path (ex:product ex:price);sh:minInclusive 10;sh:maxInclusive 20];sh:property [sh:path ex:state;sh:in ("open" "paid")].';
    expect(
      (
        await service().validate(
          dataset(shapes + 'ex:order ex:product ex:p;ex:state "paid".ex:p ex:price 15.'),
        )
      ).valid,
    ).toBe(true);
    expect(
      (
        await service().validate(
          dataset(shapes + 'ex:order ex:product ex:p;ex:state "closed".ex:p ex:price 30.'),
        )
      ).errors.length,
    ).toBe(2);
  });
  it('supports subclass class checks, inverse paths, object targets and nested shapes', async () => {
    const source =
      'ex:Child rdfs:subClassOf ex:Person. ex:Nested sh:class ex:Person. ex:S a sh:NodeShape;sh:targetObjectsOf ex:link;sh:node ex:Nested;sh:property [sh:path [sh:inversePath ex:link];sh:minCount 1].ex:p a ex:Child. ex:a ex:link ex:p.';
    expect(await service().validate(dataset(source))).toMatchObject({ valid: true, errors: [] });
  });
  it('takes a subject typed with an IRI as a shape, not one typed with a literal that spells a shape class', async () => {
    const result = await service().validate(
      dataset(
        'ex:S a sh:NodeShape; sh:targetNode ex:a. ex:x a "http://www.w3.org/ns/shacl#NodeShape"; ex:note "data".',
      ),
      { inspect: true },
    );
    expect(result.valid).toBe(true);
    expect(new Set(result.shapeTriples?.map((triple) => triple.subject.value))).toEqual(
      new Set(['https://generic.test/S']),
    );
  });
  // The worker keeps the compiled shapes for the next validation, and recognizes them by a hash.
  it.each([
    [
      'a subject that was a literal of its spelling',
      'ex:S sh:hasValue "v"',
      'Value must be "v"',
      (t: CoreTriple) => ({
        ...t,
        subject: {
          type: 'literal' as const,
          value: t.subject.value,
          datatype: 'http://www.w3.org/2001/XMLSchema#string',
        },
      }),
    ],
    [
      'a predicate that was a literal of its spelling',
      'ex:S sh:hasValue "v"',
      'Value must be "v"',
      (t: CoreTriple) => ({
        ...t,
        predicate: {
          type: 'literal' as const,
          value: t.predicate.value,
          datatype: 'http://www.w3.org/2001/XMLSchema#string',
        },
      }),
    ],
    [
      'the language of a value',
      'ex:S sh:hasValue "v"@nl',
      'Value must be "v"@nl',
      (t: CoreTriple) => ({ ...t, object: { ...t.object, language: 'en' } }),
    ],
    [
      'the datatype of a value',
      'ex:S sh:hasValue "1"',
      'Value must be "1"',
      (t: CoreTriple) => ({
        ...t,
        object: { ...t.object, datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
      }),
    ],
  ])(
    'judges with the shapes it is given after shapes that differ in one respect: %s',
    async (_name, value, message, other) => {
      const [own, ...shape] = dataset(`${value}. ex:S a sh:NodeShape; sh:targetNode ex:x.`);
      const core = service();
      expect(
        (await core.validate([other(own!), ...shape])).errors.map((error) => error.message),
      ).not.toEqual([message]);
      expect((await core.validate([own!, ...shape])).errors.map((error) => error.message)).toEqual([
        message,
      ]);
    },
  );
  it('reports warnings without blocking writes', async () => {
    const result = await service().validate(
      dataset('ex:S a sh:NodeShape;sh:targetNode ex:a;sh:severity sh:Warning;sh:class ex:Person.'),
    );
    expect(result.valid).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.conforms).toBe(false);
  });
  it.each([
    ['sh:and ([sh:minLength 3] [sh:pattern "^a"])', '"abc"', '"zzz"'],
    ['sh:or ([sh:hasValue "yes"] [sh:hasValue "no"])', '"yes"', '"other"'],
    ['sh:not [sh:hasValue "blocked"]', '"ok"', '"blocked"'],
    ['sh:minExclusive 10;sh:maxExclusive 20', '15', '20'],
    ['sh:minLength 2;sh:maxLength 4;sh:pattern "^ab";sh:flags "i"', '"ABC"', '"toolong"'],
    ['sh:nodeKind sh:IRI', 'ex:b', '"literal"'],
    ['sh:datatype xsd:integer', '2', '"two"'],
    ['sh:equals ex:q', '"same"', '"different"'],
    ['sh:disjoint ex:q', '"different"', '"same"'],
    ['sh:lessThan ex:n', '2', '8'],
    ['sh:lessThanOrEquals ex:n', '5', '8'],
    ['sh:languageIn ("nl" "en")', '"hallo"@nl, "hello"@en-gb', '"bonjour"@fr'],
    ['sh:uniqueLang true', '"hallo"@nl, "hello"@en, "untagged"', '"hallo"@nl, "hoi"@nl'],
    [
      'sh:datatype <http://www.w3.org/1999/02/22-rdf-syntax-ns#langString>',
      '"hallo"@nl',
      '"hallo"',
    ],
    ['sh:pattern "^hal";sh:maxLength 5', '"hallo"@nl', '"hello"@en'],
    ['sh:hasValue "same"@nl', '"same"@nl', '"same"'],
    ['sh:in ("ja"@nl "yes"@en)', '"yes"@en', '"yes"@nl'],
  ])('enforces Core constraints %s', async (constraint, good, bad) => {
    const prefix = `ex:S a sh:NodeShape;sh:targetNode ex:a;sh:property [sh:path ex:p;${constraint}].ex:a ex:q "same";ex:n 5;ex:p `;
    const engine = service();
    expect((await engine.validate(dataset(prefix + good + '.'))).valid).toBe(true);
    expect((await engine.validate(dataset(prefix + bad + '.'))).valid).toBe(false);
  });
  it.each([
    '[sh:alternativePath (ex:p ex:q)]',
    '[sh:zeroOrMorePath ex:p]',
    '[sh:oneOrMorePath ex:p]',
    '[sh:zeroOrOnePath ex:p]',
  ])('supports complex Core paths %s', async (path) => {
    const source = `ex:S a sh:NodeShape;sh:targetNode ex:a;sh:property [sh:path ${path};sh:hasValue ex:b].`;
    const engine = service();
    expect((await engine.validate(dataset(source + 'ex:a ex:p ex:b.'))).valid).toBe(true);
    expect((await engine.validate(dataset(source + 'ex:a ex:other ex:b.'))).valid).toBe(false);
  });
  it('enforces closed shapes and qualified value counts', async () => {
    const source =
      'ex:S a sh:NodeShape;sh:targetNode ex:a;sh:closed true;sh:ignoredProperties (ex:ignored);sh:property [sh:path ex:p;sh:qualifiedValueShape [sh:class ex:Person];sh:qualifiedMinCount 1;sh:qualifiedMaxCount 1]. ex:b a ex:Person. ';
    const engine = service();
    expect((await engine.validate(dataset(source + 'ex:a ex:p ex:b;ex:ignored "ok".'))).valid).toBe(
      true,
    );
    expect(
      (await engine.validate(dataset(source + 'ex:a ex:p ex:b;ex:unknown "bad".'))).valid,
    ).toBe(false);
    expect((await engine.validate(dataset(source + 'ex:a ex:p ex:other.'))).valid).toBe(false);
  });
  it('applies each value of sh:not on its own', async () => {
    const shapes =
      'ex:S a sh:NodeShape;sh:targetNode ex:a;sh:not ex:IsX, ex:IsY. ex:IsX sh:class ex:X. ex:IsY sh:class ex:Y. ';
    const engine = service();
    expect((await engine.validate(dataset(shapes + 'ex:a a ex:Z.'))).valid).toBe(true);
    expect((await engine.validate(dataset(shapes + 'ex:a a ex:Y.'))).errors).toEqual([
      expect.objectContaining({ code: 'NotViolation', focusNode: 'https://generic.test/a' }),
    ]);
    expect((await engine.validate(dataset(shapes + 'ex:a a ex:X, ex:Y.'))).errors).toHaveLength(2);
  });
  it('refuses sh:qualifiedValueShapesDisjoint true, which the engine can miscount', async () => {
    // shacl-engine's result cache can make a sibling with a nested property shape look conforming, so a
    // disjoint count leaves out a value it should count (#102): here a violation of ex:P1 that SHACL gives.
    const siblings = (disjoint: string) =>
      'ex:Hand a sh:NodeShape;sh:targetClass ex:Hand;sh:property ex:P2, ex:P3, ex:P1. ' +
      `ex:P2 sh:path ex:digit;sh:qualifiedValueShape [sh:property [sh:path ex:s;sh:minCount 1]];sh:qualifiedMaxCount 9;sh:qualifiedValueShapesDisjoint ${disjoint}. ` +
      `ex:P3 sh:path ex:digit;sh:qualifiedValueShape [sh:class ex:Other];sh:qualifiedMaxCount 9;sh:qualifiedValueShapesDisjoint ${disjoint}. ` +
      `ex:P1 sh:path ex:digit;sh:qualifiedValueShape [sh:class ex:Bad];sh:qualifiedMaxCount 0;sh:qualifiedValueShapesDisjoint ${disjoint}. ` +
      'ex:h a ex:Hand;ex:digit ex:d. ex:d a ex:Bad.';
    const engine = service();
    await expect(engine.validate(dataset(siblings('true')))).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph' },
    });
    // Without disjointness the count is plain, and the violation is reported.
    expect((await engine.validate(dataset(siblings('false')))).errors).toEqual([
      expect.objectContaining({
        code: 'QualifiedMaxCountViolation',
        sourceShape: 'https://generic.test/P1',
        focusNode: 'https://generic.test/h',
      }),
    ]);
  });
  it('reports the version of the installed shacl-engine in its capabilities', () => {
    const installed = JSON.parse(
      readFileSync(join(process.cwd(), 'node_modules', 'shacl-engine', 'package.json'), 'utf8'),
    ).version;
    expect(service().capabilities()).toMatchObject({
      engine: 'shacl-engine',
      engineVersion: installed,
    });
  });
  it('resolves targetClass subclasses, targetNode literals and implicit class targets', async () => {
    const source =
      'ex:Child rdfs:subClassOf ex:Parent. ex:Parent a sh:NodeShape,rdfs:Class;sh:property [sh:path ex:p;sh:minCount 1]. ex:S sh:targetNode "abc";sh:minLength 2. ex:a a ex:Child;ex:p "ok".';
    expect((await service().validate(dataset(source))).valid).toBe(true);
    expect((await service().validate(dataset(source.replace(';ex:p "ok"', '')))).valid).toBe(false);
  });
  it('does not mistake stored validation reports for executable shapes', async () => {
    expect(
      (
        await service().validate(
          dataset(
            'ex:report a sh:ValidationReport;sh:conforms true;sh:result ex:r. ex:r sh:focusNode ex:a;sh:resultSeverity sh:Violation.',
          ),
        )
      ).valid,
    ).toBe(true);
  });
  it('rejects a dataset over the configured triple limit', async () => {
    const engine = service();
    engine.config.SHACL_MAX_DATA_TRIPLES = 1;
    await expect(engine.validate(dataset('ex:a ex:p 1;ex:q 2.'))).rejects.toMatchObject({
      response: { code: 'ValidationResourceLimit' },
    });
  });
  it('keeps compiled shapes but revalidates fresh data on each call', async () => {
    const shapes = dataset('ex:S sh:targetNode ex:a;sh:class ex:Person.');
    const engine = service();
    expect((await engine.validate([...shapes, ...dataset('ex:a a ex:Person.')])).valid).toBe(true);
    expect((await engine.validate(shapes)).valid).toBe(false);
  });
  it.each([
    'ex:S a sh:NodeShape;sh:sparql ex:query.',
    'ex:S a sh:NodeShape;sh:property ex:p.',
    'ex:S a sh:NodeShape;sh:or ex:broken.',
    'ex:S a sh:NodeShape;sh:node ex:S.',
    'ex:S a sh:NodeShape;sh:minCount -1.',
  ])('rejects malformed or unsupported shapes %s', async (source) => {
    await expect(service().validate(dataset(source))).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph' },
    });
  });
  it('terminates an over-budget worker rather than bypassing validation', async () => {
    await expect(service(1).validate(dataset(choice))).rejects.toMatchObject({
      response: { code: 'ValidationTimeout' },
    });
  });
  it('hashes only exact touched subject graphs and detects changes', () => {
    const data = dataset('ex:a ex:p "old".ex:b ex:p "other".');
    const hash = stateHash(data, [{ type: 'iri', value: 'https://generic.test/a' }]);
    expect(stateHash(data.slice(0, 1), [{ type: 'iri', value: 'https://generic.test/a' }])).toBe(
      hash,
    );
    expect(stateHash([], [{ type: 'iri', value: 'https://generic.test/a' }])).not.toBe(hash);
    // A change of only the language of a literal is a change.
    const tagged = dataset('ex:a ex:p "old"@nl.');
    expect(
      stateHash(dataset('ex:a ex:p "old"@en.'), [{ type: 'iri', value: 'https://generic.test/a' }]),
    ).not.toBe(stateHash(tagged, [{ type: 'iri', value: 'https://generic.test/a' }]));
    expect(stateHash(tagged, [{ type: 'iri', value: 'https://generic.test/a' }])).not.toBe(hash);
  });
  it('hashes the graph of a subject term, not of a literal or an IRI of the same spelling', () => {
    const subject = (value: string): CoreTriple['subject'] => ({ type: 'iri', value });
    const literalSubject = (value: string): CoreTriple['subject'] => ({
      type: 'literal',
      value,
      datatype: 'http://www.w3.org/2001/XMLSchema#string',
    });
    const data = dataset('ex:a ex:p "old".');
    const both = [
      ...data,
      {
        id: '9',
        subject: literalSubject('https://generic.test/a'),
        predicate: subject('https://generic.test/p'),
        object: { type: 'literal' as const, value: 'x' },
      },
    ];
    expect(stateHash(both, [subject('https://generic.test/a')])).toBe(
      stateHash(data, [subject('https://generic.test/a')]),
    );
    expect(stateHash(both, [literalSubject('https://generic.test/a')])).not.toBe(
      stateHash(data, [literalSubject('https://generic.test/a')]),
    );
  });
  it('reports the datatype of a language-tagged literal with its rdf: prefix', async () => {
    const result = await service().validate(
      dataset(
        'ex:S a sh:NodeShape;sh:targetNode ex:a;sh:property [sh:path ex:p;sh:datatype xsd:string]. ex:a ex:p "hallo"@nl.',
      ),
    );
    expect(result.errors[0]).toMatchObject({
      code: 'DatatypeMismatch',
      expectedDatatype: 'xsd:string',
      actualDatatype: 'rdf:langString',
    });
  });
  it('keeps the language of literals in the shapes, such as multilingual messages', async () => {
    const messages =
      'ex:S a sh:NodeShape;sh:targetNode ex:a;sh:property [sh:path ex:p;sh:minCount 1;sh:message "Verplicht"@nl, "Required"@en].';
    expect(
      (await service().validate(dataset(messages))).errors[0]?.message.split('; ').sort(),
    ).toEqual(['Required', 'Verplicht']);
    // Named nodes only: the parser names blank nodes differently on each parse, which changes the shapes.
    const required = (value: string) =>
      `ex:S a sh:NodeShape;sh:targetNode ex:a;sh:property ex:P. ex:P sh:path ex:p;sh:hasValue ${value}. ex:a ex:p "ja"@nl.`;
    const engine = service();
    expect((await engine.validate(dataset(required('"ja"@nl')))).valid).toBe(true);
    // Only the language in the shapes differs: the compiled shapes must not be reused.
    expect((await engine.validate(dataset(required('"ja"@en')))).valid).toBe(false);
  });
});

describe('sh:datatype on large literal values', () => {
  const XSD = 'http://www.w3.org/2001/XMLSchema#';
  const shape = (datatype: string) =>
    dataset(
      `ex:S a sh:NodeShape;sh:targetNode ex:a;sh:property [sh:path ex:p;sh:datatype xsd:${datatype}].`,
    );
  // The large value is built directly: the Turtle parser is not what these tests are about.
  const value = (lexical: string, datatype: string): CoreTriple => ({
    id: 'value',
    subject: { type: 'iri', value: 'https://generic.test/a' },
    predicate: { type: 'iri', value: 'https://generic.test/p' },
    object: { type: 'literal', value: lexical, datatype: XSD + datatype },
  });
  // 16 MiB of hex digits, 8 MiB of binary data: an image of the size a consumer stores.
  const hex = 'AB'.repeat(8 * 1024 * 1024);
  it.each([
    ['16,777,216 hex digits', 'hexBinary', hex, true],
    ['16,777,217 hex digits', 'hexBinary', hex + 'A', false],
    [
      '16,777,216 characters ending in a non-hex character',
      'hexBinary',
      hex.slice(0, -1) + 'G',
      false,
    ],
    [
      '8,388,608 code points with one above U+00FF',
      'string',
      'a'.repeat(8 * 1024 * 1024 - 1) + '€',
      true,
    ],
    ['a character above U+FFFF', 'string', 'Zoë 😀', true],
    ['a lone surrogate', 'string', 'a\ud800b', false],
    ['U+FFFE', 'string', 'a\ufffeb', false],
    ['U+FFFF', 'string', 'a\uffffb', false],
    ['an xsd:anyURI with a character above U+FFFF', 'anyURI', 'https://generic.test/😀', true],
    ['an xsd:anyURI with U+FFFF', 'anyURI', 'https://generic.test/\uffff', false],
  ])('checks a value of %s', async (_label, datatype, lexical, valid) => {
    const result = await service().validate([...shape(datatype), value(lexical, datatype)]);
    expect(result.valid).toBe(valid);
    if (!valid)
      expect(result.errors[0]).toMatchObject({
        code: 'DatatypeMismatch',
        expectedDatatype: 'xsd:' + datatype,
        actualDatatype: 'xsd:' + datatype,
      });
  });
});

// OneDB has no blank nodes: the worker turns the RDF lists and paths of the shapes back into blank nodes,
// and nothing else. A triple outside the shapes cannot change what they mean (#115).
describe('the blank nodes of the shapes', () => {
  const rdf = '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ';
  const shape =
    'ex:ObservationShape a sh:NodeShape; sh:targetClass ex:Observation; sh:property ex:status. ex:status sh:path ex:hasStatus; sh:minCount 1; sh:maxCount 1; sh:in ex:in1. ex:in1 rdf:first "final"; rdf:rest ex:in2. ex:in2 rdf:first "amended"; rdf:rest rdf:nil. ';
  const bogus = 'ex:obs1 a ex:Observation; ex:hasStatus "bogus". ';

  it.each([
    ['rdf:type', bogus],
    // A subclass triple in the data, so that a list on rdfs:subClassOf would change what reaches the engine.
    [
      'rdfs:subClassOf',
      'ex:Lab rdfs:subClassOf ex:Observation. ex:obs1 a ex:Lab; ex:hasStatus "bogus". ',
    ],
  ])(
    'keeps the shapes in force after a list triple on %s that no shape names',
    async (node, data) => {
      const result = await service().validate(
        dataset(rdf + shape + data + node + ' rdf:first "x".'),
      );
      expect(result.appliedShapeIds).toEqual(['https://generic.test/ObservationShape']);
      expect(result.errors.map((error) => error.code)).toEqual(['InViolation']);
    },
  );

  it('names an RDF list node of the data by its IRI', async () => {
    const result = await service().validate(
      dataset(
        rdf +
          'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:name; sh:minCount 1]. ex:item rdf:first ex:x; rdf:rest rdf:nil; a ex:A.',
      ),
    );
    expect(result.errors.map((error) => [error.code, error.focusNode])).toEqual([
      ['MinCountViolation', 'https://generic.test/item'],
    ]);
  });

  it('refuses a node of a list of the shapes as a predicate', async () => {
    await expect(
      service().validate(dataset(rdf + shape + 'ex:a ex:in1 "x".')),
    ).rejects.toMatchObject({ response: { code: 'InvalidShapesGraph' } });
  });

  // Every node of the list, not only its head, for each of the six parameters that take one.
  it.each([
    ['sh:in', 'sh:targetNode ex:t; sh:in ex:l1', '"a"', '"b"'],
    ['sh:and', 'sh:targetNode ex:t; sh:and ex:l1', 'ex:M1', 'ex:M2'],
    ['sh:or', 'sh:targetNode ex:t; sh:or ex:l1', 'ex:M1', 'ex:M2'],
    ['sh:xone', 'sh:targetNode ex:t; sh:xone ex:l1', 'ex:M1', 'ex:M2'],
    ['sh:languageIn', 'sh:targetNode ex:t; sh:languageIn ex:l1', '"en"', '"nl"'],
    [
      'sh:ignoredProperties',
      'sh:targetNode ex:t; sh:closed true; sh:ignoredProperties ex:l1',
      'ex:p1',
      'ex:p2',
    ],
  ])(
    'refuses the second node of the list of %s as a predicate',
    async (_name, constraints, first, second) => {
      const shapes = `ex:S a sh:NodeShape; ${constraints}. ex:M1 sh:class ex:C. ex:M2 sh:class ex:D. ex:l1 rdf:first ${first}; rdf:rest ex:l2. ex:l2 rdf:first ${second}; rdf:rest rdf:nil. `;
      await expect(
        service().validate(dataset(rdf + shapes + 'ex:z ex:l2 "x".')),
      ).rejects.toMatchObject({ response: { code: 'InvalidShapesGraph' } });
    },
  );

  it.each([
    [
      'in a sequence',
      'ex:P sh:path ex:seq. ex:seq rdf:first ex:inner; rdf:rest ex:seq2. ex:seq2 rdf:first ex:q; rdf:rest rdf:nil.',
    ],
    [
      'in an alternative',
      'ex:P sh:path ex:alt. ex:alt sh:alternativePath ex:al1. ex:al1 rdf:first ex:inner; rdf:rest ex:al2. ex:al2 rdf:first ex:q; rdf:rest rdf:nil.',
    ],
  ])('refuses a path node %s as a predicate', async (_where, path) => {
    const shapes = `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ${path} ex:inner sh:inversePath ex:p. `;
    await expect(
      service().validate(dataset(rdf + shapes + 'ex:z ex:inner "x".')),
    ).rejects.toMatchObject({ response: { code: 'InvalidShapesGraph' } });
  });

  it.each([
    ['sh:minCount 1', true],
    ['sh:maxCount 0', false],
  ])('follows a complex path inside a sequence path, with %s', async (constraint, valid) => {
    const shapes = `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:seq; ${constraint}. ex:seq rdf:first ex:inv; rdf:rest ex:seq2. ex:seq2 rdf:first ex:q; rdf:rest rdf:nil. ex:inv sh:inversePath ex:p. `;
    expect(
      (await service().validate(dataset(rdf + shapes + 'ex:a a ex:A. ex:b ex:p ex:a; ex:q ex:c.')))
        .valid,
    ).toBe(valid);
  });

  // A list that a path and sh:in both name: whichever triple comes first, the path's members are walked.
  it('treats a list that a path and a list parameter both name the same, in either order', async () => {
    const path = 'ex:P sh:path ex:L; sh:minCount 1. ';
    const inList = 'ex:T a sh:NodeShape; sh:targetClass ex:Nothing; sh:in ex:L. ';
    const rest =
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:L rdf:first ex:inv; rdf:rest ex:L2. ex:L2 rdf:first ex:q; rdf:rest rdf:nil. ex:inv sh:inversePath ex:p. ex:a a ex:A. ex:b ex:p ex:a; ex:q ex:c. ';
    expect((await service().validate(dataset(rdf + path + inList + rest))).valid).toBe(true);
    expect((await service().validate(dataset(rdf + inList + path + rest))).valid).toBe(true);
  });

  // A literal that spells the IRI of a list or path node, such as an xsd:anyURI written by mistake.
  it.each([
    [
      'sh:in',
      'ex:S a sh:NodeShape; sh:targetNode ex:t; sh:in "https://generic.test/l1"^^xsd:anyURI. ex:l1 rdf:first "a"; rdf:rest rdf:nil.',
    ],
    [
      'sh:path',
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:P sh:path "https://generic.test/inv"; sh:maxCount 0. ex:inv sh:inversePath ex:p.',
    ],
    [
      'rdf:rest',
      'ex:S a sh:NodeShape; sh:targetNode ex:t; sh:in ex:l1. ex:l1 rdf:first "a"; rdf:rest "https://generic.test/l2". ex:l2 rdf:first "b"; rdf:rest rdf:nil.',
    ],
  ])('refuses a literal in place of a list or path node (%s)', async (_where, shapes) => {
    await expect(service().validate(dataset(rdf + shapes))).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph' },
    });
  });

  it.each([
    [
      'a path',
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:i. ex:i sh:inversePath ex:i.',
    ],
    [
      'a list',
      'ex:S a sh:NodeShape; sh:targetNode ex:t; sh:in ex:l1. ex:l1 rdf:first "a"; rdf:rest ex:l2. ex:l2 rdf:first "b"; rdf:rest ex:l1.',
    ],
  ])('refuses a cycle in %s of the shapes quickly', async (_what, shapes) => {
    await expect(service(2000).validate(dataset(rdf + shapes))).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph' },
    });
  });

  // A list written on a predicate before a shape names it as its path turns the path into a sequence;
  // that cannot pass unseen, since the predicate then occurs as a predicate as soon as data uses it.
  it('refuses a predicate with list triples as the path of a shape once data uses the predicate', async () => {
    const planted =
      'ex:hasStatus rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest rdf:nil. ';
    await expect(service().validate(dataset(rdf + shape + planted + bogus))).rejects.toMatchObject({
      response: { code: 'InvalidShapesGraph' },
    });
  });
});

// A type is an IRI: a literal that spells a SHACL class is data, in the shape check too (#124).
describe('the shape check compares rdf:type objects by term kind', () => {
  const SH = 'http://www.w3.org/ns/shacl#';
  const typed = (cls: string, literal: boolean) =>
    `rdf:type ${literal ? JSON.stringify(SH + cls) : 'sh:' + cls}`;
  const rdf = '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. ';
  it.each([
    [
      'sh:PropertyShape on a shape without a path',
      (literal: boolean) =>
        `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:node ex:T. ex:T ${typed('PropertyShape', literal)}; sh:nodeKind sh:IRI.`,
    ],
    [
      'sh:NodeShape on a property shape',
      (literal: boolean) =>
        `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:p; ${typed('NodeShape', literal)}.`,
    ],
    ...['ConstraintComponent', 'JSConstraint', 'SPARQLConstraint', 'SPARQLTarget'].map(
      (cls) =>
        [`sh:${cls} on a data node`, (literal: boolean) => `ex:x ${typed(cls, literal)}.`] as const,
    ),
  ] as const)('accepts a literal that spells %s, and refuses the IRI', async (_case, shapes) => {
    expect((await service().validate(dataset(rdf + shapes(true) + ' ex:a a ex:A.'))).valid).toBe(
      true,
    );
    await expect(
      service().validate(dataset(rdf + shapes(false) + ' ex:a a ex:A.')),
    ).rejects.toMatchObject({ response: { code: 'InvalidShapesGraph' } });
  });
});

// Two values of a parameter that shacl-engine reads as one value (#78). SHACL Core allows sh:in and
// sh:languageIn once in a shape. It allows sh:hasValue, sh:equals, sh:disjoint, sh:lessThan and
// sh:lessThanOrEquals more than once, as a conjunction, but the engine fails on two values of
// sh:hasValue and compares the others with the values of every predicate of the focus node: HD
// refuses those too.
// The engine evaluates two values of sh:not as SHACL Core does, so they stay accepted.
describe('two values of a parameter that the engine reads as one value', () => {
  const SH = 'http://www.w3.org/ns/shacl#';
  const node = (constraints: string) =>
    `ex:S a sh:NodeShape; sh:targetClass ex:A; ${constraints}. `;
  const property = (constraints: string) =>
    `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:p; ${constraints}. `;
  const data = 'ex:n a ex:A; ex:p ex:x.';
  const multiple = (name: string) => `Multiple SHACL parameter values for ${SH}${name}`;
  const unsupported = (name: string) =>
    `Unsupported SHACL construct: more than one value of ${SH}${name} in a shape, which the engine reads as one value`;

  it.each([
    ['sh:in', node('sh:in (ex:x); sh:in (ex:y)'), multiple('in')],
    ['sh:in on a property shape', property('sh:in (ex:x), (ex:y)'), multiple('in')],
    ['sh:languageIn', property('sh:languageIn ("en"), ("nl")'), multiple('languageIn')],
    ['sh:hasValue', node('sh:hasValue ex:x; sh:hasValue ex:y'), unsupported('hasValue')],
    [
      'sh:hasValue on a property shape',
      property('sh:hasValue ex:x, ex:y'),
      unsupported('hasValue'),
    ],
    ['sh:equals', property('sh:equals ex:q, ex:r'), unsupported('equals')],
    ['sh:disjoint', property('sh:disjoint ex:q, ex:r'), unsupported('disjoint')],
    ['sh:lessThan', property('sh:lessThan ex:q, ex:r'), unsupported('lessThan')],
    [
      'sh:lessThanOrEquals',
      property('sh:lessThanOrEquals ex:q, ex:r'),
      unsupported('lessThanOrEquals'),
    ],
  ])('refuses two values of %s, naming the parameter', async (_case, shapes, message) => {
    await expect(service().validate(dataset(shapes + data))).rejects.toMatchObject({
      status: 400,
      response: { code: 'InvalidShapesGraph', message },
    });
  });

  it.each([
    ['sh:in', node('sh:in (ex:n ex:x)'), data],
    ['sh:languageIn', property('sh:languageIn ("en" "nl")'), 'ex:n a ex:A; ex:p "x"@nl.'],
    ['sh:hasValue', property('sh:hasValue ex:x'), data],
    ['sh:equals', property('sh:equals ex:q'), 'ex:n a ex:A; ex:p ex:x; ex:q ex:x.'],
    ['sh:disjoint', property('sh:disjoint ex:q'), 'ex:n a ex:A; ex:p ex:x; ex:q ex:y.'],
    ['sh:lessThan', property('sh:lessThan ex:q'), 'ex:n a ex:A; ex:p 1; ex:q 2.'],
    ['sh:lessThanOrEquals', property('sh:lessThanOrEquals ex:q'), 'ex:n a ex:A; ex:p 2; ex:q 2.'],
  ])('accepts one value of %s', async (_case, shapes, nodes) => {
    expect((await service().validate(dataset(shapes + nodes))).valid).toBe(true);
  });

  // Each value of sh:not is a constraint of its own: a node that has either shape violates, once for
  // each shape it has.
  const not = (shape: string) =>
    `NotViolation Value does have shape <https://generic.test/${shape}>`;
  it.each([
    ['neither shape', 'ex:n a ex:A; ex:p ex:x.', []],
    ['the first shape', 'ex:n a ex:A, ex:B.', [not('NotB')]],
    ['the second shape', 'ex:n a ex:A, ex:C.', [not('NotC')]],
    ['both shapes', 'ex:n a ex:A, ex:B, ex:C.', [not('NotB'), not('NotC')]],
  ])(
    'takes two values of sh:not as a conjunction: a node with %s',
    async (_case, nodes, results) => {
      const shapes =
        node('sh:not ex:NotB, ex:NotC') + 'ex:NotB sh:class ex:B. ex:NotC sh:class ex:C. ';
      const result = await service().validate(dataset(shapes + nodes));
      expect(result.valid).toBe(results.length === 0);
      expect(result.errors.map((error) => `${error.code} ${error.message}`).sort()).toEqual(
        results,
      );
    },
  );
});
