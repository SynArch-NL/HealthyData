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
- **Nested shapes:** `sh:node`, `sh:property`, `sh:and`, `sh:or`, `sh:xone`, `sh:not` and `sh:qualifiedValueShape` add their own patterns after the steps that lead to their focus node. On a node shape that is the focus node itself; on a property shape it is the value nodes. A nested shape reads only what its own constraints read there, because targets do not apply to it: all triples of that node only for `sh:closed` and the pair constraints. `sh:or ( [ sh:class ex:A ] [ sh:class ex:B ] )` on a property thus reads the `rdf:type` of the value nodes and nothing else of them. Two reads follow from how the validation runs rather than from SHACL:
  - The worker gives an RDF list node in data the term kind of a blank node, which it sees from the node's `rdf:first` and `rdf:rest`. A nested shape therefore reads `rdf:first` at its node, which puts the node's triples in the subgraph; a change to it is a shape change anyway. For the values of a property shape, nested or not, the two modes can still differ ([#75](https://github.com/SynArch-NL/HealthyData/issues/75)).
  - `shacl-engine` 1.1.2 validates a `sh:qualifiedValueShape` with the qualified value as focus node, but keeps the value node of the context of the property shape that holds it, and runs the qualified shape's value constraints and nested shapes on that node. Below a value node, and at every level of qualified shapes nested in each other, that is the same node. The analysis follows the engine: it carries that node along while it collects a qualified shape, so qualified shapes nested in each other no longer double the work per level. Other structures still can, such as a shape reached along several routes or an optional or alternative path step per level ([#77](https://github.com/SynArch-NL/HealthyData/issues/77)).
- **`sh:targetObjectsOf`:** reads the triples that point to the focus node.

`rdfs:subClassOf` belongs to the shapes: `shacl-engine` resolves subclasses when it compiles the shapes.

**Not incremental.** For paths of unbounded length (`sh:zeroOrMorePath`, `sh:oneOrMorePath`), recursive shapes and `sh:qualifiedValueShapesDisjoint`, the analysis reports `incremental: false`. Every write then validates in full.

## Affected focus nodes and subgraph (`src/validation/shacl/core-incremental.ts`)

- **Affected focus nodes** (`affectedFocusNodes`). For each pattern and each changed triple with the predicate that is read, the pattern is walked back from the node read in the dataset after the write. The nodes where that ends are the affected focus nodes.
  - The subjects of all changed triples always belong to them.
  - A label change of a node thus affects only that node. Referrers through an `sh:class` path are affected only when the `rdf:type` changes, also when the `sh:class` sits in a nested shape.
- **Subgraph** (`focusSubgraph`). All triples of the affected nodes and of every node their patterns reach going forward, plus the triples that point to a reached node for inverse reads.
- **Validation.** The worker validates the subgraph against the known shapes. Per shape it validates only the targets that are affected, with everything that follows from them. This is because results of nested shapes name the value node as `focusNode`, not the affected node.

## When to validate in full after all

`CoreValidationService` validates in full in these cases:

- the shapes are not known yet, for example on the first write after a restart;
- the shapes have changed since they were read;
- the write touches the shapes themselves.

**Recognizing a shape change.** A write touches the shapes when it changes a triple with a SHACL term as predicate or object, an RDF list (`rdf:first`/`rdf:rest`), `rdfs:subClassOf` or `owl:imports`, or a triple of a node that belongs to the shapes.

**Fingerprint.** Whether the shapes have changed shows from a fingerprint in the database: the count and the highest ID of the triples with such terms. A full validation reads the shapes again and remembers them with that fingerprint. A dry run does the same, if the change does not touch the shapes.

## Triple limit

A full validation rejects a dataset above `SHACL_MAX_DATA_TRIPLES` when it reads it. An incremental validation does not read the dataset and therefore counts the stored triples. A dry run counts the dataset the change would produce. Above the limit the same 503 `ValidationResourceLimit` follows.

## Evidence

`tests/validation/incremental-equivalence.spec.ts` compares the incremental validation with the full one in 6,000 random cases. Each case has:

- one to three of thirty shape templates, together covering all the constructs above, also nested on value nodes (including `sh:closed`, the pair constraints and a qualified value shape there) and with a subclass;
- a valid dataset;
- a random change.

Both approaches must give exactly the same errors, both for the written dataset and for a planned change. To check that the test really covers the engine, each part of the analysis and the engine was broken separately (eleven variants); the test failed for every variant. Random cases rarely build the structure that some reads need, so separate tests check those directly, and each of them fails when its read is left out:

- a `sh:class` under `sh:and`, `sh:or`, `sh:xone`, `sh:not`, `sh:node` or `sh:qualifiedValueShape` reads only the `rdf:type` of the value nodes;
- `sh:closed` and each pair constraint on a nested shape still read all triples of its node;
- a qualified value shape below a value node, and a nested `sh:nodeKind` on an RDF list node in data, give the same errors in both modes.
- qualified value shapes nested twelve levels deep are analysed without doubling the work per level.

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
