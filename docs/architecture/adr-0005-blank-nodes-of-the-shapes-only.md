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
- **A list on a predicate written before a shape names it** turns that shape's path into a sequence. That does not pass unseen: as soon as data uses the predicate, the shapes graph is refused with `InvalidShapesGraph`, which names the predicate. Deleting the list triples, with `shapes:write` once the shape exists, restores writing. Give the nodes of a shape's lists and paths IRIs of their own, as the README's example does.
- **What a validation accepts changes for RDF lists in data.** Their nodes are IRIs now: `sh:nodeKind sh:IRI` (and `sh:BlankNodeOrIRI`, `sh:IRIOrLiteral`) accepts them, `sh:nodeKind sh:BlankNode` refuses them, and `sh:in`, `sh:hasValue` and `sh:pattern` compare their IRI. The known consumers' shapes do not use `sh:nodeKind sh:BlankNode`.
- **Reports name a data list node by its IRI,** and `POST /validation/subjects/:id/resolved` reports results on such a node.
- **Incremental and full validation agree on the term kind of every node,** since it follows from the shape triples alone; the read of `rdf:first` that incremental validation made for this at the nodes nested shapes check is gone.

## Options considered

- **Keep data lists as blank nodes, and refuse list triples outside the shapes without `shapes:write`** on a subject that occurs as a predicate, or in the `rdf:`, `rdfs:` and `owl:` namespaces. It keeps the old acceptance, but it cannot anticipate a node that a later shape will name, it keeps the term kind of a node dependent on its own triples (#75), and it makes ordinary RDF lists in data a privileged operation. Not chosen.
- **Ignore a node's list triples when the node occurs as a predicate anywhere in the dataset.** It closes the planted-predicate case without a refusal, but incremental validation sees only part of the dataset, so the two modes would disagree on such a node. Not chosen.
