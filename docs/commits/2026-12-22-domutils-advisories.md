# npm audit passes again: htmlparser2 12 for the HTML parsers of Comunica

## Summary

Issue [#306](https://github.com/SynArch-NL/HealthyData/issues/306). On 2026-12-22, five advisories of high severity were published for `domutils` up to 4.0.2: GHSA-42h4-gpjh-8xhf, GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj and GHSA-pvqx-4ghw-x6gp. HD's production dependencies held `domutils` 3.2.2 through `htmlparser2` 10.1.0. The HTML parsers of Comunica use that version (`@comunica/actor-rdf-parse-html`, `microdata-rdf-streaming-parser`, `rdfa-streaming-parser`), and `shacl-engine` brings them in through `@comunica/query-sparql-rdfjs-lite`, `@comunica/runner`, `componentsjs` and `rdf-parse`. As a result, `npm audit --omit=dev --audit-level=high` failed in CI for every pull request.

The latest releases of the three parsers still require `htmlparser2` ^10, and `shacl-engine` 1.1.6 still depends on Comunica. Only `htmlparser2` 11 and later depend on a fixed `domutils`, so `package.json` now overrides `htmlparser2` with `^12.0.0`. It resolves to 12.0.0, with `domutils` 4.1.2.

## Changes included

- `package.json`: `"overrides": { "htmlparser2": "^12.0.0" }`.
- `package-lock.json`: `htmlparser2` 12.0.0, `domutils` 4.1.2, and their own dependencies (`domhandler` 6, `dom-serializer` 3, `domelementtype` 3, `entities` 8).
- `AGENTS.md`, Conventions: the override, why it is there, and when it goes.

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
- CI runs the smoke test of the Docker stack, whose image installs the production dependencies from the lock file.

## Remarks

- HD parses no HTML. The parsers are installed because `rdf-parse` declares them, so the advisories do not reach a code path of HD. The override is there because the rule of AGENTS.md, which CI checks, holds for every production dependency.
- Remove the override once the three parsers require `htmlparser2` 11 or later, or once `shacl-engine` no longer brings them in. `npm ls htmlparser2 --omit=dev` shows which version each parser asks for.
