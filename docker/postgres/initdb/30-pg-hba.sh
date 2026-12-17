#!/bin/sh
# Replaces the image's pg_hba.conf with the TLS-only one of scripts/pki/pg-hba.sh. Like every
# init script this runs only when the data volume is empty; docs/operations/pki.md describes
# how to apply it to an existing volume.
set -eu

sh /pki/pg-hba.sh > "$PGDATA/pg_hba.conf"
echo "pg_hba.conf written for $API_HOST_CIDR"
