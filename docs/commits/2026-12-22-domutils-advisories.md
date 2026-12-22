# npm audit passes again: htmlparser2 12 for the HTML parsers of Comunica

## Summary

Issue [#306](https://github.com/SynArch-NL/HealthyData/issues/306). On 2026-12-22, five advisories were published for `domutils` up to 4.0.2, fixed in 4.1.0: GHSA-42h4-gpjh-8xhf of high severity, and GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj and GHSA-pvqx-4ghw-x6gp of moderate severity. HD's production dependencies held `domutils` 3.2.2 through `htmlparser2` 10.1.0. The HTML parsers of Comunica use that version (`@comunica/actor-rdf-parse-html`, `microdata-rdf-streaming-parser`, `rdfa-streaming-parser`), and `shacl-engine` brings them in through `@comunica/query-sparql-rdfjs-lite`, `@comunica/runner`, `componentsjs` and `rdf-parse`. As a result, `npm audit --omit=dev --audit-level=high` failed in CI for every pull request.

The latest releases of the three parsers still require `htmlparser2` ^10, and `shacl-engine` 1.1.6 still depends on Comunica. Only `htmlparser2` 11 and later accept a fixed `domutils`, so `package.json` now overrides `htmlparser2` with `^12.0.0`. It resolves to 12.0.0, with `domutils` 4.1.2.

## Changes included

- `package.json`: `"overrides": { "htmlparser2": "^12.0.0" }`.
- `package-lock.json`: `htmlparser2` 12.0.0, `domutils` 4.1.2, and their own dependencies (`domhandler` 6, `dom-serializer` 3 with `entities` 9 of its own, `domelementtype` 3, `entities` 8). Nothing else in the lock changes.
- `AGENTS.md`, Conventions: the override, why it is there, and when it goes.
- `docs/architecture/README.md`: a row for the override in the index of decisions.

## Verification

- `npm audit --omit=dev --audit-level=high`: `found 0 vulnerabilities`.
- `htmlparser2` 12 is an ES module. Node 22 loads it through `require`, as the parsers do:
  - `@comunica/actor-rdf-parse-html` loads;
  - `rdfa-streaming-parser` parses an HTML document with one RDFa property into one triple;
  - `microdata-rdf-streaming-parser` parses an item with one property into its triples;
  - `shacl-engine` loads.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass.
- `npm test` against a disposable PostgreSQL 16: 2,160 tests in 124 files pass.
- `npm run check:mutations`: 16 of 16 mutations are rejected.
- After the review, the lock was written again from `main`'s with npm 11, the major that wrote it, so that it keeps the `libc` fields of the optional development packages; it resolves the same packages. `npm ci`, the audit, `npm run check:documents` and `tests/documents.spec.ts` and `tests/package-dependencies.spec.ts` pass on it.
- CI runs the smoke test of the Docker stack, whose image installs the production dependencies from the lock file.
- Own review, one reviewer (correctness, security and documentation): no P0, P1 or P2. It traced the modules that HD loads, during a validation in the worker and while loading `AppModule`: none of these packages is among them. Four P3s were fixed:
  - the severity of the advisories (one high, four moderate);
  - the versions that accept a fixed `domutils`;
  - the list of the lock's changes;
  - the row in the index of decisions.

## Remarks

- HD parses no HTML, and loads none of these packages: only the optional `shacl-engine/sparql.js` imports Comunica, and HD does not import it (standing decisions, ["The SPARQL engine under `shacl-engine`"](../architecture/standing-decisions.md#the-sparql-engine-under-shacl-engine)). The parsers are installed because `rdf-parse` declares them, so the advisories do not reach a code path of HD. The override is there because the rule of AGENTS.md, which CI checks, holds for every production dependency.
- Remove the override once the three parsers require `htmlparser2` 11 or later, or once `shacl-engine` no longer brings them in. `npm ls htmlparser2 --omit=dev` shows which version each parser asks for.
