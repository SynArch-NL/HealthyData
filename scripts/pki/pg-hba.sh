#!/bin/sh
# Prints a pg_hba.conf that accepts TCP connections over TLS only (docs/operations/pki.md).
#
#   API_HOST_CIDR=10.231.1.0/24 PG_HBA_API_USER=onedb_api sh pg-hba.sh > "$PGDATA/pg_hba.conf"
#
# Environment:
#   API_HOST_CIDR        address range HD connects from (required): the net-db subnet in a
#                        compose stack, the HD host's address or subnet on hosts
#   PG_HBA_DATABASE      default onedb
#   PG_HBA_API_USER      role HD connects as; default onedb_api
#   PG_HBA_API_METHOD    cert (default, client certificate whose CN is the role) or
#                        scram-sha-256 (password over TLS, until HD presents a client certificate)
#   ADMIN_HOST_CIDR      optional address range of the migration tooling; adds a line for
#   PG_HBA_OWNER_USER    the owner role (default onedb_owner) with
#   PG_HBA_OWNER_METHOD  default cert
#   PG_HBA_LOCAL_METHOD  method for the local socket; default peer (on a host), trust inside a
#                        container where only `docker compose exec` reaches the socket
set -eu

: "${API_HOST_CIDR:?set API_HOST_CIDR to the address range HD connects from}"
database="${PG_HBA_DATABASE:-onedb}"
api_user="${PG_HBA_API_USER:-onedb_api}"
api_method="${PG_HBA_API_METHOD:-cert}"
local_method="${PG_HBA_LOCAL_METHOD:-peer}"

row() {
  printf '%-9s %-15s %-15s %-23s %s\n' "$@"
}

echo '# Written by pg-hba.sh. Every TCP connection uses TLS; a connection without TLS is refused'
echo '# even when the client asks for one.'
row '# TYPE' DATABASE USER ADDRESS METHOD
row local all all '' "$local_method"
row hostssl "$database" "$api_user" "$API_HOST_CIDR" "$api_method"
if [ -n "${ADMIN_HOST_CIDR:-}" ]; then
  row hostssl "$database" "${PG_HBA_OWNER_USER:-onedb_owner}" "$ADMIN_HOST_CIDR" "${PG_HBA_OWNER_METHOD:-cert}"
fi
row hostnossl all all 0.0.0.0/0 reject
row hostnossl all all ::/0 reject
