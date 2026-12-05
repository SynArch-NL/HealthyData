# rdf-validation 0.1.3: datatype checks on large values

## Summary

Issues [#89](https://github.com/SynArch-NL/HealthyData/issues/89) and [#97](https://github.com/SynArch-NL/HealthyData/issues/97). `rdf-validation` 0.1.3 (2026-12-05) contains the upstream fixes (rdf-ext/rdf-validation#20 and #19): `xsd:hexBinary`, `xsd:string`, `xsd:anyURI` and `xsd:base64Binary` are checked in linear time, without the repeated groups that overflowed V8's backtrack stack on large values. HD pins that release as a direct dependency, so the tests of `2026-11-14-large-datatype-values.md` pass and the fallback of #89 (an own `sh:datatype` validation in the worker) is not needed.

## Changes included

- `package.json`, `package-lock.json`: `rdf-validation` 0.1.3, pinned exactly, as `lodash` is. `shacl-engine` 1.1.3 accepts `^0.1.0` and resolves the root copy; before, it resolved 0.1.1.
- `tests/package-dependencies.spec.ts`: `rdf-validation` is a production dependency without an import, and `shacl-engine` must resolve its root copy.
- `AGENTS.md`, "Conventions": three dependencies without an import instead of two.
- `docs/api/api-layer.md`, "Large values and characters outside the BMP": the size of these values is bounded by the body limit and the validation limits, and `sh:datatype xsd:string` / `xsd:anyURI` accept characters above U+FFFF.
- `docs/architecture/README.md`: the decision of #97 (fix upstream, filed by the owner, rather than work around it in HD).

## Verification

- Diff of the published 0.1.2 and 0.1.3 packages: only `lib/term/xsd.js` (the `xsd:string`, `xsd:hexBinary` and `xsd:token` patterns), the new `lib/term/Base64BinaryValidation.js` (a check in code), its export, and tests. No new dependencies.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck` and the full suite pass, 84 files, 1001 tests, including the unit and e2e tests on 16 MiB hex values that failed with 503 against 0.1.1.

## Remarks

- Behaviour that changes for consumers, from 0.1.1: `sh:datatype xsd:string` and `xsd:anyURI` now accept characters above U+FFFF (such as emoji) and refuse every lone surrogate; 0.1.1 refused the former and accepted lone surrogates from U+D800 to U+D8FE.
- The default `HTTP_BODY_LIMIT_BYTES` (8 MiB) stays; a consumer that stores 8 MiB images as hex raises it (out of scope of #89).
- On a later `shacl-engine` update, check that it still resolves the pinned `rdf-validation` (the dependency test fails otherwise).
