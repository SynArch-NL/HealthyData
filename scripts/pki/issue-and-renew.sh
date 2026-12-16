#!/bin/sh
# Certificate sidecar for one certificate of one process (docs/operations/pki.md).
#
# Runs on the smallstep/step-cli image next to the process that uses the certificate and
# shares nothing with it but the certificate volume (and, for PostgreSQL, the PID namespace).
#
#   issue-and-renew.sh              bootstrap trust, issue the certificate, renew it until stopped
#   issue-and-renew.sh health       exit 0 while the issued certificate is valid (health check)
#   issue-and-renew.sh after-renew  called by `step ca renew --daemon` after each renewal
#
# Environment:
#   CA_URL                        https://<ca host>:9000
#   CA_FINGERPRINT                pinned SHA-256 fingerprint of the CA's root (persistent CA)
#   CA_FINGERPRINT_FILE           file holding the fingerprint (ephemeral CA, ca-fingerprint service);
#                                 when both are set they must match
#   CA_PROVISIONER                JWK provisioner name
#   CA_PROVISIONER_PASSWORD_FILE  default /run/secrets/ca_provisioner_password
#   CERT_SUBJECT                  CN: a DNS name for a server, the client id or role for a client
#   CERT_SANS                     comma-separated DNS names; empty for a client certificate
#   CERT_DIR                      default /certs
#   CERT_NAME                     default tls: <CERT_DIR>/<CERT_NAME>.crt and .key, plus root_ca.crt
#   CERT_DURATION                 optional lifetime (e.g. 10m); default: the provisioner's (24h)
#   CERT_OWNER                    optional uid:gid of the process that reads the files
#   RELOAD_PROCESS                optional process name (e.g. postgres); after each issue and
#                                 renewal, SIGHUP goes to the process of that name that the
#                                 container's init started. Needs pid: "service:<process>" on the
#                                 sidecar and init: true on the process (docs/operations/pki.md).
set -eu

SELF="$0"
CERT_DIR="${CERT_DIR:-/certs}"
CERT_NAME="${CERT_NAME:-tls}"
CRT="$CERT_DIR/$CERT_NAME.crt"
KEY="$CERT_DIR/$CERT_NAME.key"
ROOT="$CERT_DIR/root_ca.crt"
READY_MARKER="/tmp/$CERT_NAME.issued"
export STEPPATH="${STEPPATH:-/tmp/step}"

log() {
  printf '%s pki[%s]: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$CERT_NAME" "$*" >&2
}

fail() {
  log "error: $*"
  exit 1
}

# Hands the files to the process that reads them (the modes are set by the caller).
fix_permissions() {
  for file in "$@"; do
    if [ -n "${CERT_OWNER:-}" ]; then
      chown "$CERT_OWNER" "$file"
    fi
  done
}

reload_process() {
  [ -n "${RELOAD_PROCESS:-}" ] || return 0

  # Only a direct child of the init: the process's own children usually carry the same name,
  # and before the process has started, the init's child is a wrapper that waits for the files.
  if pkill -HUP -P 1 -x "$RELOAD_PROCESS"; then
    log "sent SIGHUP to $RELOAD_PROCESS"
  else
    log "$RELOAD_PROCESS is not running yet; it reads the files when it starts"
  fi
}

resolve_fingerprint() {
  file_fingerprint=""
  if [ -n "${CA_FINGERPRINT_FILE:-}" ]; then
    attempt=0
    until [ -s "$CA_FINGERPRINT_FILE" ]; do
      attempt=$((attempt + 1))
      [ "$attempt" -le 60 ] || fail "no CA fingerprint in $CA_FINGERPRINT_FILE"
      sleep 2
    done
    file_fingerprint="$(tr -d ' \r\n' < "$CA_FINGERPRINT_FILE")"
  fi

  pinned="$(printf '%s' "${CA_FINGERPRINT:-}" | tr -d ' \r\n')"

  if [ -n "$pinned" ] && [ -n "$file_fingerprint" ] && [ "$pinned" != "$file_fingerprint" ]; then
    fail "the CA's root fingerprint is $file_fingerprint, but CA_FINGERPRINT pins $pinned; the CA was re-initialised or the wrong CA answers"
  fi

  FINGERPRINT="${pinned:-$file_fingerprint}"
  [ -n "$FINGERPRINT" ] || fail "set CA_FINGERPRINT or CA_FINGERPRINT_FILE"
}

bootstrap() {
  attempt=0
  until step ca bootstrap --ca-url "$CA_URL" --fingerprint "$FINGERPRINT" --force >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    [ "$attempt" -le 60 ] || fail "could not bootstrap trust from $CA_URL"
    log "waiting for the CA at $CA_URL ($attempt)"
    sleep 2
  done
  log "trusting the root of $CA_URL ($FINGERPRINT)"
}

# Issue a fresh certificate on every start: an expired certificate (a stack stopped for more than
# a day), a changed subject or SAN list and a re-initialised CA all need one, and a renewal
# cannot replace an expired certificate. Files are written next to the target and moved into
# place, so a reader never sees a half-written file.
issue() {
  password_file="${CA_PROVISIONER_PASSWORD_FILE:-/run/secrets/ca_provisioner_password}"
  [ -s "$password_file" ] || fail "no provisioner password in $password_file"

  staging="$(mktemp -d "$CERT_DIR/.issue.$CERT_NAME.XXXXXX")"
  trap 'rm -rf "$staging"' EXIT

  set -- "$CERT_SUBJECT" "$staging/crt" "$staging/key" \
    --provisioner "$CA_PROVISIONER" \
    --provisioner-password-file "$password_file" \
    --force
  if [ -n "${CERT_SANS:-}" ]; then
    old_ifs="$IFS"
    IFS=','
    for san in $CERT_SANS; do
      set -- "$@" --san "$san"
    done
    IFS="$old_ifs"
  fi
  if [ -n "${CERT_DURATION:-}" ]; then
    set -- "$@" --not-after "$CERT_DURATION"
  fi

  if ! output="$(step ca certificate "$@" 2>&1)"; then
    printf '%s\n' "$output" >&2
    fail "the CA refused to issue a certificate for $CERT_SUBJECT"
  fi

  cp "$STEPPATH/certs/root_ca.crt" "$staging/root"
  chmod 0644 "$staging/crt" "$staging/root"
  chmod 0600 "$staging/key"
  fix_permissions "$staging/crt" "$staging/key" "$staging/root"

  mv -f "$staging/root" "$ROOT"
  mv -f "$staging/key" "$KEY"
  mv -f "$staging/crt" "$CRT"
  rm -rf "$staging"
  trap - EXIT

  log "issued: $(step certificate inspect "$CRT" --short | tr -s ' \n' ' ')"
}

valid() {
  [ -s "$CRT" ] && [ -s "$ROOT" ] && step certificate verify "$CRT" --roots "$ROOT" >/dev/null 2>&1
}

run() {
  : "${CA_URL:?set CA_URL}"
  : "${CA_PROVISIONER:?set CA_PROVISIONER}"
  : "${CERT_SUBJECT:?set CERT_SUBJECT}"
  mkdir -p "$CERT_DIR"
  # A restarted container keeps /tmp; healthy only after this run has issued. Staging folders
  # of an interrupted earlier run go too: only this certificate's, because another sidecar of the
  # host group may be issuing into the same volume right now.
  rm -rf "$READY_MARKER" "$CERT_DIR"/.issue."$CERT_NAME".*

  resolve_fingerprint
  bootstrap
  issue
  reload_process
  touch "$READY_MARKER"

  # `step ca renew --daemon` renews at two thirds of the lifetime and retries every minute while
  # the CA is unreachable. It cannot renew an expired certificate, so the loop below exits once
  # the certificate no longer verifies; the restart policy then starts a new sidecar, which
  # issues a new certificate as soon as the CA answers again.
  step ca renew --daemon --exec "/bin/sh $SELF after-renew" "$CRT" "$KEY" &
  daemon=$!
  sleeper=""
  trap 'stop 0' TERM INT

  while kill -0 "$daemon" 2>/dev/null; do
    sleep 60 &
    sleeper=$!
    wait "$sleeper" || true
    if ! valid; then
      log "the certificate has expired or no longer chains to the root; exiting to issue a new one"
      stop 1
    fi
  done

  wait "$daemon" || fail "the renewal daemon stopped"
}

# Ends the children and waits for them before exiting. In a shared PID namespace a process
# left behind would be adopted by the namespace's init and killed with SIGKILL when this
# container stops; without an init that reaps it, PostgreSQL as PID 1 would take its death for
# a crashed backend and restart all connections.
stop() {
  kill "$daemon" ${sleeper:+"$sleeper"} 2>/dev/null || true
  wait
  exit "$1"
}

after_renew() {
  # The daemon overwrites the certificate in place, which keeps its mode and owner (step-cli 0.31.0);
  # a file it has to create gets mode 0600 and its own user. Set both, whichever it was.
  chmod 0644 "$CRT"
  fix_permissions "$CRT"
  log "renewed certificate for ${CERT_SUBJECT:-?}"
  reload_process
}

case "${1:-run}" in
  run) run ;;
  health) [ -f "$READY_MARKER" ] && valid ;;
  after-renew) after_renew ;;
  *) fail "unknown command: $1" ;;
esac
