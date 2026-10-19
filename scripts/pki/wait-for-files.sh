#!/bin/sh
# Waits until every given file exists and is not empty, then runs the command after `--`.
#
#   wait-for-files.sh /certs/tls.crt /certs/tls.key /certs/root_ca.crt -- docker-entrypoint.sh postgres ...
#
# Used as the entrypoint of a process whose certificate sidecar joins its PID namespace
# (pid: "service:<process>"): Compose starts the process before such a sidecar, so the process
# cannot wait for the sidecar with depends_on and waits for the sidecar's files instead.
set -eu

files=""
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
  files="$files $1"
  shift
done
[ "${1:-}" = "--" ] || { echo "usage: $0 <file>... -- <command> [args...]" >&2; exit 2; }
shift
[ "$#" -gt 0 ] || { echo "wait-for-files: no command given" >&2; exit 2; }

waited=0
for file in $files; do
  until [ -s "$file" ]; do
    if [ "$waited" -eq 0 ] || [ $((waited % 30)) -eq 0 ]; then
      echo "wait-for-files: waiting for $file" >&2
    fi
    waited=$((waited + 1))
    sleep 1
  done
done

exec "$@"
