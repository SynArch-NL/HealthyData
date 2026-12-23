# ADR 0006: HD refuses where the engine's verdict on SHACL Core is wrong or costly, and lists the other deviations

- Status: accepted (2026-11-25; amended the same day for nested property paths, on 2026-12-17 for `sh:pattern` on a blank node, for HD's own checks of `sh:in` and `sh:languageIn`, and for the text by which the engine tells validations apart, on 2026-12-20 for HD's own evaluation of the repetition paths, on 2026-12-21 for a bound on the edges that the paths of one validation follow, and on 2026-12-23 for HD's own evaluation of each value of `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals`, for the validation of a shape at each visit, and for HD's own validation of each list of `sh:and`, `sh:or` and `sh:xone`)
- Date: 2026-11-25
- Related: [#142](https://github.com/SynArch-NL/HealthyData/issues/142), [#116](https://github.com/SynArch-NL/HealthyData/issues/116), [#194](https://github.com/SynArch-NL/HealthyData/issues/194), [#281](https://github.com/SynArch-NL/HealthyData/issues/281), [ADR 0004](adr-0004-refuse-disjoint-qualified-value-shapes.md), [#102](https://github.com/SynArch-NL/HealthyData/issues/102), [ADR 0013](adr-0013-validate-each-visit-of-a-shape.md), `src/validation/shacl/worker/shapes.ts` (`checkShapes`), `docs/commits/2026-11-25-shacl-core-deviations.md`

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

HD also evaluates each value of `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` itself (amended 2026-12-23, [#78](https://github.com/SynArch-NL/HealthyData/issues/78)). SHACL Core allows several values of each in a shape, each a constraint of its own (§2.1.1). The engine reads one value: with two, it failed on `sh:hasValue` with a 503, and compared the others with the values of every predicate of the focus node, which both made and missed violations. The worker passes its checks through the engine's `validations` option. They are the engine's checks of one value, run once for each value with that value in the results: a shape with one value gets the engine's report, and a shape with several the report of one shape for each value, but for the source shape. This is no deviation. The checks end when the engine evaluates each value itself; a test fails when it does. A second value of `sh:in` or `sh:languageIn`, which SHACL Core allows once, makes the shapes graph ill-formed and is refused, as a second value of the other parameters that take one value is.

HD also validates each list of `sh:and`, `sh:or` and `sh:xone` itself (amended 2026-12-23, [#301](https://github.com/SynArch-NL/HealthyData/issues/301)). SHACL Core allows several values of each in a shape, each a constraint of its own (§2.1.1). The engine joins the members of all lists of one parameter into one list: a shape with two lists of `sh:or` accepted a node that conforms to a member of either list, one with two lists of `sh:xone` refused a node that conforms to exactly one member of each, and two lists of `sh:and` gave one result where SHACL Core gives one for each list. The worker passes its checks through the engine's `validations` option. They are the engine's checks of one list, run once for each list, in the order of the values: a shape with one list gets the engine's report, and a shape with several the report of one shape for each list, but for the source shape. Of `sh:or` they take the engine's evaluation with details, which the worker always asks for. This is no deviation. The checks end when the engine validates each list itself; a test fails when it does.

HD also gives the engine its own way to tell validations apart (amended 2026-12-17, [#222](https://github.com/SynArch-NL/HealthyData/issues/222)). This too changes no verdict. The engine remembers which pairs of a shape and a focus node it has validated, and the results of each, by a text with the whole terms and the quads of the value's paths. With a shape whose IRI has a million characters, the texts for a thousand focus nodes took more memory than the worker has. The worker replaces the method that makes that text, `Context.prototype.id`, with one that has a long term by its start and a hash. The engine has no option for this, so the worker reaches into its file `lib/Context.js`. HD pins the version of the engine, and a test fails when an update moves or changes that method or the text it makes of the paths. Since the worker validates a shape at each visit (amended 2026-12-23, [ADR 0013](adr-0013-validate-each-visit-of-a-shape.md)), nothing reads the text, but the engine still makes it for each result, so the replacement stays.

HD evaluates the repetition paths, `sh:zeroOrMorePath` and `sh:oneOrMorePath`, itself (amended 2026-12-20, [#194](https://github.com/SynArch-NL/HealthyData/issues/194)). The engine follows a path through grapoi, which kept a node once for each route that reached it on a level, so that the routes doubled with each diamond of the data, and copied all it had found on each level, which made a chain quadratic. Fourteen diamonds took 75 seconds, so a client that may write the path's predicate could make every later write hold the validation lock up to the mutation timeout. The worker replaces grapoi's step of a pointer (`PathList.prototype.execute`) for the two repetition steps (`src/validation/shacl/worker/paths.ts`):

- it walks the nodes level by level, with one set of the nodes it has reached for all paths of the pointer, so that each node is reached once and followed once, also where the step is part of a sequence;
- the values are those of grapoi: for `sh:zeroOrMorePath` the nodes where the step starts and every node that one or more edges lead to from them, for `sh:oneOrMorePath` only the latter, so a start node only when a cycle leads back to it;
- it gives each value it reaches one path, marked so that two validations share one only where grapoi's paths let them (with zero or more, each path of the pointer is a value too), where grapoi gave one for each route. The path is the path it starts from, an edge of a mark of the step and of every path it starts from, and the edge that reached the value; the engine told validations apart by these paths until the worker validated a shape at each visit (ADR 0013);
- the engine resolves the subclasses of `sh:class` and of class targets with the same step, which HD takes too.

HD evaluates a repetition path from a focus node in time linear in the nodes and edges it reaches from there, and evaluates it again for each focus node of the shape. The engine has no option for this either, so the worker reaches into grapoi's `PathList`. HD pins grapoi; the worker fails at load when the method is gone, and a test fails when an update changes a file of grapoi or of the engine that the replacement relies on.

HD also validates a shape wherever a validation reaches it (amended 2026-12-23, [#102](https://github.com/SynArch-NL/HealthyData/issues/102), [ADR 0013](adr-0013-validate-each-visit-of-a-shape.md)). The engine validated a shape once for each focus node and value paths and replayed its results where it reached the shape there again, without the results of its nested property shapes, which made and missed violations. The worker replaces `Shape.prototype.validate` (`validateEachVisit` in `src/validation/shacl/worker/engine.ts`), and bounds the visits of a validation by `SHACL_MAX_SHAPE_VISITS`. It leaves out a visit at a node where the same validation has found that the shape conforms ([#312](https://github.com/SynArch-NL/HealthyData/issues/312)), which would add nothing to the report. It also counts the results that the engine makes and keeps (`countEachResult`, around `Context.prototype.result` and `Context.prototype.test`), and bounds them by `SHACL_MAX_HELD_RESULTS` ([#302](https://github.com/SynArch-NL/HealthyData/issues/302)); that changes no verdict and no report. This is no deviation: it gives the outcome that SHACL Core defines. The engine has no option for this either, so the worker reaches into `lib/Shape.js`; it fails at load when the method is gone, and a test fails when an update changes a file of the engine that the replacement relies on.

The sum over the focus nodes can still grow with the square of the data, as for focus nodes on one chain that their path follows. So a validation is bounded in its work (amended 2026-12-21, [#281](https://github.com/SynArch-NL/HealthyData/issues/281)): every step counts the edges it follows, and a validation whose paths and targets follow more than `SHACL_MAX_PATH_EDGES` edges (default 2,000,000) ends with `503` `ValidationWorkLimit` (API layer, "Limits of a validation"). The worker also replaces grapoi's getter of a pointer's dataset (`PathList.prototype.dataset`) with one that works it out once for each pointer: grapoi worked it out from all the paths of the pointer each time, and the engine asks once for each value, so many values of one focus node took time that grew with their square.

The other deviations stay as the engine has them. The API layer lists them under "Storing shapes", and #142 holds a draft upstream report for each:
- the allowed properties of a closed shape;
- the implicit class targets of node and property shapes;
- the prefix match of `sh:languageIn`;
- the JavaScript dialect of `sh:pattern`.

The refusals, the check of `sh:pattern` and the list end when shacl-engine follows SHACL Core there, the checks of `sh:in` and `sh:languageIn` when it no longer makes that text for each result, the replaced method when it no longer keeps whole terms, the replaced step when grapoi takes linear time for repetition paths, the checks of `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` when it evaluates each value of them, the checks of `sh:and`, `sh:or` and `sh:xone` when it validates each list of them, and the replaced validation of a shape when it validates a shape at each visit or replays all the results of a validation that has ended (ADR 0013); a new decision then supersedes this one.

`sh:qualifiedValueShapesDisjoint false` counts every qualified value, as without the parameter, so it no longer switches incremental validation off; `true` stays refused ([ADR 0004](adr-0004-refuse-disjoint-qualified-value-shapes.md)).

## Consequences

- **Refused at the shape write.** A shape with such a construct is refused when it is written, before it can judge data.
- **A dataset that already holds such a shape is blocked,** as with ADR 0004. Every validated write, dry run and validation of the stored dataset answers 400 until a write with `shapes:write` changes the shape. The known consumers' shapes use none of the refused constructs: their patterns have a single level of repetition.
- **A dataset with `sh:pattern` on a node of the shapes' lists and paths can have a new violation** (amended 2026-12-17), when the pattern matched the label of that node. With full validation every later write then answers 400 until the shape or the data is changed; with incremental validation a write does once it touches that node. `POST /validation/dataset` finds it. Under `sh:not` a violation can disappear. No such shape is known.
- **A dataset with a shape with two values of `sh:equals`, `sh:disjoint`, `sh:lessThan` or `sh:lessThanOrEquals` is judged anew** (amended 2026-12-23). The engine's verdicts there were wrong both ways, so the next validated write can refuse a dataset that was accepted, or accept one that was refused; `POST /validation/dataset` shows it. One with two values of `sh:hasValue` answered 503 to every validated write and is now validated.
- **A dataset with a shape with several lists of `sh:and`, `sh:or` or `sh:xone` is judged anew** (amended 2026-12-23). The engine's verdicts there were wrong both ways, so the next validated write can refuse a dataset that was accepted, or accept one that was refused; `POST /validation/dataset` shows it.
- **The pattern check is a heuristic.**
  - It accepts the common patterns with optional parts and fixed counts, such as a date with an optional time (`^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$`) or a postcode (`^[1-9][0-9]{3}( ?[A-Z]{2})?$`).
  - It refuses some patterns that run in linear time, such as `^[a-z]+(-[a-z]+)*$`; `^[a-z](-[a-z]|[a-z])*$` matches the same values and passes.
  - It does not refuse every slow pattern: alternatives that overlap (`^(a|a)*$`, `^(a|){25}a{25}$`) and polynomial patterns (`.*.*=.*`) pass. For those the mutation timeout remains the bound.
- **A report is that of grapoi's evaluation** (amended 2026-12-20 and 2026-12-23). Until #102, where grapoi's routes of two steps to a value happened to be the same, the engine validated a nested shape there once and replayed it for the other step without the results of its nested property shapes. HD's paths of two such steps differed, so it validated the nested shape again, and its report could have a result more than grapoi's, or one fewer under `sh:not` and `sh:xone`. Since the worker validates a shape at each visit (ADR 0013), the paths decide no replay, and a report with HD's evaluation has the verdict and the results of grapoi's evaluation, which `tests/validation/repetition-paths.spec.ts` compares.
- **Some verdicts differ from SHACL Core,** where the deviations are documented, not refused. Tests pin each of them, so an update of the engine that changes one shows.
- **ret becomes a direct dependency.** It was already installed, through Fastify's router and safe-regex2.

## Options considered

- **Document the pattern dialect and keep the mutation timeout as the only bound.** No change of contract, and every write can be held for the full timeout. Not chosen.
- **Run patterns through a linear-time engine (RE2).** Exact, but it needs a patch or fork of shacl-engine and a native or WebAssembly dependency. Not chosen.
- **The static check of safe-regex2 as it is.** It counts every quantifier, `?` and `{n}` included, toward the nesting and the limit. It therefore refuses common linear patterns, such as the date with an optional time and the postcode above, and a pattern with more than 25 fixed counts. First chosen, then replaced by the check above, which refuses the same exponential forms.
- **Refuse closed shapes with a path other than a single IRI, and node shapes that are used as classes without `rdfs:Class`.** That refuses valid SHACL to avoid a deviation that affects few shapes. Not chosen.
- **Fix the repetition step upstream in grapoi** (amended 2026-12-20). HD would replace nothing inside the engine's packages, but the cost would stay until grapoi releases the fix. Not chosen by the owner on [#194](https://github.com/SynArch-NL/HealthyData/issues/194), so as not to wait for it; HD's step ends once grapoi takes linear time (above).
- **Refuse repetition paths** (amended 2026-12-20). HD would replace nothing inside the engine's packages either, but it would refuse valid SHACL Core, and the engine would still take grapoi's step to resolve subclasses. Not chosen by the owner on [#194](https://github.com/SynArch-NL/HealthyData/issues/194).
- **Refuse a second value of `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals`** (amended 2026-12-23). HD would replace nothing more of the engine, but it would refuse valid SHACL Core. Not chosen by the owner on [#78](https://github.com/SynArch-NL/HealthyData/issues/78).
- **Refuse a second list of `sh:and`, `sh:or` and `sh:xone`** (amended 2026-12-23). HD would replace nothing more of the engine, but it would refuse valid SHACL Core. Not chosen by the owner for [#301](https://github.com/SynArch-NL/HealthyData/issues/301).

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

The suite has no test for the deviations listed above; the tests in `tests/validation/shacl-core-deviations.spec.ts` pin them.
