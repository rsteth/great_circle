# Great Circle routing on Cloudflare

The public site stays at GitHub Pages under `https://stethem.com/great_circle/`. The bundled Worker implements the old JSON API at `/api/loop` without AWS SDK, IAM, Lambda, DynamoDB, or SSM. `GET /api/health` checks reachability, not credential validity. The route planner, validated input, timeout and OpenRouteService profile stay the same. A single internal SQLite Durable Object enforces the existing global and per-network quota; its rows start empty. Transient counters store keyed digests and expire after 26 hours; there are no accounts, historical routes, or AWS data to migrate.

Terraform owns the Worker, version, Durable Object declaration, Secret Store reference, deployment, and workers.dev enablement. Keep state in the shared private Cloudflare R2 state bucket using `great-circle/routing/terraform.tfstate` with locking, separate from the other apps. The required existing Workers-scoped secret label is `GREAT_CIRCLE_ORS_API_KEY`. Do not provide the value in Terraform, GitHub, client build variables, or logs. Do not create a new site or alter DNS.

## Build and verify locally

- `npm ci --ignore-scripts`, `npm run typecheck`, `npm test`, `npm run build:cloudflare`
- Install/use the audited local Miniflare 5.20261119.0-beta runtime and run `MINIFLARE_MODULE=/absolute/miniflare/dist/src/index.js node scripts/test-cloudflare.mjs`. The tests use real local SQLite storage and fake provider credentials, with no live ORS traffic.
- With Terraform 1.13 or newer, `terraform -chdir=infra/cloudflare init -backend=false` and `terraform -chdir=infra/cloudflare test` check the closed/open shape without an account.
- Production Terraform requires an account-scoped Cloudflare Workers Scripts edit token and private R2 state bucket object read/write credentials. Pass credentials in a protected process environment only. Supply the Cloudflare account ID, exact Workers subdomain, Secret Store ID, and private state endpoint separately; none are secret values.
- Deploy the new Worker first, closed by default. Verify `/api/health`, exact-origin preflight and that a valid POST returns a paused error without ORS traffic. Explicitly enable routing via Terraform and verify one route against an approved public test location. Do not infer success from health alone.
- Set GitHub repo variable `GREAT_CIRCLE_LOOP_URL` to the verified Terraform `loop_url`. Then publish the site's branch to GitHub Pages. The app build uses this URL but never the ORS key. Verify the deployed bundle points at the Worker, one planner generation succeeds and GPX download works. The live website does not move and no AWS role is invoked.
- To pause ORS spend, apply the version with `routing_enabled=false`; don't delete the Durable Object. If Pages isn't ready yet, leave the existing site untouched and continue targeting the staged Worker directly.
