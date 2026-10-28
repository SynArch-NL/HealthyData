#!/bin/sh
# Creates the database roles of phase 2 after the schema (10-onedb-schema.sh): onedb_owner, the
# owner of the database and its objects, and onedb_api, the role HD connects as. Like every init
# script this runs only when the data volume is empty; docs/operations/pki.md describes how to
# apply the same files to an existing volume.
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -f "/workspace/sql/OneDB Owner Role.sql" \
  -f "/workspace/sql/OneDB API Role.sql"
