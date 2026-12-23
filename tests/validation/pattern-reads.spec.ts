import { describe, expect, it } from 'vitest';

import type { CoreTerm, CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  affectedFocusNodes,
  type DatasetChange,
  focusSubgraph,
  type GraphReader,
  isIri,
  termKey,
  uniqueTerms,
} from '../../src/validation/shacl/core-incremental';
import type {
  PathStep,
  ReadModel,
  ReadPattern,
} from '../../src/validation/shacl/core-read-patterns';
import { ValueSet } from '../../src/validation/shacl/value-set';

// Incremental validation reads the dataset by the read patterns of the shapes. Nested shapes have
// thousands of them, most of which begin with the same steps; following each on its own read the
// same nodes again for each, so that a write took longer than a full validation (#319).

const iri = (value: string): CoreTerm => ({ type: 'iri', value: `urn:example:${value}` });
const literal = (value: string): CoreTerm => ({ type: 'literal', value: `urn:example:${value}` });
const step = (predicate: string, inverse = false): PathStep => ({
  predicate: `urn:example:${predicate}`,
  inverse,
});
const model = (patterns: ReadPattern[]): ReadModel => ({
  incremental: true,
  patterns,
  shapeSubjects: new ValueSet(),
});

/** A reader of a dataset in memory, which counts its reads. */
function readerOf(dataset: readonly CoreTriple[]) {
  const counted = { reads: 0 };
  const reader: GraphReader = {
    async triplesOfSubjects(nodes) {
      counted.reads += 1;
      const wanted = new Set(nodes.map(termKey));
      return dataset.filter((triple) => wanted.has(termKey(triple.subject)));
    },
    async triplesWithObjects(predicates, nodes) {
      counted.reads += 1;
      const wanted = new Set(nodes.map(termKey));
      return dataset.filter(
        (triple) =>
          predicates.some((predicate) => isIri(triple.predicate, predicate)) &&
          wanted.has(termKey(triple.object)),
      );
    },
  };
  return { reader, counted };
}

/** The nodes that the steps reach from `nodes`, one step at a time. */
function walk(
  dataset: readonly CoreTriple[],
  nodes: readonly CoreTerm[],
  steps: readonly PathStep[],
) {
  const reached: CoreTerm[][] = [[...nodes]];
  for (const { predicate, inverse } of steps) {
    const from = new Set(reached.at(-1)!.map(termKey));
    reached.push(
      dataset
        .filter(
          (triple) =>
            isIri(triple.predicate, predicate) &&
            from.has(termKey(inverse ? triple.object : triple.subject)),
        )
        .map((triple) => (inverse ? triple.subject : triple.object)),
    );
  }
  return reached;
}

/** What the two functions give by their definition: each pattern followed on its own. */
const byDefinition = {
  focus: (patterns: readonly ReadPattern[], change: DatasetChange, dataset: CoreTriple[]) =>
    patterns.flatMap(({ steps, predicate, inverse }) => {
      const read = [...change.deleted, ...change.inserted]
        .filter((triple) => predicate === undefined || isIri(triple.predicate, predicate))
        .map((triple) => (inverse ? triple.object : triple.subject));
      const back = steps.map((each) => ({ ...each, inverse: !each.inverse })).reverse();
      return walk(dataset, read, back).at(-1)!;
    }),
  subgraph: (patterns: readonly ReadPattern[], focus: CoreTerm[], dataset: CoreTriple[]) => {
    const nodes = new Set(focus.map(termKey));
    const backwards = new Set<CoreTriple>();
    for (const { steps, predicate, inverse } of patterns) {
      const reached = walk(dataset, focus, steps);
      for (const node of reached.flat()) nodes.add(termKey(node));
      if (!inverse || predicate === undefined) continue;
      const ends = new Set(reached.at(-1)!.map(termKey));
      for (const triple of dataset)
        if (isIri(triple.predicate, predicate) && ends.has(termKey(triple.object)))
          backwards.add(triple);
    }
    return dataset.filter((triple) => nodes.has(termKey(triple.subject)) || backwards.has(triple));
  },
};

const keys = (terms: readonly CoreTerm[]) => uniqueTerms(terms).map(termKey).sort();
const ids = (triples: readonly CoreTriple[]) => triples.map((triple) => triple.id).sort();

describe('the reads of incremental validation', () => {
  it('give the focus nodes and the triples that each read pattern gives on its own', async () => {
    let seed = 319;
    const random = (below: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % below;
    };
    const predicate = () => `p${random(4)}`;
    let walkedFurther = 0,
      readBackwards = 0;
    for (let round = 0; round < 2_000; round++) {
      // A literal of the spelling of an IRI is another node.
      const node = () => (random(6) === 0 ? literal : iri)(`n${random(8)}`);
      const dataset: CoreTriple[] = Array.from({ length: 5 + random(25) }, (_, index) => ({
        id: String(index),
        subject: iri(`n${random(8)}`),
        predicate: iri(predicate()),
        object: node(),
      }));
      const patterns: ReadPattern[] = [
        { steps: [], predicate: undefined, inverse: false },
        ...Array.from({ length: 1 + random(8) }, () => {
          const any = random(5) === 0;
          return {
            steps: Array.from({ length: random(4) }, () => step(predicate(), random(3) === 0)),
            predicate: any ? undefined : `urn:example:${predicate()}`,
            inverse: !any && random(3) === 0,
          };
        }),
      ];
      const change: DatasetChange = {
        deleted: Array.from({ length: random(3) }, (_, index) => ({
          id: `deleted ${index}`,
          subject: iri(`n${random(8)}`),
          predicate: iri(predicate()),
          object: node(),
        })),
        inserted: dataset.slice(0, random(4)),
      };
      const { reader } = readerOf(dataset);
      const shapes = model(patterns);
      const focus = await affectedFocusNodes(shapes, change, reader);
      expect(keys(focus), `round ${round}`).toEqual(
        keys(byDefinition.focus(patterns, change, dataset)),
      );
      expect(focus, `round ${round}`).toHaveLength(keys(focus).length);
      const subgraph = await focusSubgraph(shapes, focus, reader);
      const expected = byDefinition.subgraph(patterns, focus, dataset);
      expect(ids(subgraph), `round ${round}`).toEqual(ids(expected));

      const changedSubjects = [...change.deleted, ...change.inserted].map((each) => each.subject);
      if (keys(focus).length > keys(changedSubjects).length) walkedFurther += 1;
      const ofNodes = byDefinition.subgraph(
        patterns.map((pattern) => ({ ...pattern, predicate: undefined, inverse: false })),
        focus,
        dataset,
      );
      if (expected.length > ofNodes.length) readBackwards += 1;
    }
    // The cases take the steps and the backward reads, rather than only the changed subjects.
    expect(walkedFurther).toBeGreaterThan(500);
    expect(readBackwards).toBeGreaterThan(100);
  });

  // The patterns of node shapes over `width` properties whose values are validated by a shared node
  // shape, whose values are validated by a leaf shape: 1 + 31 · width patterns. The write reaches
  // the same nodes at every width.
  it('take as many reads for thousands of read patterns as for a few', async () => {
    const reads = async (width: number) => {
      const patterns: ReadPattern[] = [{ steps: [], predicate: undefined, inverse: false }];
      const end = (steps: PathStep[], predicate: string) =>
        patterns.push({ steps, predicate: `urn:example:${predicate}`, inverse: false });
      for (let p = 0; p < width; p++) {
        end([], `p${p}`);
        for (let q = 0; q < 6; q++) {
          end([step(`p${p}`)], `q${q}`);
          for (let l = 0; l < 4; l++) end([step(`p${p}`), step(`q${q}`)], `l${l}`);
        }
      }
      expect(patterns).toHaveLength(1 + 31 * width);
      const triple = (id: number, subject: string, predicate: string, object: CoreTerm) => ({
        id: String(id),
        subject: iri(subject),
        predicate: iri(predicate),
        object,
      });
      const dataset = [
        triple(1, 'focus', 'p0', iri('value')),
        triple(2, 'focus', 'p1', iri('value')),
        triple(3, 'value', 'q0', iri('leaf')),
        triple(4, 'leaf', 'l0', literal('text')),
      ];
      const shapes = model(patterns);
      const { reader, counted } = readerOf(dataset);
      const counts: number[] = [];
      for (const inserted of dataset) {
        const before = counted.reads;
        const focus = await affectedFocusNodes(
          shapes,
          { deleted: [], inserted: [inserted] },
          reader,
        );
        expect(keys(focus)).toContain(termKey(iri('focus')));
        expect(await focusSubgraph(shapes, focus, reader)).toHaveLength(4);
        counts.push(counted.reads - before);
      }
      return counts;
    };
    const few = await reads(2);
    expect(await reads(500)).toEqual(few);
    expect(Math.max(...few)).toBeLessThanOrEqual(12);
  });

  // A new resource two steps from its focus node, with all its properties: each changed triple is read
  // by another pattern, and all of them lead back along the same steps.
  it('take as many reads for a write of many properties of a node as for one', async () => {
    const properties = Array.from({ length: 50 }, (_, index) => `l${index}`);
    const shapes = model([
      { steps: [], predicate: undefined, inverse: false },
      ...properties.map((property) => ({
        steps: [step('p'), step('q')],
        predicate: `urn:example:${property}`,
        inverse: false,
      })),
    ]);
    const triple = (subject: string, predicate: string, object: CoreTerm): CoreTriple => ({
      id: `${subject} ${predicate}`,
      subject: iri(subject),
      predicate: iri(predicate),
      object,
    });
    const leaf = properties.map((property) => triple('leaf', property, literal('text')));
    const dataset = [
      triple('focus', 'p', iri('value')),
      triple('value', 'q', iri('leaf')),
      triple('focus 2', 'p', iri('value 2')),
      triple('value 2', 'q', iri('leaf 2')),
      ...leaf,
    ];
    const reads = async (inserted: CoreTriple[]) => {
      const { reader, counted } = readerOf(dataset);
      const focus = await affectedFocusNodes(shapes, { deleted: [], inserted }, reader);
      return { focus: keys(focus), reads: counted.reads };
    };
    const one = await reads(leaf.slice(0, 1));
    expect(one).toEqual({ focus: keys([iri('focus'), iri('leaf')]), reads: 2 });
    expect(await reads(leaf)).toEqual(one);
    // Properties of other nodes lead elsewhere, so they are walked back on their own.
    expect(await reads([...leaf, triple('leaf 2', 'l0', literal('text'))])).toEqual({
      focus: keys(['focus', 'leaf', 'focus 2', 'leaf 2'].map(iri)),
      reads: 4,
    });
  });

  it('go by trees that are made once for the shapes', async () => {
    const patterns: ReadPattern[] = [
      { steps: [], predicate: undefined, inverse: false },
      { steps: [step('p')], predicate: 'urn:example:q', inverse: false },
    ];
    let passes = 0;
    const shapes: ReadModel = {
      ...model([]),
      get patterns() {
        passes += 1;
        return patterns;
      },
    };
    const inserted = [{ id: '1', subject: iri('a'), predicate: iri('q'), object: iri('b') }];
    for (let write = 0; write < 3; write++) {
      const { reader } = readerOf(inserted);
      const focus = await affectedFocusNodes(shapes, { deleted: [], inserted }, reader);
      await focusSubgraph(shapes, focus, reader);
    }
    expect(passes).toBe(1);
  });
});
