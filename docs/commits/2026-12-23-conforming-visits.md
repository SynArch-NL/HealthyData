# Leave out a visit of a shape where it is known to conform

## Summary

Issue [#312](https://github.com/SynArch-NL/HealthyData/issues/312), in the form the owner chose on 2026-12-23. Since #102 the validation worker validates a shape wherever a validation reaches it. The nested shapes of a node that many focus nodes share were therefore validated once for each of those focus nodes, and 2,000 persons who share an employer with 250 departments, 4,511 triples, ended at the default `SHACL_MAX_SHAPE_VISITS` with `503` `ValidationWorkLimit`.

Within one validation the worker now remembers at which nodes a shape conforms, and does not validate it there again. It keeps no results: a shape that fails or warns at a node is validated there each time. The reports are exactly those of a validation of every visit, a visit that is left out does not count for the bound, and no setting or default changes. [ADR 0013](../architecture/adr-0013-validate-each-visit-of-a-shape.md) is amended (decision 6).

## Changes included

- `src/validation/shacl/worker/engine.ts`: `validateEachVisit` gets a memory of the shapes that conform at a node (`ConformingShapes`). It leaves out a visit that the memory knows, and adds the shape and the node after a visit that added no result to its report. `VisitContext` types the focus node and the report that it reads.
- `src/validation/shacl/worker/validate.ts`: the memory, `conforming`: for each shape the IRIs of the nodes. It starts empty for every validation, because the compiled shapes live on in the worker, and is emptied when the validation ends.
- `src/config/env.schema.ts`: the comment of `SHACL_MAX_SHAPE_VISITS`.
- `tests/validation/conforming-shapes.spec.ts` (new): the worker's report with the memory equals, as a whole, the one without it, for 1,500 random sets of shapes over two datasets each, in full validations, for focus nodes and for one subject. The shapes nest each other through `sh:node`, `sh:property`, `sh:and`, `sh:or`, `sh:xone`, `sh:not` and qualified shapes, with severities, `sh:deactivated` and shapes that are both a root and nested. The test runs the worker's program in its own process and hands `validateEachVisit` a memory that knows nothing for the reference. It asserts that most cases leave visits out.
- `tests/validation/shape-visit-limit.spec.ts`:
  - the counts over root shapes and in incremental validation, for a shared shape that fails and for one that conforms;
  - the exact visits of the departments: 36 when none of seven fails, 72 when one does and 180 when all do, for ten persons;
  - the shapes whose visits double now fail at every level, under `sh:not`; the same pairs that conform take one visit for each shape;
  - both visits of a shape that is twice in one `sh:and` count, as they start before either has ended;
  - the example of the issue at the default settings, where it conforms, and where one department fails and each person gets the results down to that department.
- `tests/validation/engine-fields.spec.ts`: the two fields of the context.
- `docs/architecture/adr-0013-validate-each-visit-of-a-shape.md`, its row in `docs/architecture/README.md`, `docs/api/api-layer.md` ("Limits of a validation"), ADR 0006, `docs/architecture/incremental-validation.md` and AGENTS.md.

## Verification

- **The reasoning, checked in the files of shacl-engine 1.1.3** that `shape-visit-limit.spec.ts` and `report-contract.spec.ts` pin:
  - Results only go into a report in `Context.prototype.result`, and nothing takes them out, so a report whose length did not change got none.
  - A nested shape is entered from `sh:property`, `sh:node`, `sh:not` and the lists with the value node as focus node, and with a context whose value is unset or that node; a qualified shape sets both to the value. A target is entered without a value. So what a shape gives depends on the shape and the node.
  - The engine awaits the constraints of a shape, its property shapes and its targets one after the other. What it runs side by side, the members of the lists and the values of a qualified shape, gets a report for each.
  - Leaving visits out changes when the values of a qualified shape end, and so the order in which the engine collects their results. The report sorts them. Results that the sort does not tell apart, such as those of two values of `sh:hasValue` on one shape, come from the same visit, which gives them in a fixed sequence.
- **The differential test** passes, and passed once over 77,000 more cases than it runs. Two thirds of its cases leave visits out.
- **What a client sees**, through `CoreValidationService` at the default bounds, with the time and the worker's peak RSS:

  | persons, departments | departments that fail | before | after |
  | --- | ---: | --- | --- |
  | 2,000, 250 (4,511 triples) | 0 | `ValidationWorkLimit` (visits) after 8.6 s, 210 MiB | conforms in 0.6 s, 166 MiB |
  | 2,000, 250 | 1 | `ValidationWorkLimit` (visits) after 9.0 s, 206 MiB | its report in 2.7 s, 194 MiB |
  | 2,000, 250 | 10 | `ValidationWorkLimit` (visits) after 9.0 s, 256 MiB | its report in 3.2 s, 241 MiB |
  | 2,000, 250 | 250 | `ValidationWorkLimit` (results) after 5.4 s, 800 MiB | the same after 6.0 s, 808 MiB |
  | 10,000, 2,000 (24,011 triples) | 0 | `ValidationWorkLimit` (visits) after 9.1 s, 259 MiB | conforms in 0.8 s, 227 MiB |

- **Where the memory only costs**: stores of 250,000 triples in which nearly every shape is met at a node of its own, the mean of three runs each:

  | store | before | after |
  | --- | --- | --- |
  | every resource violates five constraints (`result-limit.spec.ts`) | 7.9 s, 920 MiB | 7.8 s, 898 MiB |
  | every resource conforms (`shape-visit-limit.spec.ts`) | 6.9 s, 661 MiB | 7.0 s, 685 MiB |
  | 125,000 resources that conform to a shape with seven property shapes, about 1,000,000 visits, all remembered | 7.8 s, 910 MiB | 8.2 s, 926 MiB |

- **The tests fail without their change:**
  - with a worker that remembers nothing, the four tests of `shape-visit-limit.spec.ts` that count visits or run the example fail;
  - when it remembers a shape that failed, or one whose visit has not ended, the differential test and the counts fail;
  - when it remembers a shape that only warned, when it knows a literal by the IRI that it spells, when it forgets which shape conformed, or when it keeps its memory for the next validation, the differential test fails;
  - when a visit that is left out counts, the counts fail.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents` and `npm test` (132 files, 2,428 tests, `tests/validation/incremental-equivalence.spec.ts` with the reproductions of #102 and #76 among them) pass.
- **The independent review:** three reviewers (correctness and edge cases; tests and documentation; security), and a fourth who tried to refute each finding.
  - **No verdict or report differs** from those of `main`, in 433,800 more random cases with explicit shapes, literals and list nodes as focus nodes, messages, subclasses and small bounds. Where the two differ, `main` ended at a bound and this answers, with the one exception below.
  - **Nine P3s stood, in whole or in part.** Fixed: the documents named two of the three cases in which visits still grow (not that of a literal); they gave different times for shapes whose visits double; a count of visits, a comment and two sentences here were not exact; and no test had a shape that is remembered after its report has results.
  - **Two stay:**
    - Visits that are left out can make the branches of a qualified shape run in step, so that they hold their dropped results at the same moment. Uneven data spread these on `main`. A validation can then end at `SHACL_MAX_HELD_RESULTS` that did not before, but at the default that needs 400,000 such results at one focus node.
    - Visits that are left out count to no limit, as the owner chose. 1,300 persons and 100 departments that fail, under 400 property shapes, give their report after 17 seconds, where `main` ended at the bound after 4. The time limit still holds.

## Remarks

- **What stays.** A shape that fails at a shared node is validated again for each focus node that reaches it, so a store in which nearly everything below a shared node fails still ends at a bound.
- **Visits side by side know of each other only what has ended.** The engine validates the members of `sh:and`, `sh:or` and `sh:xone`, and the values of a qualified shape at one focus node, at the same time. A company whose qualified shape reaches 100 employees who share an employer with 20 departments takes 4,402 visits with and without the memory, where the same shape under `sh:node` now takes 244. Sharing them would need the later visits to wait for the first, which the owner's choice leaves out.
- **Literals are not remembered.** Few triples lead on from a literal, so the data does not multiply visits below one, and a store has many. A shape is validated at a shared literal each time, and shapes that reach each other twice at every level at one literal double their visits, also when they conform: twenty levels end at the bound.
