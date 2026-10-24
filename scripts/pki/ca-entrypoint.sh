#!/bin/bash
# Entrypoint of the CA container (smallstep/step-ca): the image's own initialisation on the first
# start, then the stack's X.509 certificate policy, then step-ca (docs/operations/pki.md,
# "Certificate policy").
#
#   CA_POLICY_ALLOW_CN   comma-separated common names the CA may issue
#   CA_POLICY_ALLOW_DNS  comma-separated DNS names the CA may issue
#
# When either is set, authority.policy in config/ca.json is replaced on every start, so a changed
# list takes effect with a restart. When both are empty, ca.json keeps the policy it has (none
# after `step ca init`), so a policy set by hand on a persistent CA is left alone.
set -euo pipefail

# The image's entrypoint initialises config/ca.json when it is missing and then runs its
# arguments; `true` returns at once.
/bin/bash /entrypoint.sh true

config="${CONFIGPATH:-/home/step/config/ca.json}"

list() {
  printf '%s' "$1" | jq -R -c 'split(",") | map(gsub("^\\s+|\\s+$"; "")) | map(select(length > 0))'
}

if [ -n "${CA_POLICY_ALLOW_CN:-}${CA_POLICY_ALLOW_DNS:-}" ]; then
  cn=$(list "${CA_POLICY_ALLOW_CN:-}")
  dns=$(list "${CA_POLICY_ALLOW_DNS:-}")
  # Only the lists that have names: an empty list is left out rather than written as [].
  jq --argjson cn "$cn" --argjson dns "$dns" '
    .authority.policy = { x509: { allow: (
      (if ($cn | length) > 0 then { cn: $cn } else {} end)
      + (if ($dns | length) > 0 then { dns: $dns } else {} end)
    ) } }' "$config" > "$config.tmp"
  mv "$config.tmp" "$config"
  echo "ca-entrypoint: X.509 policy allows CN $cn and DNS $dns"
else
  echo "ca-entrypoint: CA_POLICY_ALLOW_CN and CA_POLICY_ALLOW_DNS are empty; policy in ca.json unchanged: $(jq -c '.authority.policy // "none"' "$config")"
fi

exec /usr/local/bin/step-ca --password-file "${PWDPATH:-/home/step/secrets/password}" "$config"
