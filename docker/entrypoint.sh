#!/usr/bin/env bash
set -euo pipefail

log() {
  printf '[entrypoint] %s\n' "$*"
}

die() {
  printf '[entrypoint] error: %s\n' "$*" >&2
  exit 1
}

[ -n "${HTTPS_ACCESS_HOST:-}" ] || die "HTTPS_ACCESS_HOST is required (hostname or IPv4 address, without scheme or port)."
[ -n "${DSH_AUTH_USERNAME:-}" ] || die "DSH_AUTH_USERNAME is required."
[ -n "${DSH_AUTH_PASSWORD:-}" ] || die "DSH_AUTH_PASSWORD is required."
[ "${#DSH_AUTH_PASSWORD}" -ge 12 ] || die "DSH_AUTH_PASSWORD must be at least 12 characters long."

export DSH_HOME="${DSH_HOME:-/data/dsh}"
export HOME="${HOME:-$DSH_HOME}"
export DSH_BIN="${DSH_BIN:-/usr/local/bin/dsh}"
export DSH_TLS_DIR="${DSH_TLS_DIR:-/data/certs}"
export DSH_PUBLIC_URL="${DSH_PUBLIC_URL:-https://${HTTPS_ACCESS_HOST}:${DSH_GATEWAY_PORT:-8443}}"

mkdir -p "$DSH_HOME" /workspace "$DSH_TLS_DIR"

if [ "$(id -u)" = "0" ]; then
  chown -R node:node "$DSH_HOME" /workspace "$DSH_TLS_DIR"
  log "starting dsh-selfhosted as user node"
  exec gosu node node /opt/dsh-gateway/src/server.mjs
fi

log "starting dsh-selfhosted as user $(id -un)"
exec node /opt/dsh-gateway/src/server.mjs
