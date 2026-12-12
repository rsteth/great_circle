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

## Non-interactive release

`scripts/run-cloudflare-release.sh review-closed` uses protected environment
credentials and prints only the validated resource/action list.
`scripts/run-cloudflare-release.sh apply-closed` separately opts in to applying
the exact saved plan. It is closed routing only. Both commands own an
isolated, disposable state-session socket. Run the build before injecting any
credentials. Never upload Terraform plans as CI artifacts.

For a reusable deployment, inject `CLOUDFLARE_API_TOKEN`,
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and (for temporary R2
credentials) `AWS_SESSION_TOKEN` from the runner's protected secret store.
Despite their names, the last three are Cloudflare R2 credentials, not AWS.
Keep the Cloudflare deployment permission scoped to this Worker where its
Terraform operations allow it; account-wide Scripts Edit is a bootstrap
exception, not a persistent default. Do not grant the runner token-creation
privileges. Use bucket- or object-scoped R2 credentials, including the
Terraform lock object at `great-circle/routing/terraform.tfstate.tflock`.
Use only trusted release source, do not inject the secrets into PR builds,
and keep the routine deploy runner separate from token rotation.

The manual `Great Circle Cloudflare bootstrap` workflow is the reference
GitHub Actions setup. It runs only on this repository's main branch. Before
use, restrict the `great-circle-cloudflare` environment to main and connect a
protected secret source with the exact three required labels (and optional
R2 session token) named in the workflow. Verify that feature branches and
pull requests cannot receive the credentials. The workflow is not used for
public activation or Pages; keep those separate until hosted acceptance.

The Pages workflow is a separate main-only manual dispatch. A merge by
itself does not publish the site. Before dispatch, verify one permitted
hosted route using the intended credential and roll back if it fails. The
Pages job independently checks the exact production host, health, CORS,
and that an intentionally malformed request returns the enabled-path 400
with zero provider calls. The disabled-path 503 blocks publication. This
check is deliberately not a substitute for the real route canary.
