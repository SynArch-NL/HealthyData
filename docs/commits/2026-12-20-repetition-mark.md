# The mark of a repetition step hashes each term once

## Summary

Issue [#282](https://github.com/SynArch-NL/HealthyData/issues/282). Since #279 (#194), HD evaluates repetition paths in the validation worker and marks the paths it gives with a hash of the step and of every path of the pointer. That hash was taken over one text holding the full text of every term on every path. When many paths share an edge with a long term, the term repeated in that text once per path. A sequence with 3,000 branches behind a predicate of 200,000 characters made a text of about 600 million characters, and the validation failed. The external review of #279 found this after it had merged.

The mark now hashes each term once and combines the digests. Equal steps from equal paths still have one mark. The step's sets of the nodes it has reached and followed key on the same digests, so a long node at which many paths of the pointer end is read once too.

## Changes included

- `src/validation/shacl/worker/paths.ts`:
  - `digestOf` hashes the identity of a term once, cached per term object in a `WeakMap`.
  - `markOf` combines the digests of the step's predicates, of each path's term and of the terms of each edge.
  - `takeStep` keys its sets of reached and followed nodes on the digests.
- `tests/validation/repetition-paths.spec.ts`: a time case, a sequence `(q r p*)` whose 3,000 `r` branches share the edge of a predicate `q` of 1,000,000 characters.

## Verification

- **The new case** validates in about 0.1 s within the bound of 3 s of the other time cases. It fails:
  - with the mark of #279 (`ValidationResourceLimit`);
  - with a `digestOf` without its cache, which takes 9 s.
- **A sequence `(a b c p*)`** whose 3,000 paths end at one node of 200,000 characters validates in 1.0 s instead of 2.6 s. The rest of its time is spent in the engine's own sets of terms, which the bounds of #281 cover.
- **The comparisons** of `tests/validation/repetition-paths.spec.ts` with grapoi's step and with SHACL Core pass unchanged.
- **Own review:** one reviewer for correctness, security, and tests and documents, who also tried to refute each finding. Three P3s, all fixed:
  - the step's sets keyed on the full text of a term;
  - the time case did not fail without the cache;
  - the note gave a time of 0.4 s.
- **Full check:** format, typecheck, build, check:build, check:documents, `npm test` and check:mutations.

## Remarks

- The text of the mark still grows with the number of edges on the paths of the pointer, as the paths themselves do.
- The bounds on the work of a whole validation are #281.
