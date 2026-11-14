# When phase 3 is built

## Summary

The open decision on phase 3 of the authentication plan, the optional identity-provider mode, is settled: it is built when an environment chooses to authenticate HD's callers through an identity provider. Until then the client certificate is the only method. The provider notes are checked again when it is built, since they describe the providers as of the design.

## Changes included

- `docs/architecture/README.md`: the row on the identity provider records the decision and its date.
- `docs/architecture/authentication-implementation-plan.md`, "Phase 3 (optional): identity provider": the decision replaces the link to the open issue.

## Verification

- Documentation only; no code or tests are affected.
- The links in the changed lines resolve.
- One light review, its findings checked for refutation first; the outcome is on the pull request.

## Remarks

- None.
