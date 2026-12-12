#!/bin/bash
# Independent offline packaging and startup check. Never run cf deploy.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
cf_root=${1:?Supply installed cf package directory}
wrangler_root=${2:?Supply installed wrangler package directory}
node -e 'for (const [i,version] of ["1.0.0","4.166.0"].entries()) if(require(process.argv[i+1]+"/package.json").version!==version) throw Error("Check CLI versions")' "$cf_root" "$wrangler_root"
scratch=$(mktemp -d /tmp/great-circle-build.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
cp infra/cloudflare/.build/worker.mjs "$scratch/"
cd "$scratch"
mkdir -p node_modules/.bin home
ln -s "$cf_root" node_modules/cf
ln -s "$wrangler_root" node_modules/wrangler
ln -s ../wrangler/bin/cf-wrangler.js node_modules/.bin/cf-wrangler
printf '%s\n' '{"name":"great-circle-build-only","private":true,"type":"module","devDependencies":{"cf":"1.0.0","wrangler":"4.166.0"}}' > package.json
cat > cloudflare.config.ts <<'CONFIG'
import { defineConfig } from 'cf/config';
export default defineConfig({ worker: {
  name:'great-circle-routing', entrypoint:'worker.mjs', compatibilityDate:'2026-11-19',
  compatibilityFlags:['nodejs_compat'], workersDev:false, previewUrls:false, observability:{enabled:false},
}});
CONFIG
cat > wrangler.jsonc <<'CONFIG'
{"name":"great-circle-routing","main":"worker.mjs","compatibility_date":"2026-11-19",
"compatibility_flags":["nodejs_compat"],"workers_dev":false,"preview_urls":false,"observability":{"enabled":false}}
CONFIG
run_local_cf() {
  env -i PATH="$PWD/node_modules/.bin:$PATH" HOME="$PWD/home" CI=1 CF_SEND_TELEMETRY=false WRANGLER_SEND_METRICS=false npm_config_offline=true "$cf_root/bin/cf" "$@"
}
run_local_cf build
run_local_cf workers check --prebuilt
