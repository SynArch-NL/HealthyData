# Incremental SHACL validation

Status: available behind `SHACL_INCREMENTAL_VALIDATION=true` (off by default).

## Why

Every write validates the complete dataset with SHACL. At 147,000 triples one full validation takes about 6 seconds: reading the dataset, handing it to the worker, building and validating. A small change (one triple removed, one added) therefore costs two full validations, one in the dry run and one in the commit. Yet such a change touches only a handful of nodes.

## Premise

The stored dataset conforms before the write. Every validated write and the audit keep it that way. A write can then only change the verdict on **focus nodes whose validation reads a changed triple**. Only those focus nodes need to be validated again, together with everything their validation reads.

## Read patterns (`src/validation/shacl/core-read-patterns.ts`)

`analyzeShapes` derives from the shape triples what validating a focus node can read. A read pattern is a sequence of path steps (forward or inverse) followed by the predicate that is read at the node reached (as subject, or as object for an inverse read). This yields the patterns:

- **Own triples:** a focus node always reads all of its own triples. This covers the targets (`sh:targetClass`, `sh:targetSubjectsOf`), `sh:closed` and the pair constraints (`sh:equals`, `sh:disjoint`, `sh:lessThan`, `sh:lessThanOrEquals`).
- **Paths:** a property shape reads its path step by step. Sequences, alternatives, `sh:inversePath` and `sh:zeroOrOnePath` are expanded into step sequences.
- **`sh:class`:** reads the `rdf:type` of the value nodes.
- **Nested shapes:** `sh:node`, `sh:property`, `sh:and`, `sh:or`, `sh:xone`, `sh:not` and `sh:qualifiedValueShape` add their own patterns after the steps that lead to their focus node. On a node shape that is the focus node itself; on a property shape it is the value nodes. A nested shape reads only what its own constraints read there, because targets do not apply to it: all triples of that node only for `sh:closed` and the pair constraints. `sh:or ( [ sh:class ex:A ] [ sh:class ex:B ] )` on a property thus reads the `rdf:type` of the value nodes and nothing else of them. Since `shacl-engine` 1.1.3 a `sh:qualifiedValueShape` applies to the qualified values themselves, like the other nested shapes (below a value node, 1.1.2 applied it to the value node of the enclosing context), and every value of `sh:not` applies. What a shape reads at a node follows from the shape and the steps to that node alone, so the analysis collects each shape once per node that it applies at: a shape reached along several routes, or named by several parameters, at the same node is collected there once ([#77](https://github.com/SynArch-NL/HealthyData/issues/77)). The term kind of a node needs no read: the worker turns only the RDF lists and paths of the shapes into blank nodes, and those are part of the shape triples, so an RDF list node in data is an IRI in both modes ([ADR 0005](adr-0005-blank-nodes-of-the-shapes-only.md)).
- **`sh:targetObjectsOf`:** reads the triples that point to the focus node.

`rdfs:subClassOf` belongs to the shapes: `shacl-engine` resolves subclasses when it compiles the shapes.

**Not incremental.** For paths of unbounded length (`sh:zeroOrMorePath`, `sh:oneOrMorePath`), recursive shapes and `sh:qualifiedValueShapesDisjoint true` (which the worker refuses, ADR 0004), the analysis reports `incremental: false`, and every write then validates in full. HD evaluates a repetition path from a focus node in time linear in the nodes and edges it reaches from there, and evaluates it again for each focus node of the shape: the worker walks the nodes level by level and reaches each node once ([ADR 0006](adr-0006-deviations-from-shacl-core.md), [#194](https://github.com/SynArch-NL/HealthyData/issues/194)). `sh:qualifiedValueShapesDisjoint false` counts every qualified value, as without the parameter, and stays incremental.

**Bound on the analysis.** The analysis runs on HD's main thread when an instance learns the shapes, outside the validation worker and its time limit, so its work has a bound that grows with the shapes up to a maximum: `readAnalysisBound` in `core-read-patterns.ts`, 100,000 units of work plus 20 for each shape triple, and at most 5,100,000 units (`READ_ANALYSIS_MAX_WORK`), the bound for 250,000 shape triples, the default `SHACL_MAX_DATA_TRIPLES`. Each path or path operand that the analysis expands counts one unit, and each RDF list that it walks one plus its nodes. Each step sequence that it builds counts one plus its steps, and so does each read pattern that is new. Each time that it collects a shape at a node counts one when it has collected the shape there before, and otherwise one plus the triples of the shape and the shapes that it is nested in. It numbers the subjects of the shape triples, and any other value when it first follows it: a shape, a path or list node, or a predicate that a path or a target names. A value that it does not follow, such as a member of `sh:in` or the value of `sh:hasValue`, gets no number. A sequence of steps is a number too, and the objects of a subject are kept by predicate. Its maps and sets are keyed by these numbers, or by a value of at most `VALUE_KEY_MAX_LENGTH` (1,000) characters or the SHA-256 digest of a longer one (`src/validation/shacl/value-set.ts`), so that a lookup takes time in proportion to the length of the value that it looks up, whatever the other values are. Besides one pass over the shape triples, in which numbering a value takes time in proportion to its length once for each triple that holds it, each unit therefore stands for a bounded amount of time and memory, and the time and memory of the analysis grow with the units that it counts, up to the bound. Above the bound it gives up and reports `incremental: false` with the reason `the read analysis exceeds its bound of N units of work`, where N is the bound for those shapes, and every write then validates in full, as for the shapes above ([#77](https://github.com/SynArch-NL/HealthyData/issues/77)). Shapes reach the bound when their step sequences double with their size: a sequence path of n alternative or optional steps expands into 2^n sequences (12 alternatives reach the bound), and an alternative path step on each of n levels of nested property shapes reads 2^n distinct ones (10 levels reach it). Property shapes nested many levels deep reach it too, since each of them is also a root and is collected again at every depth that it is reached at (80 levels), and so does a chain of nested node shapes (480 levels). Other shapes take a few units for each triple: 1,500 node shapes of five property shapes each (33,000 triples) take 79,506 units, 10% of their bound. HD reads at most `SHACL_MAX_DATA_TRIPLES` shape triples, so without the maximum the bound grew with that setting; with it, the work that the analysis counts takes no more time and memory at any setting than at the default, and the maps and sets whose entries it counts stay below the largest size of a JavaScript `Map` or `Set`, 2^24 entries ([#310](https://github.com/SynArch-NL/HealthyData/issues/310)). Of the shapes measured, those that reach the maximum took up to about 3 s and 500 MB of HD's heap. Without it, at 2,500,000 shape triples, 5,000 nested shapes at each of 5,000 nodes filled a set past its largest size before the bound, and the analysis ended with a `RangeError` instead of the fallback to a full validation. The pass over the shape triples is not part of the count: it takes time and memory in proportion to them, as reading them does. The bound and its maximum are not settings.

## Affected focus nodes and subgraph (`src/validation/shacl/core-incremental.ts`)

- **Affected focus nodes** (`affectedFocusNodes`). For each pattern and each changed triple with the predicate that is read, the pattern is walked back from the node read in the dataset after the write. The nodes where that ends are the affected focus nodes.
  - The subjects of all changed triples always belong to them.
  - A label change of a node thus affects only that node. Referrers through an `sh:class` path are affected only when the `rdf:type` changes, also when the `sh:class` sits in a nested shape.
- **Subgraph** (`focusSubgraph`). All triples of the affected nodes and of every node their patterns reach going forward, plus the triples that point to a reached node for inverse reads.
- **Validation.** The worker validates the subgraph against the known shapes. Per shape it validates only the targets that are affected, with everything that follows from them. This is because results of nested shapes name the value node as `focusNode`, not the affected node. In both modes the worker validates a shape wherever a validation reaches it ([ADR 0013](adr-0013-validate-each-visit-of-a-shape.md)). shacl-engine validated a shape once for each focus node and value paths in a run and replayed its results where the run reached it there again, without the results of its nested property shapes. A full validation runs every root shape in one run and an incremental one each shape on its own, so where root shapes or focus nodes shared a nested shape the two modes could differ (#76).

## Literals as nodes

A node is an RDF term, identified by its kind and value, and for a literal by its language or else its datatype (`termKey` in `core-incremental.ts`, a key of at most `VALUE_KEY_MAX_LENGTH` characters: the SHA-256 digest of a longer one). A literal and an IRI of the same spelling are two nodes, and so are `"1"` and `"1"^^xsd:integer`. Wherever SHACL lets a literal be a node, incremental validation treats it as one:

- **Focus node.** `sh:targetObjectsOf` and `sh:targetNode` can make a literal a focus node. A change to a triple that points at the literal affects it, and the worker validates a target only when that term is among the affected focus nodes, not an IRI or a literal of the same spelling.
- **Path step.** A path can lead through a literal. `sh:path (ex:id [sh:inversePath ex:id])` goes from an item to its id and back to every item with that id, so giving a second item a literal id that another item has affects both items.
- **Lookup.** The reader finds an IRI by its IRI, and a literal by the value that the parse of its datatype gives and the storage mapping writes: the lookup a write makes to reuse a stored value (`literalStorageInput` in `core-dataset.ts`). It then keeps only the triples whose term is the one asked for. The database compares values, so the numeric `1.50` that SQL outside the API stored equals `1.5`; RDF compares terms, so the two are different nodes. A literal subject is read the same way: since [ADR 0009](adr-0009-subjects-and-predicates-are-iris.md) only an older HD or SQL outside the API can have stored one. One case is not covered: a `dtDateTime` value reads back with three fraction digits, so a value with more digits, which only SQL outside the API stores, reads as the term of another value and is not found by it ([#140](https://github.com/SynArch-NL/HealthyData/issues/140)). Neither is a literal in a table that does not fit its datatype, such as `"7"^^xsd:integer` in `dtTypedLiteral`, which breaks ADR 0002. The state hash of a transaction does not rely on this lookup for a literal subject: it reads the graphs of IRI subjects with the reader, and the whole dataset when a subject is a literal, in both modes, so every triple of such a subject counts, whatever the form of its stored value ([#258](https://github.com/SynArch-NL/HealthyData/issues/258)). The reads of incremental validation stay as described: they read a literal subject by its value, as any other literal node, so these cases can still give it fewer triples than a full validation sees. Reading subjects otherwise would not close that for a literal object that a path reaches, and only SQL outside the API stores these forms (decided in [#258](https://github.com/SynArch-NL/HealthyData/issues/258); see the [decision index](README.md#other-decisions-and-decision-sections)).
- **Shapes.** A literal never types a shape. `ex:x rdf:type "http://www.w3.org/ns/shacl#PropertyShape"` is a data triple in both modes, and so is a literal that spells a class the worker refuses, such as `sh:SPARQLConstraint`.

## When to validate in full after all

`CoreValidationService` validates in full in these cases:

- the shapes are not known yet, for example on the first write after a restart;
- the shapes have changed since they were read;
- the write touches the shapes themselves.
- a node of the change or of its reads is a literal that reads back in a form the parse of its datatype refuses, so that it cannot be looked up by its value. A float that an earlier version stored as infinity reads back as `"INF"`, which the parse refuses ([#182](https://github.com/SynArch-NL/HealthyData/issues/182)); a dateTime after the year 9999 that an older version wrote, or a date before the common era that SQL outside the API wrote, has no form the parse takes either. Every write that reaches such a literal validates in full, and a transaction with a literal subject, such a one or any other, reads the whole dataset for its state hash.

**Recognizing a shape change.** A write touches the shapes when it changes a triple with a SHACL term as predicate or object, an RDF list (`rdf:first`/`rdf:rest`), `rdfs:subClassOf` or `owl:imports`, or a triple of a node that belongs to the shapes, as subject or as predicate (the worker refuses a node of the shapes' lists and paths as a predicate, which only a full validation sees everywhere).

**Fingerprint.** Whether the shapes have changed shows from a fingerprint in the database: the count and the highest ID of the triples with a term of the shapes as predicate or object. Those terms are the SHACL parameters that the validator accepts, the predicates of the extensions it refuses, `sh:NodeShape`, `sh:PropertyShape`, the SHACL classes it refuses, `rdf:first`, `rdf:rest`, `rdfs:subClassOf` and `owl:imports` (`SHAPE_FINGERPRINT_TERMS` in `core-dataset.ts`). Another term of the SHACL namespace decides no shape: the worker refuses a shape with another `sh:` predicate, and anywhere else such a triple decides nothing: it is data, such as a validation report stored as triples, or an annotation of a node of the shapes, as a triple with any other predicate is. A write of it still validates in full, but other instances do not read the shapes again for it. HD looks the terms up by their IRIs and then their triples by predicate and by object, through the indexes of `Triples`, so reading the fingerprint costs as much as the shapes, lists and subclasses have triples, not as the store has ([#271](https://github.com/SynArch-NL/HealthyData/issues/271)). A full validation reads the shapes again, and the instance keeps them with that fingerprint:

- an audit and a dry run write nothing, so the shapes they read are those stored, and are kept at once; a dry run keeps them only if the change does not touch them;
- a write's full validation reads the shapes of the dataset the write leaves. They are kept only when that dataset conforms, and only once the write's transaction has committed (`CoreValidationService.underValidationLock`). A refused write, or one whose transaction fails after its validation, leaves the kept shapes as they were.

The fingerprint rests on a premise: triples are only inserted and deleted, never changed, and a new triple gets a higher ID than every triple before it. Then two committed states with the same fingerprint have the same triples with the terms of the shapes, which decide them. A state that a write left and did not commit is not covered: one shape triple fewer, under the same highest ID, is also what another deletion can commit later. Keeping only committed shapes is what makes the cache follow the premise ([#145](https://github.com/SynArch-NL/HealthyData/issues/145)).

**Log.** Each fallback names its reason in one line of `CoreValidationService`: "SHACL validation of a write falls back to a full validation: …" (or "of a dry run"). It is logged at `log` when its reason differs from that of the fallback before it, and at `debug` otherwise, so shapes that make every write validate in full give one line at the default `LOG_LEVEL`, not one per write. In the default mode (`SHACL_INCREMENTAL_VALIDATION=false`) there is no fallback, and no such line. `GET /validation/capabilities` reports under `storedShapes` whether the shapes as this instance last read them let a write validate incrementally (`docs/api/api-layer.md`, "Validation API").

## Several HD processes on one database

Several HD processes may serve one database, as long as only HD writes the triples; the owner's erasure procedure ([`docs/operations/erasing-values.md`](../operations/erasing-values.md)) deletes values, not triples, and takes the validation lock, so it is the one exception (decision of the owner, 2026-12-20, #145). Each process keeps the shapes it last read with their fingerprint, and the validation lock serializes the validated writes of every process ([standing decisions](standing-decisions.md#one-validation-lock-for-every-validated-write)). The premise of the fingerprint holds for every process that writes through the API, so a process sees from the fingerprint when another one has changed the shapes, and reads them again. Writes to the triples outside the API, other than the erasure procedure, are not supported: SQL that changes a triple in place, or inserts one with a lower ID, can give other shapes the fingerprint that a process keeps. After such a write, restart the HD processes, which then read the shapes again, and audit the store (`POST /validation/dataset`). [ADR 0001](adr-0001-authentication-and-authorization.md) is amended to say so: it keeps applications apart by giving each its own HD deployment and its own database, and that deployment may run several processes.

The proof is `tests/incremental-orchestration.e2e-spec.ts`, which runs two instances on one database: one validates with the shapes that the other changed, also when a write of the other one commits the fingerprint of a write that the first one refused. `tests/validation-lock.e2e-spec.ts` sends writes that conform alone and violate a shape together to two instances at the same time.

## Triple limit

A full validation rejects a dataset above `SHACL_MAX_DATA_TRIPLES` when it reads it. An incremental validation does not read the dataset and therefore counts the stored triples. A dry run counts the dataset the change would produce. A transaction with a literal subject reads the stored dataset for its state hash, so it counts the stored triples, before the change, in both modes. Above the limit the same 503 `ValidationResourceLimit` follows.

## Evidence

`tests/validation/incremental-equivalence.spec.ts` compares the incremental validation with the full one through `CoreValidationService`, so the decisions of `validateChange` (incremental or full, and with which shapes) are part of what it checks. Two services share a dataset in memory, one with incremental validation off and one with it on. The in-memory dataset reads, counts, looks up by term and computes the shape fingerprint as `CoreDatasetRepository` does. For each case the incremental service first audits the stored dataset, which makes it learn the shapes as an instance does. It then validates the change as a dry run and as written, and the other service validates the written change in full.

The spec runs 6,000 random cases. Each has:

- one to three of thirty-four shape templates, together covering all the constructs above, also nested on value nodes (including `sh:closed`, the pair constraints and a qualified value shape there), with a sequence path that ends in an optional step, with a subclass, and with literals as nodes (object targets, a literal target node, and a path through a literal value);
- literal objects on the predicates that the shapes target or follow, spelled like the IRIs of the nodes and classes;
- a valid dataset;
- a random change.

The incremental results, of the dry run and of the written change, must give exactly the same errors as the full one. At least three in four of the incremental validations must validate a subgraph, so that the cases take the incremental path rather than fall back.

Random cases rarely build the structure that some reads need, so separate tests check those directly. Each of them fails when its read or its decision is left out:

- a `sh:class` under `sh:and`, `sh:or`, `sh:xone`, `sh:not`, `sh:node` or `sh:qualifiedValueShape` reads only the `rdf:type` of the value nodes;
- `sh:closed` and each pair constraint on a nested shape still read all triples of its node;
- a qualified value shape below a value node, two values of `sh:not`, and a nested `sh:nodeKind` on an RDF list node in data, give the same errors in both modes;
- qualified value shapes nested twelve levels deep are analysed without doubling the work per level;
- a shape reached twice at every level, a shape that is both the `sh:node` and the qualified value shape of every level, and an optional path step at every level are analysed with their read patterns at a depth of 30, with 1%, 10% and 16% of the bound; an alternative path step at every level and a sequence path of 30 alternatives reach the bound on the analysis, and a write under such shapes validates in full and names the reason; 1,500 node shapes of five property shapes each, and 1,000 and 800 node shapes that share a node shape of 50 and 100 property shapes, are analysed with 10% to 11% of their bound; each part of the count of the work has a structure that only that part takes above the bound; the bound stays at its maximum for any number of shape triples above the default `SHACL_MAX_DATA_TRIPLES`, up to the largest setting, and at 2,500,000 shape triples, 5,000 nested shapes at each of 5,000 nodes give up at it with the reason rather than fill a set past its largest size; the keys that the analysis keeps do not grow with the length of an IRI; and with values of 20,000 characters, no key of its maps and sets is longer than `VALUE_KEY_MAX_LENGTH`, an object that it does not follow gets no key, and it walks a list by the numbers of its nodes (`tests/validation/read-analysis-bound.spec.ts`);
- with values of 20,000 characters, the keys of the terms, of the readers of incremental validation and of the nodes of the stored shapes (`shapeNodes`) are at most `VALUE_KEY_MAX_LENGTH` characters long (`tests/validation/value-set.spec.ts`, `tests/validation/shape-nodes.spec.ts`);
- every step of a sequence path is read, and so is the value node before a nested `sh:zeroOrOnePath`;
- shapes that read without bound, and a planned `rdfs:subClassOf`, are validated in full;
- `isShapeChange` recognizes each kind of shape change, and not a literal that spells a SHACL term;
- shapes that a validation reaches more than once at a focus node give SHACL's errors in both modes, where the engine's replay of a shape decided them: thirteen cases, of `sh:or`, `sh:node`, `sh:not` and `sh:xone` of one shape in one or two root shapes, two property shapes on one path, one qualified value shape on two sibling property shapes, two focus nodes that share a qualified value, a shape that two members of `sh:or` share, and two controls (#102, #76);
- literal object targets, a literal target node and the uniqueness idiom `sh:path (ex:id [sh:inversePath ex:id])`, each next to an IRI or a literal of the same spelling, give the same errors in both modes, and so does a planned path through a literal value to a node of another item; a target that only shares its spelling with a focus node is not validated.

`tests/incremental-orchestration.e2e-spec.ts` checks the decisions against the database, with two instances that share it:

- a write under shapes that read without bound is refused;
- an instance validates with the shapes that the other instance changed, which only the fingerprint shows;
- after a shape write that failed and was rolled back, a data write is validated with the stored shapes;
- a dry run that adds `rdfs:subClassOf` is validated in full;
- after one instance refused to delete a subclass, the other one deletes another subclass, which gives the stored shapes the fingerprint of the refused deletion; the first instance still validates with the stored shapes;
- each instance reports in `GET /validation/capabilities` whether the shapes as it last read them validate incrementally.

`tests/validation/shape-cache.spec.ts` checks, over a store in memory, that a refused shape write and a valid one whose transaction fails after its validation leave the kept shapes as they were, and that the next write validates incrementally by them.

`tests/shape-fingerprint.e2e-spec.ts` checks that the fingerprint of the shapes of these suites is the one that the query before #271 gave, that a triple of each term that decides the shapes changes it, that a SHACL term that decides no shape leaves it as it is, that it is read in one read-only snapshot when no transaction is passed, and that, on a store with 50,000 triples that are not shapes and its statistics analyzed, the statements of the fingerprint read `dtIri` and `Triples` through their indexes, without a sequential scan, and estimate fewer than 500 triples for each scan of `Triples`.

`tests/literal-nodes.e2e-spec.ts` runs the literal cases through the API in both modes, and checks that the reader finds a stored literal of every datatype by its term.

## What changes for consumers

- **Errors from elsewhere.** A write is now judged only on what it can affect. A dataset with an existing violation elsewhere, for example caused by SQL outside the API, therefore no longer blocks every write. `POST /validation/dataset` keeps validating in full.
- **`appliedShapeIds`** of a write names the shapes that apply to the affected nodes.
- **`warnings`** of a write come only from the affected nodes. Renaming a node that others refer to through `sh:class` therefore no longer reports the warnings of those referrers.
- **Unchanged:** the routes, the error codes, the state hash of a transaction and the behavior on a shape change.

## Measured

On a dataset of 147,201 triples (WebArchi models), both as a build:

| Operation | without | with |
| --- | ---: | ---: |
| small change, dry run + commit (warm shapes) | ~20 s | 0.23 s |
| batch of 7,082 triples | 9.5 s | 2.9 s |
| deleting 7,082 triples, dry run + commit | 16 s | 2.4 s |

The first write after a restart validates in full to learn the shapes (8.4 s in this measurement).
