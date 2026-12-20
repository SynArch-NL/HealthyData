# The mark of a repetition step hashes each term once

## Summary

Issue [#282](https://github.com/SynArch-NL/HealthyData/issues/282). Since #279 (#194), HD evaluates repetition paths in the validation worker and marks the paths it gives with a hash of the step and of every path of the pointer. That hash was taken over one text holding the full text of every term on every path. When many paths share an edge with a long term, the term repeated in that text once per path. A sequence with 3,000 branches behind a predicate of 200,000 characters made a text of about 600 million characters, and the validation failed. The external review of #279 found this after it had merged.

The mark now hashes each term once and combines the digests. Equal steps from equal paths still have one mark.

## Changes included

- `src/validation/shacl/worker/paths.ts`: `digestOf` hashes the identity of a term once, cached per term object in a `WeakMap`, and `markOf` combines the digests of the step's predicates, of each path's term and of the terms of each edge.
- `tests/validation/repetition-paths.spec.ts`: a time case, a sequence `(q r p*)` whose 3,000 `r` branches share the edge of a predicate `q` of 200,000 characters.

## Verification

- The new case validates in about 0.4 s. With the mark of #279 it fails, with `ValidationEngineFailure` after 3.5 s.
- The comparisons of `tests/validation/repetition-paths.spec.ts` with grapoi's step and with SHACL Core pass unchanged.
- Full check: see the pull request.

## Remarks

- The text of the mark still grows with the number of edges on the paths of the pointer, as the paths themselves do.
- The bounds on the work of a whole validation are #281.
