#!/bin/bash
# Build only the published frontend revision with the new Worker URL. This
# deliberately excludes all workbench source, even when run in the design tree.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
frontend=f95d9310ac86cb0904ca73bf3c75f113587ea7d4
git diff --quiet "$frontend" -- package-lock.json || { echo "Frontend dependencies changed"; exit 1; }
scratch=$(mktemp -d /tmp/great-circle-pages.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
git archive "$frontend" -- src public plan package.json index.html vite.config.ts tsconfig.json | tar -x -C "$scratch"
ln -s "$PWD/node_modules" "$scratch/node_modules"
out="$PWD/infra/cloudflare/.build/pages"
cd "$scratch"
env -i PATH="$PATH" HOME="$scratch" VITE_ROUTING_MODE=ors VITE_LOOP_URL=https://great-circle-routing.robin-stethem.workers.dev/api/loop \
  node_modules/.bin/vite build --outDir "$out" --emptyOutDir
