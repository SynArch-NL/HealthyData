import { describe, expect, it } from 'vitest';

import type { CoreTerm, CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  affectedFocusNodes,
  CostlyChange,
  type DatasetChange,
  focusSubgraph,
  type GraphReader,
  isIri,
  plannedReader,
  ReadBudget,
  termKey,
  uniqueTerms,
} from '../../src/validation/shacl/core-incremental';
import type {
  PathStep,
  ReadModel,
  ReadPattern,
} from '../../src/validation/shacl/core-read-patterns';
import { ValueSet } from '../../src/validation/shacl/value-set';

/** Reads that nothing ends. */
const UNBOUNDED = new ReadBudget(Infinity);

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
      const focus = await affectedFocusNodes(shapes, change, reader, UNBOUNDED);
      expect(keys(focus), `round ${round}`).toEqual(
        keys(byDefinition.focus(patterns, change, dataset)),
      );
      expect(focus, `round ${round}`).toHaveLength(keys(focus).length);
      const subgraph = await focusSubgraph(shapes, focus, reader, UNBOUNDED);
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
          UNBOUNDED,
        );
        expect(keys(focus)).toContain(termKey(iri('focus')));
        expect(await focusSubgraph(shapes, focus, reader, UNBOUNDED)).toHaveLength(4);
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
      const focus = await affectedFocusNodes(shapes, { deleted: [], inserted }, reader, UNBOUNDED);
      return { focus: keys(focus), reads: counted.reads };
    };
    const one = await reads(leaf.slice(0, 1));
    expect(one).toEqual({ focus: keys([iri('focus'), iri('leaf')]), reads: 2 });
    expect(await reads(leaf)).toEqual(one);
    // Two nodes, in another order for each property.
    const text = literal('text');
    expect(
      await reads([
        triple('leaf', 'l0', text),
        triple('leaf 2', 'l0', text),
        triple('leaf 2', 'l1', text),
        triple('leaf', 'l1', text),
      ]),
    ).toEqual({ focus: keys(['focus', 'leaf', 'focus 2', 'leaf 2'].map(iri)), reads: 2 });
    // A property of one more node starts a walk of its own, along what the other one has read.
    expect(await reads([...leaf, triple('leaf 2', 'l0', literal('text'))])).toEqual({
      focus: keys(['focus', 'leaf', 'focus 2', 'leaf 2'].map(iri)),
      reads: 2,
    });
  });

  // The walk back from a triple goes to the objects of a node where the pattern steps to its subjects,
  // and a triple that is read by its object starts at that object: one read each as well.
  it('take one read back for all patterns that read the triples of the same nodes', async () => {
    const properties = Array.from({ length: 50 }, (_, index) => `l${index}`);
    const dataset: CoreTriple[] = [
      { id: '1', subject: iri('leaf'), predicate: iri('of'), object: iri('focus') },
      { id: '2', subject: iri('other'), predicate: iri('ref'), object: iri('leaf') },
      ...properties.map((property, index) => ({
        id: `l${index}`,
        subject: iri('leaf'),
        predicate: iri(property),
        object: literal('text'),
      })),
    ];
    const { reader, counted } = readerOf(dataset);
    const focus = await affectedFocusNodes(
      model([
        ...properties.map((property) => ({
          steps: [step('of', true)],
          predicate: `urn:example:${property}`,
          inverse: false,
        })),
        { steps: [step('of', true)], predicate: 'urn:example:ref', inverse: true },
      ]),
      { deleted: [], inserted: dataset.slice(1) },
      reader,
      UNBOUNDED,
    );
    expect(keys(focus)).toEqual(keys([iri('focus')]));
    expect(counted.reads).toBe(1);
  });

  // The nodes that a walk starts from are told apart by their numbers, in the order of the change: the
  // nodes 1 and 2 of one predicate are not the node 12 of another.
  it('walk back from the changed nodes of each predicate', async () => {
    const nodes = Array.from({ length: 13 }, (_, index) => iri(`node ${index}`));
    const changed = (predicate: string, indexes: number[]): CoreTriple[] =>
      indexes.map((index) => ({
        id: `${predicate} ${index}`,
        subject: nodes[index]!,
        predicate: iri(predicate),
        object: literal('text'),
      }));
    const dataset = nodes.map((node, index) => ({
      id: String(index),
      subject: iri(`focus ${index}`),
      predicate: iri('p'),
      object: node,
    }));
    const pattern = (predicate: string, to: string) => ({
      steps: [step(to)],
      predicate: `urn:example:${predicate}`,
      inverse: false,
    });
    const focus = await affectedFocusNodes(
      model([pattern('all', 'nowhere'), pattern('some', 'p'), pattern('last', 'p')]),
      {
        deleted: [],
        inserted: [
          ...changed('all', [...nodes.keys()]),
          ...changed('some', [1, 2]),
          ...changed('last', [12]),
        ],
      },
      readerOf(dataset).reader,
      UNBOUNDED,
    );
    expect(keys(focus)).toEqual(keys([1, 2, 12].map((index) => iri(`focus ${index}`))));
  });

  // A node that the patterns reach along several ways, and that a later step reads again.
  it('read the triples of a node once for the subgraph', async () => {
    const dataset = [
      ['focus', 'p', 'shared'],
      ['focus', 'q', 'shared'],
      ['shared', 'p', 'focus'],
      ['shared', 'q', 'end'],
    ].map(([subject, predicate, object], index) => ({
      id: String(index),
      subject: iri(subject!),
      predicate: iri(predicate!),
      object: iri(object!),
    }));
    const { reader } = readerOf(dataset);
    const read: string[] = [];
    const subgraph = await focusSubgraph(
      model(
        ['p', 'q'].flatMap((first) =>
          ['p', 'q'].map((second) => ({
            steps: [step(first), step(second)],
            predicate: undefined,
            inverse: false,
          })),
        ),
      ),
      [iri('focus')],
      {
        ...reader,
        async triplesOfSubjects(nodes) {
          read.push(...nodes.map((node) => node.value));
          return reader.triplesOfSubjects(nodes);
        },
      },
      UNBOUNDED,
    );
    expect(ids(subgraph)).toEqual(ids(dataset));
    expect(read.sort()).toEqual(['end', 'focus', 'shared'].map((name) => iri(name).value));
  });

  // Nine levels of two properties each, and data in which every sequence of the first eight leads to x
  // from another node, so that each needs a read of its own.
  it('end where they take more than those of a full validation', async () => {
    const ways = (levels: number): string[][] =>
      levels === 0
        ? [[]]
        : ways(levels - 1).flatMap((way) => ['a', 'b'].map((name) => [...way, name + levels]));
    const shapes = model(
      [...Array(9).keys()].flatMap(ways).flatMap((way) =>
        ['a', 'b'].map((name) => ({
          steps: way.map((each) => step(each)),
          predicate: step(name + (way.length + 1)).predicate,
          inverse: false,
        })),
      ),
    );
    expect(shapes.patterns).toHaveLength(1022);
    // The node before x along the last steps of a way.
    const before = (way: string[]) => iri(way.length === 0 ? 'x' : way.join(' '));
    const dataset = [...Array(8).keys()].flatMap((skipped) => {
      const ends = new Set(ways(8).map((way) => way.slice(skipped).join(' ')));
      return [...ends].map((end) => {
        const [first, ...rest] = end.split(' ');
        return { id: end, subject: iri(end), predicate: iri(first!), object: before(rest) };
      });
    });
    expect(dataset).toHaveLength(510);
    const inserted = [{ id: 'new', subject: iri('x'), predicate: iri('a9'), object: iri('y') }];
    const affected = (triples: number) => {
      const { reader, counted } = readerOf([...dataset, ...inserted]);
      const change = { deleted: [], inserted };
      return {
        counted,
        focus: affectedFocusNodes(shapes, change, reader, new ReadBudget(triples)),
      };
    };
    const costly = affected(dataset.length);
    await expect(costly.focus).rejects.toBeInstanceOf(CostlyChange);
    // 10,510 triples of work, of which a read takes 150.
    expect(costly.counted.reads).toBeLessThanOrEqual(71);
    // A larger store leaves more: a full validation of it takes longer than these reads.
    await expect(affected(40_000).focus).resolves.toHaveLength(256);
  });

  // A node that has every property of those levels, at itself, is read once, but the walk goes along
  // its triples again for each sequence of steps.
  it('count the triples that a walk goes along without a read', async () => {
    const names = [...Array(9).keys()].flatMap((level) => [`a${level}`, `b${level}`]);
    const dataset = names.map((name) => ({
      id: name,
      subject: iri('x'),
      predicate: iri(name),
      object: iri('x'),
    }));
    const steps = (levels: number): PathStep[][] =>
      levels === 0
        ? [[]]
        : steps(levels - 1).flatMap((way) =>
            [`a${levels}`, `b${levels}`].map((name) => [...way, step(name)]),
          );
    const shapes = model(
      steps(8).map((way) => ({ steps: way, predicate: undefined, inverse: false })),
    );
    const { reader, counted } = readerOf(dataset);
    const subgraph = focusSubgraph(shapes, [iri('x')], reader, new ReadBudget(-9_000));
    await expect(subgraph).rejects.toBeInstanceOf(CostlyChange);
    expect(counted.reads).toBe(1);
  });

  // A pattern that reads the triples that point at a node, beside one that goes on along them, as
  // sh:path [sh:inversePath ex:member] with sh:class gives.
  it('read the triples that point at a node once for the subgraph', async () => {
    const dataset = ['a', 'b', 'c'].map((name) => ({
      id: name,
      subject: iri(name),
      predicate: iri('member'),
      object: iri('focus'),
    }));
    const { reader } = readerOf(dataset);
    let backwards = 0;
    const subgraph = await focusSubgraph(
      model([
        { steps: [], predicate: 'urn:example:member', inverse: true },
        { steps: [step('member', true)], predicate: 'urn:example:type', inverse: false },
      ]),
      [iri('focus')],
      {
        ...reader,
        triplesWithObjects(predicates, nodes) {
          backwards += 1;
          return reader.triplesWithObjects(predicates, nodes);
        },
      },
      UNBOUNDED,
    );
    expect(ids(subgraph)).toEqual(['a', 'b', 'c']);
    expect(backwards).toBe(1);
  });

  // Six inverse steps, and a node that points at itself: the walk comes to it at each of them, and asks
  // for the triples of a, b, a, b, a and c that point at it.
  it('read the triples that point at a node once, at however many places they are asked for', async () => {
    const dataset = ['a', 'b', 'c'].map((name) => ({
      id: name,
      subject: iri('x'),
      predicate: iri(name),
      object: iri('x'),
    }));
    const { reader } = readerOf(dataset);
    const asked: string[] = [];
    const patterns = [
      {
        steps: ['a', 'b', 'a', 'b', 'a', 'c'].map((name) => step(name, true)),
        predicate: 'urn:example:label',
        inverse: false,
      },
    ];
    const subgraph = await focusSubgraph(
      model(patterns),
      [iri('x')],
      {
        ...reader,
        triplesWithObjects(predicates, nodes) {
          asked.push(...predicates);
          return reader.triplesWithObjects(predicates, nodes);
        },
      },
      UNBOUNDED,
    );
    expect(ids(subgraph)).toEqual(['a', 'b', 'c']);
    expect(asked).toEqual(['a', 'b', 'c'].map((name) => step(name).predicate));
  });

  it('take more of the budget for long values', async () => {
    const read = (characters: number) => {
      const { reader } = readerOf([
        {
          id: '1',
          subject: iri('focus'),
          predicate: iri('p'),
          object: { type: 'literal', value: 'x'.repeat(characters) },
        },
      ]);
      const patterns = [{ steps: [], predicate: undefined, inverse: false }];
      return focusSubgraph(model(patterns), [iri('focus')], reader, new ReadBudget(-9_800));
    };
    await expect(read(10_000)).resolves.toHaveLength(1);
    await expect(read(1_000_000)).rejects.toBeInstanceOf(CostlyChange);
  });

  // Two reads, of the triples that point at the nodes and of those of the nodes, take 300 of 350.
  it('count what a read asks for, also when it gives nothing', async () => {
    const ask = (nodes: number, predicates: number, characters = 1) =>
      focusSubgraph(
        model(
          Array.from({ length: predicates }, (_, index) => ({
            steps: [step(`p${index}`, true)],
            predicate: undefined,
            inverse: false,
          })),
        ),
        Array.from({ length: nodes }, (_, index) => iri('n'.repeat(characters) + index)),
        readerOf([]).reader,
        new ReadBudget(-9_650),
      );
    await expect(ask(10, 10)).resolves.toEqual([]);
    // Each predicate is looked up at each node, which 9,900 times takes a third of the budget,
    await expect(ask(99, 100)).rejects.toBeInstanceOf(CostlyChange);
    // but not where that would take longer than to read again.
    await expect(ask(200, 100)).resolves.toEqual([]);
    await expect(ask(1, 1, 1_000_000)).rejects.toBeInstanceOf(CostlyChange);
  });

  // A dry run reads the planned triples with the stored ones, and there can be very many.
  it('find the inserted triples of a dry run without going through all of them at each read', async () => {
    let looked = 0;
    const inserted = Array.from({ length: 1_000 }, (_, index) => ({
      id: String(index),
      get subject() {
        looked += 1;
        return iri(`s${index}`);
      },
      predicate: iri('p'),
      get object() {
        looked += 1;
        return iri(`o${index}`);
      },
    }));
    const planned = plannedReader(readerOf([]).reader, { deleted: [], inserted });
    const made = looked;
    for (let index = 0; index < 10; index++) {
      expect(await planned.triplesOfSubjects([iri(`s${index}`)])).toEqual([inserted[index]]);
      expect(await planned.triplesWithObjects([step('p').predicate], [iri(`o${index}`)])).toEqual([
        inserted[index],
      ]);
    }
    // The comparisons look at the triples that were found.
    expect(looked - made).toBeLessThan(200);
  });

  it('go by places that are made once for the shapes', async () => {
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
      const focus = await affectedFocusNodes(shapes, { deleted: [], inserted }, reader, UNBOUNDED);
      await focusSubgraph(shapes, focus, reader, UNBOUNDED);
    }
    expect(passes).toBe(1);
  });
});
