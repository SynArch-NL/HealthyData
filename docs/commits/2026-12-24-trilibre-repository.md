# The links name the repository Trilibre

## Summary

Issue [#328](https://github.com/SynArch-NL/Trilibre/issues/328). The repository is called `SynArch-NL/Trilibre` on GitHub, not `SynArch-NL/HealthyData` any more. The current documents link to the new name.

## Changes included

- `AGENTS.md`, `docs/api/api-layer.md`, `docs/architecture/README.md`, `docs/architecture/incremental-validation.md`, `docs/architecture/standing-decisions.md`, `docs/operations/pki.md` and `docs/operations/terms-outside-the-iri-rules.md`: the address in the links. No other text changes.

## What stays

- The links in the ADRs, the implementation plan and the earlier notes in `docs/commits/`: GitHub forwards them, as long as no repository takes the old name.

## Verification

- `npm run check:format` and `npm run check:documents` pass.
