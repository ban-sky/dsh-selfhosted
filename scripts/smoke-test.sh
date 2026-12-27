#!/usr/bin/env bash
# Launches the released image through docker-compose.yml and exercises the
# sign-in flow end to end. Requires Docker with the compose plugin.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${SMOKE_VERSION:-$(cat "$ROOT/VERSION")}"
PORT="${SMOKE_PORT:-19443}"
TIMEOUT="${SMOKE_TIMEOUT:-180}"
PASSWORD="smoke-test-password-123"
PROJECT="dsh-smoke-$$"
TMP="$(mktemp -d)"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- container logs ---" >&2
    docker compose -p "$PROJECT" -f "$TMP/docker-compose.yml" --project-directory "$TMP" logs --no-color >&2 || true
  fi
  docker compose -p "$PROJECT" -f "$TMP/docker-compose.yml" --project-directory "$TMP" down -v >/dev/null 2>&1 || true
  # Bind-mounted data directories are owned by the container user (uid 1000),
  # which can differ from the host runner user; fall back to sudo (CI) or leave
  # the temporary directory behind without masking the test result.
  if ! rm -rf "$TMP" 2>/dev/null; then
    if command -v sudo >/dev/null 2>&1; then
      sudo -n rm -rf "$TMP" 2>/dev/null || true
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

cp "$ROOT/docker-compose.yml" "$TMP/docker-compose.yml"
export DSH_IMAGE_TAG="$VERSION"
export DSH_HOST_PORT="$PORT"
export HTTPS_ACCESS_HOST="localhost"
export DSH_AUTH_USERNAME="admin"
export DSH_AUTH_PASSWORD="$PASSWORD"
export DSH_PUBLIC_URL="https://localhost:${PORT}"

COMPOSE=(docker compose -p "$PROJECT" -f "$TMP/docker-compose.yml" --project-directory "$TMP")
"${COMPOSE[@]}" up -d

cid="$("${COMPOSE[@]}" ps -q dsh-selfhosted)"
[ -n "$cid" ] || { echo "smoke: container was not created" >&2; exit 1; }

healthy=0
state="unknown"
for _ in $(seq 1 $((TIMEOUT / 2))); do
  state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo missing)"
  if [ "$state" = "healthy" ]; then
    healthy=1
    break
  fi
  if [ "$state" = "exited" ] || [ "$state" = "dead" ] || [ "$state" = "missing" ]; then
    break
  fi
  sleep 2
done
if [ "$healthy" != "1" ]; then
  echo "smoke: container did not become healthy (state=${state})" >&2
  exit 1
fi
echo "smoke: container healthy"

base="https://localhost:${PORT}"

code="$(curl -ksS -o "$TMP/login.html" -w '%{http_code}' -H 'Accept-Language: en-US' "${base}/login")"
[ "$code" = "200" ] || { echo "smoke: GET /login returned ${code}" >&2; exit 1; }
grep -q 'Sign in · DeepSeek Harness' "$TMP/login.html" || { echo "smoke: login page content is missing" >&2; exit 1; }

code="$(curl -ksS -o /dev/null -w '%{http_code}' "${base}/")"
[ "$code" = "302" ] || { echo "smoke: unauthenticated GET / returned ${code}" >&2; exit 1; }

code="$(curl -ksS -o /dev/null -w '%{http_code}' \
  -c "$TMP/cookies" -X POST "${base}/login" \
  -H "Origin: ${base}" -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'username=admin' \
  --data-urlencode "password=${PASSWORD}" \
  --data-urlencode 'next=/')"
[ "$code" = "303" ] || { echo "smoke: POST /login returned ${code}" >&2; exit 1; }

code="$(curl -ksS -b "$TMP/cookies" -o "$TMP/index.html" -w '%{http_code}' "${base}/")"
[ "$code" = "200" ] || { echo "smoke: authenticated GET / returned ${code}" >&2; exit 1; }
size="$(wc -c < "$TMP/index.html" | tr -d ' ')"
[ "$size" -gt 1000 ] || { echo "smoke: authenticated page looks too small (${size} bytes)" >&2; exit 1; }

if "${COMPOSE[@]}" logs --no-color 2>&1 | grep -Eq 'token=[A-Za-z0-9_-]{16,}'; then
  echo "smoke: the DSH launch token leaked into the container logs" >&2
  exit 1
fi

echo "smoke: login, session cookie, proxying and token redaction passed (${VERSION})"
