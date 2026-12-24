import { describe, expect, it } from 'vitest';

import type { CoreTerm, CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  affectedFocusNodes,
  type GraphReader,
  ReadBudget,
} from '../../src/validation/shacl/core-incremental';
import type { PathStep, ReadModel } from '../../src/validation/shacl/core-read-patterns';
import { ValueSet } from '../../src/validation/shacl/value-set';

/** Reads that nothing ends. */
const UNBOUNDED = new ReadBudget(Infinity);

// More focus nodes than a call of a function takes arguments: V8 refuses one with more than about
// 125,000, so spreading the nodes into a call fails (#300).
const NODES = 200_000;
const P = 'urn:example:p';
const Q = 'urn:example:q';

const iri = (value: string): CoreTerm => ({ type: 'iri', value });
const triple = (index: number, subject: CoreTerm, predicate: string, object: CoreTerm) =>
  ({ id: String(index + 1), subject, predicate: iri(predicate), object }) satisfies CoreTriple;
/** A model with one read pattern: the triples with predicate P of a node, after the steps. */
const model = (steps: PathStep[]): ReadModel => ({
  incremental: true,
  patterns: [{ steps, predicate: P, inverse: false }],
  shapeSubjects: new ValueSet(),
});
const nothingStored: GraphReader = {
  triplesOfSubjects: async () => [],
  triplesWithObjects: async () => [],
};

describe('the focus nodes that a change can affect', () => {
  const nodes = Array.from({ length: NODES }, (_, index) => iri(`urn:example:s${index}`));

  it('are collected when the change itself gives more than a call takes arguments', async () => {
    const inserted = nodes.map((node, index) => triple(index, node, P, iri('urn:example:o')));
    await expect(
      affectedFocusNodes(model([]), { deleted: [], inserted }, nothingStored, UNBOUNDED),
    ).resolves.toEqual(nodes);
  });

  it('are collected when a step over the stored data gives more than a call takes arguments', async () => {
    const changed = iri('urn:example:changed');
    const stored = nodes.map((node, index) => triple(index + 1, node, Q, changed));
    const reader: GraphReader = { ...nothingStored, triplesWithObjects: async () => stored };
    await expect(
      affectedFocusNodes(
        model([{ predicate: Q, inverse: false }]),
        { deleted: [], inserted: [triple(0, changed, P, iri('urn:example:o'))] },
        reader,
        UNBOUNDED,
      ),
    ).resolves.toEqual(nodes);
  });
});
