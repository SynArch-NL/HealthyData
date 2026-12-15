# ADR 0005: The validator turns only the RDF lists and paths of the shapes into blank nodes

- Status: accepted (2026-11-24)
- Date: 2026-11-24
- Related: [#115](https://github.com/SynArch-NL/HealthyData/issues/115), [#75](https://github.com/SynArch-NL/HealthyData/issues/75), [ADR 0001](adr-0001-authentication-and-authorization.md) (`shapes:write`), [ADR 0002](adr-0002-one-table-per-rdf-term-kind.md), `src/validation/shacl/core-worker-source.ts` (`shapeStructure`)

## Context

OneDB has no blank nodes, so the RDF lists and the complex paths of the shapes are stored under IRIs. SHACL needs them as blank nodes, and the validation worker turned them back: until now it made a blank node of every IRI that was the subject of an `rdf:first`, `rdf:rest` or path-operator triple anywhere in the dataset, in every position, predicates included.

That rule took its input from data as well as from shapes. A client with `triples:write` and without `shapes:write` could store one ordinary triple, such as `rdf:type rdf:first "x"`, after which no `rdf:type` triple reached the engine as `rdf:type`: every class-targeted shape applied to nothing, and every later write passed (#115). The `shapes:write` check could not see it, because the triple carries no SHACL term and its subject was no part of the stored shapes. The same rule gave an RDF list node in data the term kind of a blank node, which made its term kind depend on whether its own triples were in the triples the worker received, so incremental and full validation could disagree (#75), and it named such a node by a hash in reports.

## Decision

The worker treats as blank nodes exactly the nodes of the shapes' structure: the nodes of the RDF lists that `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn` and `sh:ignoredProperties` name, and the path nodes that `sh:path` reaches (sequence and alternative lists, `sh:inversePath`, `sh:zeroOrMorePath`, `sh:oneOrMorePath`, `sh:zeroOrOnePath`, nested). Every other IRI stays an IRI, also when it has list triples: an RDF list in data is a list of IRIs. A node of the shapes' structure used as a predicate makes the shapes graph invalid (`InvalidShapesGraph`, 400), since a blank node cannot be a predicate. For incremental validation, a write with such a node as predicate counts as a change to the shapes, so it is validated in full.

## Consequences

- **A triple outside the shapes cannot change what they mean.** A list triple on a node that no shape names has no effect on validation. A list triple on a node that a stored shape names is a shape change, which needs `shapes:write` as before.
- **A shape cannot take over list or path triples it did not send** ([#163](https://github.com/SynArch-NL/HealthyData/issues/163), 2026-12-15). A list written on a predicate before a shape names it as its path would turn that path into the planted sequence. A write that makes a node part of the shapes' lists or paths is therefore refused with `InvalidShapesGraph`, naming the node, when the node carries stored `rdf:first`, `rdf:rest` or path-operator triples that the write does not send itself, in a commit and in a dry run, in both validation modes (the worker compares the structure before and after the write; a shape change validates in full). A shape is written with the nodes of its lists and paths in one write; a stored list that the write sends again counts as its own, so the writer adopts it knowingly. Building a shape over two writes, its lists first, is refused for the same reason.
- **What a validation accepts changes for RDF lists in data.** Their nodes are IRIs now: `sh:nodeKind sh:IRI` and `sh:IRIOrLiteral` accept them, `sh:nodeKind sh:BlankNode` and `sh:BlankNodeOrLiteral` refuse them, and `sh:pattern`, `sh:minLength` and `sh:maxLength` apply to their IRI. `sh:in`, `sh:hasValue` and `sh:BlankNodeOrIRI` give the same verdict as before, since the old rule hashed a node and the same node in a shape alike. The known consumers' shapes use neither `sh:nodeKind sh:BlankNode` nor `sh:BlankNodeOrLiteral`.
- **Reports name a node by its IRI,** also a node of the shapes' lists and paths, which the engine sees as a blank node; the focus nodes of incremental validation and the subject of `POST /validation/subjects/:id/resolved` are compared the same way.
- **The shape check refuses a literal in place of a list or path node** (`sh:in "…"^^xsd:anyURI`), which before reached the engine and answered 503 or was ignored.
- **Incremental and full validation agree on the term kind of every node,** since it follows from the shape triples alone; the read of `rdf:first` that incremental validation made for this at the nodes nested shapes check is gone.

## Options considered

- **Keep data lists as blank nodes, and refuse list triples outside the shapes without `shapes:write`** on a subject that occurs as a predicate, or in the `rdf:`, `rdfs:` and `owl:` namespaces. It keeps the old acceptance, but it cannot anticipate a node that a later shape will name, it keeps the term kind of a node dependent on its own triples (#75), and it makes ordinary RDF lists in data a privileged operation. Not chosen.
- **Ignore a node's list triples when the node occurs as a predicate anywhere in the dataset.** It closes the planted-predicate case without a refusal, but incremental validation sees only part of the dataset, so the two modes would disagree on such a node. Not chosen.
