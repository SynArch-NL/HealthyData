# ADR 0006: HD refuses where the engine's verdict on SHACL Core is wrong or costly, and lists the other deviations

- Status: accepted (2026-11-25; amended the same day for nested property paths, on 2026-12-17 for `sh:pattern` on a blank node, for HD's own checks of `sh:in` and `sh:languageIn`, and for the text by which the engine tells validations apart, on 2026-12-20 for HD's own evaluation of the repetition paths, on 2026-12-21 for a bound on the edges that the paths of one validation follow, and the same day for HD's own validation of a shape that a run reaches again, which supersedes ADR 0004)
- Date: 2026-11-25
- Related: [#142](https://github.com/SynArch-NL/HealthyData/issues/142), [#116](https://github.com/SynArch-NL/HealthyData/issues/116), [#194](https://github.com/SynArch-NL/HealthyData/issues/194), [#281](https://github.com/SynArch-NL/HealthyData/issues/281), [ADR 0004](adr-0004-refuse-disjoint-qualified-value-shapes.md) (superseded), [#102](https://github.com/SynArch-NL/HealthyData/issues/102), [#76](https://github.com/SynArch-NL/HealthyData/issues/76), `src/validation/shacl/worker/shapes.ts` (`checkShapes`), `docs/commits/2026-11-25-shacl-core-deviations.md`

## Context

`GET /validation/capabilities` reports the profile "SHACL Core 1.0", and HD validates every write with shacl-engine. In several places the engine does not do what SHACL Core specifies:

- **Flags.** It accepts every flag of a JavaScript regular expression in `sh:flags` and compiles a pattern once per shape. With the stateful flags `g` and `y` the verdict depends on the order of the values.
- **Patterns.** It runs `sh:pattern` as a JavaScript regular expression, which backtracks. A pattern in which a repeated part holds a varying quantifier (`^(a+)+$`, `^(a?){25}a{25}$`) takes exponential time on some values. A client that may write data can then hold the validation lock for the whole mutation timeout per request.
- **Closed shapes.** A closed shape allows the first predicate of every property shape's path, where SHACL Core allows only the paths that are IRIs: an inverse, sequence or repeated path of `ex:p` allows a forward `ex:p`, and an alternative path its first member. It does not allow the path of a deactivated property shape, which SHACL Core does.
- **Implicit class targets.** Every `sh:NodeShape` is an implicit class target, also when it is not an `rdfs:Class`; a `sh:PropertyShape` that is an `rdfs:Class` is none.
- **`sh:languageIn`.** It matches a prefix without the hyphen boundary of `langMatches` (`("en")` accepts `@eng`), compares case-sensitively (`("NL")` refuses `@nl`), and matches the wildcard `"*"` against no tag. HD stores language tags in lower case.

## Decision

HD refuses the constructs whose verdict would otherwise be wrong or costly. The SHACL worker answers `InvalidShapesGraph` (400) for:

- `sh:flags` with a flag other than `i`, `m` and `s`, the flags that SHACL defines and JavaScript shares;
- a `sh:pattern` that a static check finds able to backtrack exponentially:
  - a quantifier with a maximum above one around a part that holds a quantifier whose count varies;
  - more than 25 varying quantifiers;
  - syntax that the parser cannot read, such as lookbehind, which the XPath patterns of SHACL do not have either.

  An optional part (`?`) and a fixed count (`{2}`) are fine. The check runs on the parse tree of ret, the parser that safe-regex2 uses.
- a member of `sh:languageIn` with an upper-case letter, or the wildcard `"*"`, which could never match a stored tag;
- a property path that the engine does not evaluate (amended 2026-11-25, #116). The engine (its `parsePath`) evaluates one step, or a sequence of two or more steps, where a step is a predicate, one operator around a predicate (`sh:inversePath`, `sh:zeroOrOnePath`, `sh:zeroOrMorePath`, `sh:oneOrMorePath`), or `sh:alternativePath` of predicates. It reads any other operand as a predicate and finds no or too few values, so a constraint on such a path would silently not be checked. Refused are an operator around another operator or around a sequence, an alternative with a member that is not a predicate, a sequence inside a sequence, which made the engine fail with a 503 as soon as the shape had a focus node, and `rdf:nil` as the whole path, which the engine reads as an empty sequence whose value is the focus node. Repetition paths stay accepted, and HD evaluates them itself (below). A draft upstream report is on #116.

`/validation/capabilities` lists these refusals under `unsupported`.

HD replaces the engine's check of `sh:pattern` with its own (amended 2026-12-17, [#221](https://github.com/SynArch-NL/HealthyData/issues/221)). The engine tests the value of every term. For a blank node, which only a node of the shapes' lists and paths is ([ADR 0005](adr-0005-blank-nodes-of-the-shapes-only.md)), that value is the label HD gave it, where in SHACL Core a blank node violates every pattern. The worker passes its check through the engine's `validations` option; the patterns, their dialect and the message stay the same. A test runs the engine's own check on a blank node, so an update that changes it shows.

HD also replaces the engine's checks of `sh:in` and `sh:languageIn` (amended 2026-12-17, [#220](https://github.com/SynArch-NL/HealthyData/issues/220)), with the same verdicts and messages, so this is no deviation. The engine joins the members of the list into one text for each result, also when no message shows it. With a list of long members that ended the whole process. In HD's checks the results refer to one list, and the text is made only for a message that fits in the report.

HD also gives the engine its own way to tell validations apart (amended 2026-12-17, [#222](https://github.com/SynArch-NL/HealthyData/issues/222)). This too changes no verdict. The engine remembers which pairs of a shape and a focus node it has validated, and the results of each, by a text with the whole terms and the quads of the value's paths. With a shape whose IRI has a million characters, the texts for a thousand focus nodes took more memory than the worker has. The worker replaces the method that makes that text, `Context.prototype.id`, with one that has a long term by its start and a hash. The engine has no option for this, so the worker reaches into its file `lib/Context.js`. HD pins the version of the engine, and a test fails when an update moves or changes that method or the text it makes of the paths.

HD evaluates the repetition paths, `sh:zeroOrMorePath` and `sh:oneOrMorePath`, itself (amended 2026-12-20, [#194](https://github.com/SynArch-NL/HealthyData/issues/194)). The engine follows a path through grapoi, which kept a node once for each route that reached it on a level, so that the routes doubled with each diamond of the data, and copied all it had found on each level, which made a chain quadratic. Fourteen diamonds took 75 seconds, so a client that may write the path's predicate could make every later write hold the validation lock up to the mutation timeout. The worker replaces grapoi's step of a pointer (`PathList.prototype.execute`) for the two repetition steps (`src/validation/shacl/worker/paths.ts`):

- it walks the nodes level by level, with one set of the nodes it has reached for all paths of the pointer, so that each node is reached once and followed once, also where the step is part of a sequence;
- the values are those of grapoi: for `sh:zeroOrMorePath` the nodes where the step starts and every node that one or more edges lead to from them, for `sh:oneOrMorePath` only the latter, so a start node only when a cycle leads back to it;
- it gives each value it reaches one path, marked so that two validations share one only where grapoi's paths let them (with zero or more, each path of the pointer is a value too), where grapoi gave one for each route. The path is the path it starts from, an edge of a mark of the step and of every path it starts from, and the edge that reached the value; the engine tells validations apart by these paths;
- the engine resolves the subclasses of `sh:class` and of class targets with the same step, which HD takes too.

HD evaluates a repetition path from a focus node in time linear in the nodes and edges it reaches from there, and evaluates it again for each focus node of the shape. The engine has no option for this either, so the worker reaches into grapoi's `PathList`. HD pins grapoi; the worker fails at load when the method is gone, and a test fails when an update changes a file of grapoi or of the engine that the replacement relies on.

The sum over the focus nodes can still grow with the square of the data, as for focus nodes on one chain that their path follows. So a validation is bounded in its work (amended 2026-12-21, [#281](https://github.com/SynArch-NL/HealthyData/issues/281)): every step counts the edges it follows, and a validation whose paths and targets follow more than `SHACL_MAX_PATH_EDGES` edges (default 2,000,000) ends with `503` `ValidationWorkLimit` (API layer, "Limits of a validation"). The worker also replaces grapoi's getter of a pointer's dataset (`PathList.prototype.dataset`) with one that works it out once for each pointer: grapoi worked it out from all the paths of the pointer each time, and the engine asks once for each value, so many values of one focus node took time that grew with their square.

The engine keeps the validation of a shape at a focus node, with the paths of the value, for the rest of a run of the validator, and when the run reaches it again it replays only the results of the shape's own constraints (amended 2026-12-21, [#102](https://github.com/SynArch-NL/HealthyData/issues/102)). It stores the results of a nested property shape under that property shape, so a shape that failed only through one conformed the second time it was reached. It also replays a validation that has not ended, with the results it has so far: it validates the shapes of `sh:and`, `sh:or`, `sh:xone` and the qualified value shapes side by side. So a violation could be missed, under `sh:node`, a qualified count and the count of a disjoint qualified value shape, or made, under `sh:not`. A full validation validates all shapes in one run and an incremental one each shape in a run of its own, so the two could disagree ([#76](https://github.com/SynArch-NL/HealthyData/issues/76)). The worker replaces the engine's validation of a shape (`Shape.prototype.validate`):
- it validates a shape once in a run at a focus node with the paths of the value, into a report of its own;
- every validation that reaches it in that run, also while it runs, gets all of its results;
- it hands each distinct result on once. The nested property shapes of a shape add their results to its report, and where two of them reach one shape, they add the same results: without this, the results that a shape hands on would double with each level of such nesting. SHACL Core, which validates the shape again on each route, has a copy of each result for each route.

So a shape that the shapes reach along many routes is still validated once at a focus node in a run, and each further route costs a copy of its distinct results, where the engine copied only the results of the shape's own constraints.

The worker also has its own `sh:qualifiedValueShape` (amended 2026-12-21). The engine's works out the sibling shapes of a disjoint qualified value shape again at each focus node, a walk over the property shapes of its parents, so its time grew with the number of siblings times the focus nodes: 20 disjoint siblings over 10,000 focus nodes took 48 to 49 seconds, against 6.0 to 6.4 seconds without disjointness. The worker's finds the qualified value shapes of each parent once, and validates a value once in a run against each of them: a value conforms to a sibling when it conforms to more of them than its own value shape. Its work so grows linearly with the siblings: 20 disjoint siblings over 10,000 focus nodes took 6.4 to 6.5 seconds there, against 6.1 seconds without disjointness, and 2,000 disjoint siblings over 10 focus nodes took 1.2 to 1.4 seconds, as without disjointness. Its results are the engine's, details included, and a test compares them; the details of a count that fails are made when they are read, and the report reads those of the results it holds.

The engine's cache also ended the validation of a recursive shape. HD refuses recursive shapes, and with this amendment also a recursion through the siblings of a disjoint qualified value shape, so a validation never waits for itself. The check of the shapes visits the siblings once for each parent. The engine has no option for this either; the worker fails at load when the method is gone, and a test fails when an update changes a file of the engine that the replacement relies on.

The other deviations stay as the engine has them. The API layer lists them under "Storing shapes", and #142 holds a draft upstream report for each:
- the allowed properties of a closed shape;
- the implicit class targets of node and property shapes;
- the prefix match of `sh:languageIn`;
- the JavaScript dialect of `sh:pattern`.

The refusals, the check of `sh:pattern` and the list end when shacl-engine follows SHACL Core there, the checks of `sh:in` and `sh:languageIn` when it no longer makes that text for each result, the replaced method when it no longer keeps whole terms, the replaced step when grapoi takes linear time for repetition paths, the replaced validation of a shape when the engine replays all of its results, and the own `sh:qualifiedValueShape` when the engine works out the siblings once and validates a value once against each; a new decision then supersedes this one.

`sh:qualifiedValueShapesDisjoint false` counts every qualified value, as without the parameter, so it no longer switches incremental validation off. `true` is accepted again since 2026-12-21, which supersedes [ADR 0004](adr-0004-refuse-disjoint-qualified-value-shapes.md): it applies the qualified value shapes of the siblings to the values as well. The read analysis of incremental validation does not model the siblings, so shapes with it beside `sh:qualifiedValueShape` validate in full. The analysis fell back for it before as well, when the worker refused such shapes.

## Consequences

- **Refused at the shape write.** A shape with such a construct is refused when it is written, before it can judge data.
- **A dataset that already holds such a shape is blocked.** Every validated write, dry run and validation of the stored dataset answers 400 until a write with `shapes:write` changes the shape. The known consumers' shapes use none of the refused constructs: their patterns have a single level of repetition.
- **A dataset with `sh:pattern` on a node of the shapes' lists and paths can have a new violation** (amended 2026-12-17), when the pattern matched the label of that node. With full validation every later write then answers 400 until the shape or the data is changed; with incremental validation a write does once it touches that node. `POST /validation/dataset` finds it. Under `sh:not` a violation can disappear. No such shape is known.
- **The pattern check is a heuristic.**
  - It accepts the common patterns with optional parts and fixed counts, such as a date with an optional time (`^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$`) or a postcode (`^[1-9][0-9]{3}( ?[A-Z]{2})?$`).
  - It refuses some patterns that run in linear time, such as `^[a-z]+(-[a-z]+)*$`; `^[a-z](-[a-z]|[a-z])*$` matches the same values and passes.
  - It does not refuse every slow pattern: alternatives that overlap (`^(a|a)*$`, `^(a|){25}a{25}$`) and polynomial patterns (`.*.*=.*`) pass. For those the mutation timeout remains the bound.
- **A report is at least as close to SHACL Core as with grapoi's evaluation** (amended 2026-12-20). Where grapoi's routes of two steps to a value happened to be the same, the engine validated a nested shape there once and replayed it for the other step without the results of its nested property shapes (#102). HD's paths of two such steps differ, so it validates the nested shape again, with the outcome SHACL Core has: a report can have a result more, as under `sh:node`, and under `sh:not` and `sh:xone` a result can also disappear, one that the replay made. A dataset can so become invalid, or valid. Two validations from the same step from the same paths still share one; since 2026-12-21 the shared one gives all of its results (#102). The cases need a repetition path and another path from one focus node that reach a value by the same routes, each with the same nested shape, which fails there only through a nested property shape.
- **A dataset can become invalid, or valid** (amended 2026-12-21, #102, #76). Where a run reached a shape again that failed only through a nested property shape, a full validation now gives the violation that SHACL Core gives: a dataset that conformed can be refused, and every later write answers 400 until the shape or the data is changed. Under `sh:not` a violation can disappear. An incremental validation, which validated each shape in a run of its own, now agrees with the full one. A shape with `sh:qualifiedValueShapesDisjoint true` is accepted, and one with a disjoint qualified value shape whose siblings lead back to it is refused as recursive; no stored shapes become refused, as such a recursion needs the construct that was refused until now. The `details` of a result hold the results of a nested shape on every route by which the shapes reach it, so a report of shapes that reach one shape along many routes reaches its limit sooner and is cut (`truncated`). Where nested property shapes reach one shape along several routes with the same focus node and the same paths of the value, as two property shapes on one path that nest it do, a report has each distinct result of that shape once, where SHACL Core has a copy for each route; the verdict is the same. Routes with other paths of the value, such as two property shapes on different paths that nest one shape, or a property shape that is a root shape as well as a nested one, each give a copy, as in SHACL Core.
- **Some verdicts differ from SHACL Core,** where the deviations are documented, not refused. Tests pin each of them, so an update of the engine that changes one shows.
- **ret becomes a direct dependency.** It was already installed, through Fastify's router and safe-regex2.

## Options considered

- **Document the pattern dialect and keep the mutation timeout as the only bound.** No change of contract, and every write can be held for the full timeout. Not chosen.
- **Run patterns through a linear-time engine (RE2).** Exact, but it needs a patch or fork of shacl-engine and a native or WebAssembly dependency. Not chosen.
- **The static check of safe-regex2 as it is.** It counts every quantifier, `?` and `{n}` included, toward the nesting and the limit. It therefore refuses common linear patterns, such as the date with an optional time and the postcode above, and a pattern with more than 25 fixed counts. First chosen, then replaced by the check above, which refuses the same exponential forms.
- **Refuse closed shapes with a path other than a single IRI, and node shapes that are used as classes without `rdfs:Class`.** That refuses valid SHACL to avoid a deviation that affects few shapes. Not chosen.
- **Fix the repetition step upstream in grapoi** (amended 2026-12-20). HD would replace nothing inside the engine's packages, but the cost would stay until grapoi releases the fix. Not chosen by the owner on [#194](https://github.com/SynArch-NL/HealthyData/issues/194), so as not to wait for it; HD's step ends once grapoi takes linear time (above).
- **Validate a shape again each time a run reaches it** (amended 2026-12-21). The simplest replacement of the cache, with the reports of SHACL Core, but its time grows with the number of routes by which the shapes reach a shape: shapes that reach one shape along 4,096 routes at each of 100 focus nodes took 8.8 to 10.3 seconds and up to 1.9 GB of heap, against 0.08 seconds with HD's validation. Not chosen.
- **Patch or fork shacl-engine for the replays** (amended 2026-12-21). Not chosen by the owner on [#102](https://github.com/SynArch-NL/HealthyData/issues/102): the fix is in HD's worker, and the defect is reported upstream.
- **Refuse repetition paths** (amended 2026-12-20). HD would replace nothing inside the engine's packages either, but it would refuse valid SHACL Core, and the engine would still take grapoi's step to resolve subclasses. Not chosen by the owner on [#194](https://github.com/SynArch-NL/HealthyData/issues/194).

## Conformance run

The W3C SHACL Core test suite (`w3c/data-shapes`, `data-shapes-test-suite/tests/core`, at commit `e79670a`) was run against the worker:
- The data and shapes graph of each test were joined into one graph, as HD stores them, with blank nodes turned into IRIs.
- Each result was compared on `sh:conforms` and on the set of focus node, constraint component and severity.
- The path, value and source shape of the results were not compared.

92 of the 98 tests pass. The six others are known:

| Tests | Why |
| --- | --- |
| `node/qualified-001`, `property/qualifiedMinCountDisjoint-001`, `property/qualifiedValueShapesDisjoint-001` | refused: `sh:qualifiedValueShapesDisjoint true` (ADR 0004) |
| `path/path-strange-001`, `path/path-strange-002` | refused: the path node is both a sequence and an inverse path, which SHACL 2.3.1 calls ill-formed; HD refuses an ill-formed shapes graph rather than choose one reading |
| `node/minLength-001` | a blank node as focus node: OneDB stores no blank nodes, and an IRI in its place has a length |

*Amended 2026-12-21* (#102): of the tests in the table, `property/qualifiedMinCountDisjoint-001` and `property/qualifiedValueShapesDisjoint-001` pass now. `node/qualified-001` is refused for another reason: its node shape has `sh:qualifiedMinCount` and `sh:qualifiedMaxCount`, which HD accepts only on a property shape and SHACL Core ignores on a node shape. The other three stay as the table has them. With the copy of the core tests in the package of shacl-engine 1.1.3, `complex/shacl-shacl` is refused as well, before and after this change, for a path that nests path operators (#116).

The suite has no test for the deviations listed above; the tests in `tests/validation/shacl-core-deviations.spec.ts` pin them.
