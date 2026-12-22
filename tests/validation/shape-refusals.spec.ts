import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { testConfig } from '../test-config.helper';

// The worker's check of the shapes answers InvalidShapesGraph from many branches, so a test that asserts
// only the code passes when another branch than the one meant refuses the shape (#135). Each branch has a
// shape here that it refuses, with its message, which tells it from the others. The branches of the paths
// the engine does not follow are in property-paths.spec.ts, those of sh:flags, sh:pattern and the tags of
// sh:languageIn in shacl-core-deviations.spec.ts, and the takeover of list triples in auth.e2e-spec.ts.

const EX = 'https://refusals.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix owl: <http://www.w3.org/2002/07/owl#>. `;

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
  expect(service.validate(dataset(turtle)), turtle).rejects.toMatchObject({
    response: { code: 'InvalidShapesGraph', message },
  });
const accepted = async (turtle: string) =>
  expect((await service.validate(dataset(turtle))).valid, turtle).toBe(true);

/** A node shape, or a property shape on ex:p, with the given constraints. */
const node = (constraints: string) => `ex:S a sh:NodeShape; sh:targetNode ex:a; ${constraints}.`;
const property = (constraints: string) =>
  `ex:S a sh:NodeShape; sh:targetNode ex:a; sh:property ex:P. ex:P sh:path ex:p; ${constraints}.`;

describe('the refusals of RDF lists', () => {
  // The node by its IRI, not by the label that the worker gives it (#216).
  const MALFORMED_NODE = `Malformed RDF list at ${EX}l1`;
  it.each([
    ['a literal in place of the list', node('sh:in "ex"'), 'Malformed RDF list at the literal ex'],
    [
      'a literal in place of a later list node',
      node('sh:in ex:l1') + ' ex:l1 rdf:first "a"; rdf:rest "ex:l2".',
      'Malformed RDF list at the literal ex:l2',
    ],
    ['a node without list triples', node('sh:in ex:l1'), MALFORMED_NODE],
    ['a node without rdf:rest', node('sh:in ex:l1') + ' ex:l1 rdf:first "a".', MALFORMED_NODE],
    ['a node without rdf:first', node('sh:in ex:l1') + ' ex:l1 rdf:rest rdf:nil.', MALFORMED_NODE],
    [
      'a node with two values of rdf:first',
      node('sh:in ex:l1') + ' ex:l1 rdf:first "a", "b"; rdf:rest rdf:nil.',
      MALFORMED_NODE,
    ],
    [
      'a node with two values of rdf:rest',
      node('sh:in ex:l1') +
        ' ex:l1 rdf:first "a"; rdf:rest rdf:nil, ex:l2. ex:l2 rdf:first "b"; rdf:rest rdf:nil.',
      MALFORMED_NODE,
    ],
    [
      'a list that returns to itself',
      node('sh:in ex:l1') +
        ' ex:l1 rdf:first "a"; rdf:rest ex:l2. ex:l2 rdf:first "b"; rdf:rest ex:l1.',
      'Cyclic RDF list',
    ],
  ])('%s', async (_case, shapes, message) => {
    await refused(shapes, message);
  });
});

describe('the refusals of property paths', () => {
  it.each([
    ['a literal path', 'ex:P sh:path "ex:p"', 'Invalid SHACL path: the literal ex:p'],
    // ex:l1 is a list node to the shapes, so it is no predicate; as a path it has no operator.
    [
      'a path node without an operator',
      'ex:P sh:path ex:l1. ex:T a sh:NodeShape; sh:in ex:l1',
      'Invalid SHACL path',
    ],
    [
      'a path that returns to itself',
      'ex:P sh:path ex:i. ex:i sh:inversePath ex:i',
      'Cyclic SHACL path',
    ],
    [
      'a path node with two operators',
      'ex:P sh:path ex:i. ex:i sh:inversePath ex:p; sh:zeroOrMorePath ex:q',
      'Ambiguous SHACL path',
    ],
    [
      'a sequence of one step',
      'ex:P sh:path (ex:p)',
      'SHACL sequence/alternative path requires at least two members',
    ],
    [
      'an alternative of one member',
      'ex:P sh:path [sh:alternativePath (ex:p)]',
      'SHACL sequence/alternative path requires at least two members',
    ],
  ])('%s', async (_case, path, message) => {
    await refused(`ex:S a sh:NodeShape; sh:targetNode ex:a; sh:property ex:P. ${path}.`, message);
  });

  it('a node of a path or list of the shapes used as a predicate', async () => {
    await refused(
      node('sh:in ex:l1') + ' ex:l1 rdf:first "a"; rdf:rest rdf:nil. ex:x ex:l1 "y".',
      `A node of an RDF list or path of the shapes is used as a predicate: ${EX}l1`,
    );
  });
});

describe('the refusals of constructs outside SHACL Core', () => {
  it.each<[string, string, string]>([
    [
      'an unknown sh: predicate on a shape',
      node('sh:unknownParameter 1'),
      `Unsupported SHACL construct ${SH}unknownParameter`,
    ],
    ['a SPARQL constraint', node('sh:sparql ex:query'), `Unsupported SHACL construct ${SH}sparql`],
    ...['sparql', 'rule', 'js', 'target', 'expression', 'values'].map(
      (name) =>
        [
          `sh:${name} on a node that nothing else makes a shape`,
          `ex:x sh:${name} ex:r.`,
          `Unsupported SHACL construct ${SH}${name}`,
        ] as [string, string, string],
    ),
    [
      'an import',
      'ex:ontology owl:imports ex:other.',
      'Unsupported SHACL/import construct http://www.w3.org/2002/07/owl#imports',
    ],
    ...['ConstraintComponent', 'JSConstraint', 'SPARQLConstraint', 'SPARQLTarget'].map(
      (name) =>
        [
          `an instance of sh:${name}`,
          `ex:x a sh:${name}.`,
          'Unsupported SHACL/import construct http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        ] as [string, string, string],
    ),
  ])('%s', async (_case, shapes, message) => {
    await refused(shapes, message);
  });
});

describe('the refusals of parameter values', () => {
  it.each([
    'class',
    'datatype',
    'nodeKind',
    'targetClass',
    'targetSubjectsOf',
    'targetObjectsOf',
    'equals',
    'disjoint',
    'lessThan',
    'lessThanOrEquals',
    'severity',
  ])('a literal as sh:%s', async (name) => {
    await refused(property(`sh:${name} "${EX}x"`), `SHACL ${name} requires an IRI`);
  });

  it('a node kind that SHACL does not define', async () => {
    await refused(node('sh:nodeKind ex:Iri'), 'Unknown SHACL node kind');
    for (const kind of [
      'IRI',
      'Literal',
      'BlankNode',
      'BlankNodeOrIRI',
      'BlankNodeOrLiteral',
      'IRIOrLiteral',
    ]) {
      await accepted(`ex:S a sh:NodeShape; sh:targetClass ex:Nothing; sh:nodeKind sh:${kind}.`);
    }
  });

  it.each([
    ['pattern', '5'],
    ['pattern', '"^a"@en'],
    ['pattern', 'ex:a'],
    ['flags', '5'],
    ['flags', '"i"@en'],
  ])('sh:%s %s, which is not a string', async (name, value) => {
    await refused(
      property(name === 'pattern' ? `sh:pattern ${value}` : `sh:pattern "^a"; sh:flags ${value}`),
      `SHACL ${name} requires a string`,
    );
  });

  it('a pattern that is no regular expression', async () => {
    await refused(property('sh:pattern "("'), 'Invalid SHACL pattern or flags');
  });

  describe.each([
    'minCount',
    'maxCount',
    'minLength',
    'maxLength',
    'qualifiedMinCount',
    'qualifiedMaxCount',
  ])('sh:%s', (name) => {
    it.each(['-1', '1.5', '"1"', '"1"^^xsd:int', '"+1"^^xsd:integer', 'true', 'ex:one'])(
      '%s, which is no count',
      async (value) => {
        await refused(
          property(`sh:qualifiedValueShape ex:Q; sh:${name} ${value}`) + ' ex:Q sh:class ex:C.',
          `Invalid SHACL count ${name}`,
        );
      },
    );
  });

  describe.each(['deactivated', 'closed', 'uniqueLang', 'qualifiedValueShapesDisjoint'])(
    'sh:%s',
    (name) => {
      it.each(['"true"', '1', '"yes"^^xsd:boolean', 'ex:true'])(
        '%s, which is no boolean',
        async (value) => {
          await refused(property(`sh:${name} ${value}`), `Invalid SHACL boolean ${name}`);
        },
      );
    },
  );

  it.each<[string, string, string]>([
    [
      'a language-tagged member of sh:languageIn',
      'sh:languageIn ("nl" "en"@en)',
      'languageIn requires string list members',
    ],
    [
      'an IRI member of sh:languageIn',
      'sh:languageIn (ex:nl)',
      'languageIn requires string list members',
    ],
    [
      'a literal member of sh:ignoredProperties',
      'sh:closed true; sh:ignoredProperties (ex:p "ex:q")',
      'ignoredProperties requires IRI list members',
    ],
    ...['and', 'or', 'xone'].map(
      (name) =>
        [
          `a literal member of sh:${name}`,
          `sh:${name} (ex:Q "ex:R")`,
          'Logical shape list members must be resources',
        ] as [string, string, string],
    ),
    ...['property', 'node', 'not', 'qualifiedValueShape'].map(
      (name) =>
        [`a literal as sh:${name}`, `sh:${name} "ex:Q"`, 'Shape references must be resources'] as [
          string,
          string,
          string,
        ],
    ),
  ])('%s', async (_case, constraints, message) => {
    await refused(property(constraints) + ' ex:Q sh:class ex:C.', message);
  });
});

describe('the refusals of the form of a shape', () => {
  it.each([
    [
      'a shape that refers to itself',
      'ex:S a sh:NodeShape; sh:node ex:S.',
      `Recursive shape dependency at ${EX}S`,
    ],
    // ex:l1 is a list node as well, which the worker knows by a label (#216).
    [
      'a list node that refers to itself as a shape',
      'ex:S a sh:NodeShape; sh:node ex:l1; sh:in ex:l1. ex:l1 rdf:first ex:a; rdf:rest rdf:nil; sh:node ex:l1.',
      `Recursive shape dependency at ${EX}l1`,
    ],
    [
      'shapes that refer to each other',
      'ex:S a sh:NodeShape; sh:node ex:T. ex:T sh:not ex:U. ex:U sh:or (ex:S ex:V). ex:V sh:class ex:C.',
      `Recursive shape dependency at ${EX}S`,
    ],
    // A disjoint qualified value shape applies the qualified value shapes of its siblings to its
    // values; here one of them has the disjoint shape as a property shape again.
    ...['true', '"1"^^xsd:boolean'].map(
      (disjoint) =>
        [
          `a disjoint qualified value shape (${disjoint}) whose sibling leads back to it`,
          `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P, ex:P2. ex:P sh:path ex:p; sh:qualifiedValueShape ex:Q; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint ${disjoint}. ex:P2 sh:path ex:p; sh:qualifiedValueShape ex:Q2. ex:Q sh:class ex:C. ex:Q2 sh:property ex:P.`,
          `Recursive shape dependency at ${EX}P`,
        ] as [string, string, string],
    ),
    // The same, where the check reaches the siblings first from another disjoint shape of ex:S.
    [
      'a disjoint qualified value shape whose sibling leads back to it, after another disjoint one',
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P1, ex:P, ex:P2. ex:P1 sh:path ex:p; sh:qualifiedValueShape ex:Q1; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:P sh:path ex:p; sh:qualifiedValueShape ex:Q; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:P2 sh:path ex:p; sh:qualifiedValueShape ex:Q2. ex:Q1 sh:class ex:C. ex:Q sh:class ex:C. ex:Q2 sh:property ex:P.',
      `Recursive shape dependency at ${EX}P`,
    ],
    [
      'a property shape without a path, by sh:property',
      'ex:S a sh:NodeShape; sh:targetNode ex:a; sh:property ex:P. ex:P sh:class ex:C.',
      'Property shape requires exactly one path',
    ],
    [
      'a property shape with two paths, by sh:property',
      'ex:S a sh:NodeShape; sh:targetNode ex:a; sh:property ex:P. ex:P sh:path ex:p, ex:q.',
      'Property shape requires exactly one path',
    ],
    [
      'a property shape without a path, by its type',
      'ex:P a sh:PropertyShape; sh:targetNode ex:a; sh:class ex:C.',
      'Property shape requires exactly one path',
    ],
    [
      'a property shape with two paths that no shape names',
      'ex:P sh:targetNode ex:a; sh:path ex:p, ex:q.',
      'Property shape has multiple paths',
    ],
    [
      'a node shape with a path',
      'ex:S a sh:NodeShape; sh:targetNode ex:a; sh:path ex:p.',
      'Node shape cannot have a path',
    ],
    [
      'a qualified minimum without a shape',
      property('sh:qualifiedMinCount 1'),
      'Qualified count requires qualifiedValueShape',
    ],
    [
      'a qualified maximum without a shape',
      property('sh:qualifiedMaxCount 1'),
      'Qualified count requires qualifiedValueShape',
    ],
  ])('%s', async (_case, shapes, message) => {
    await refused(shapes, message);
  });

  // The engine reads the disjointness only beside sh:qualifiedValueShape, so without one a shape has
  // no siblings to refer to: nothing recurses here.
  it('accepts a disjoint shape without a qualified value shape whose sibling leads to it', async () => {
    for (const disjoint of ['true', '"1"^^xsd:boolean'])
      await accepted(
        `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P0, ex:P2. ex:P0 sh:path ex:p; sh:minCount 1; sh:qualifiedValueShapesDisjoint ${disjoint}. ex:P2 sh:path ex:p; sh:qualifiedValueShape ex:Q2; sh:qualifiedMinCount 1. ex:Q2 sh:node ex:P0.`,
      );
  });

  it.each([
    'minCount 1',
    'maxCount 1',
    'uniqueLang true',
    'lessThan ex:q',
    'lessThanOrEquals ex:q',
    'qualifiedValueShape ex:Q',
    'qualifiedMinCount 1',
    'qualifiedMaxCount 1',
  ])('sh:%s on a node shape', async (constraint) => {
    await refused(
      node(`sh:${constraint}`) + ' ex:Q sh:class ex:C.',
      'Property-only constraint on a node shape',
    );
  });

  // SHACL allows each of these once. Every value is valid on its own, so only their number is refused.
  it.each([
    ['datatype', 'xsd:string, xsd:integer'],
    ['nodeKind', 'sh:IRI, sh:Literal'],
    ['minCount', '1, 2'],
    ['maxCount', '1, 2'],
    ['minLength', '1, 2'],
    ['maxLength', '1, 2'],
    ['minExclusive', '1, 2'],
    ['minInclusive', '1, 2'],
    ['maxExclusive', '1, 2'],
    ['maxInclusive', '1, 2'],
    ['pattern', '"a", "b"'],
    ['flags', '"i", "m"'],
    ['uniqueLang', 'true, false'],
    ['qualifiedValueShape', 'ex:Q, ex:R'],
    ['qualifiedMinCount', '1, 2'],
    ['qualifiedMaxCount', '1, 2'],
    ['qualifiedValueShapesDisjoint', 'false, "0"^^xsd:boolean'],
    ['closed', 'true, false'],
    ['ignoredProperties', '(ex:p), (ex:q)'],
    ['deactivated', 'true, false'],
    ['severity', 'sh:Warning, sh:Info'],
  ])('two values of sh:%s', async (name, values) => {
    const shape = name.startsWith('qualifiedM') ? 'sh:qualifiedValueShape ex:Q; ' : '';
    await refused(
      property(`${shape}sh:${name} ${values}`) + ' ex:Q sh:class ex:C. ex:R sh:class ex:D.',
      `Multiple SHACL parameter values for ${SH}${name}`,
    );
  });
});
