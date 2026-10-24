# Client certificates: findings from the consumers' 1b.2 work

## Summary

The consumers built their side of phase 1b.2 against this branch and reported points for HD. The certificate policy's claim was too strong, the smoke test's policy check only reached the DNS list, and two practical notes were missing. This commit corrects the documentation and lets the smoke test check the CN list and the DNS list separately.

## Changes included

- `scripts/smoke-tls.ts`: `HD_CA_POLICY_REFUSAL_COMMAND` holds one command per line, and each must be refused with `not allowed`. step-ca checks a request's DNS SANs before its CN, so a request whose CN and SAN are both outside the lists only tested the DNS list.
- `.github/workflows/ci.yml`: two refusal commands, a CN outside the list with an allowed SAN (`other-client`, `--san hd-dev.hd-dev.test`) and an allowed CN with a SAN outside the list (`hd-dev`, `--san other-client.hd-dev.test`).
- `docs/operations/pki.md`:
  - "What the policy does not do": the policy is per CA, not per requester. Whoever holds the provisioner password can request another client's certificate of the same environment. On hosts the password is removed after issuing, which closes that; in the Compose stacks every sidecar keeps it. One provisioner per host group with a template that fixes its names would close it, and is not built.
  - Client certificates get an explicit SAN in the stack's domain rather than a bare client id in the DNS list.
  - The DNS-before-CN order of step-ca's checks.
  - An undici `Agent` given to the global `fetch` must come from the undici major that Node bundles (6 for Node 22, 7 for Node 24); a newer major fails with `invalid onRequestStart method`.
- `docs/architecture/authentication-implementation-plan.md`: the "As built" bullet on the policy states the limitation.
- `README.md`: the smoke test's policy commands.

## Verification

- `npm run typecheck`; the smoke test's two refusals run in the CI job `tls-smoke` of this pull request.

## Remarks

- The per-requester limitation is a property of the stacks' pattern, not of HD's code: it does not change what HD accepts. Closing it is a decision for later; the consumers document the same limitation.
