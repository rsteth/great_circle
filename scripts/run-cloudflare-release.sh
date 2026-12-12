#!/bin/bash
# Credentials are supplied by the caller's protected secret store, never prompts.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
op=${1:-}
case "$op" in
  review-closed|apply-closed) ;;
  *) printf '%s\n' "Choose review-closed or apply-closed." >&2; exit 2 ;;
esac
tf=$(command -v "${2:-terraform}") || { echo 'Terraform 1.13 or later is required.' >&2; exit 2; }
# Use a private isolated socket for every invocation; it cannot collide with an
# operator's temporary session, and all files under it are removed on exit.
scratch=$(mktemp -d /tmp/gc-release.XXXXXXXX)
export TMPDIR="$scratch"
server=
cleanup() {
  if [[ -n "$server" ]]; then
    python3 scripts/cloudflare-session.py stop >/dev/null 2>&1 || true
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
python3 scripts/cloudflare-session.py start-env "$tf" &
server=$!
# Clients need only the socket. Don't pass credentials to later test/CLI calls.
unset CLOUDFLARE_API_TOKEN AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
for (( n=0; n<100; n++ )); do
  [[ -S "$scratch/great-circle-cloudflare-$(id -u).sock" ]] && break
  kill -0 "$server" 2>/dev/null || { wait "$server"; exit 1; }
  sleep 1
done
[[ -S "$scratch/great-circle-cloudflare-$(id -u).sock" ]] || exit 1
checked() {
  local result
  result=$(python3 scripts/cloudflare-session.py "$1")
  printf '%s\n' "$result" | python3 -c 'import json, sys; receipt=json.load(sys.stdin); print(json.dumps(receipt)); sys.exit(int("error" in receipt))'
}
checked review-closed
[[ "$op" != apply-closed ]] || checked apply-closed
