# Great Circle routing release manifest

**2026-12-12 · Staged locally · First authorized unit is closed routing only**

GitHub Pages stays at `https://stethem.com/great_circle/`. The planner is at `/great_circle/plan/`. No DNS, alternate website, account creation, historical data import, credential generation, key rotation or legacy service operations are part of this release. Terraform owns Cloudflare writes. The Cloudflare CLI builds and independently reads evidence. The existing service stays untouched until the coordinator assigns the protected session.

## Immutable inputs and observed baseline

| Item | Pin or evidence |
| --- | --- |
| Repository | `rsteth/great_circle` |
| GitHub main, checked via GitHub | `f95d9310ac86cb0904ca73bf3c75f113587ea7d4` |
| GitHub feature branch before local staging | `feature/great-circle-cloudflare-routing` at `523eb88e06349112391595d28cc06b8ebec7e4fe` |
| Local implementation on that branch | `7abaa8c65cd29e45e04a9322a45c4d3fa050ee3c` |
| Isolated local release candidate | `release/great-circle-cloudflare-only` at `03241029897a551a3af0cf295b21b0cbd347e198` plus this manifest. Use this candidate for Pages. The original feature branch also contains an independent design workbench. |
| Terraform module | `infra/cloudflare/main.tf`, SHA-256 `562065f04c3344e212771dd8523df37eeb53f8f9dedcac1ec429934dc11a8014` |
| Terraform CLI and provider | 1.13.5, `cloudflare/cloudflare` 5.29.0, lock SHA-256 `41a15248ea82a252d12f0178d7ad6e1c1b197b08ad61fb19df567e72c54ad870` |
| Local build | Node 25.9.0, esbuild 0.28.2, Vite 7.3.7. CI specifies Node 24. Recheck digests on the runner. npm lock SHA-256 `646e70edfa8abe6f55ca3924cd82a296e42e4483a35a5a0ef84c0277c46b3823` |
| Single Terraform upload | `infra/cloudflare/.build/worker.mjs`, 28,070 bytes, SHA-256 `b0e59c8df86732ddeb2d3d3e26175135e7ca1e7e5910628bf516a23ac38aaebb`. All stages use these same bytes. |
| Candidate Pages | 15 files. Landing HTML SHA-256 `e82e41b644d7021e271ae39b8b14f69337e0459d85a905b3e40edd8235a95c18`, planner HTML `004412b4ca2518b907f4747fdba479e4e20db0a964574983d60f83a1cbc6ffc6`, `assets/plan-BuDMjWqW.js` `5c095c265bc8b0056ab00c478e143d9f5029da28ae9e73b932c756c545056d14`. Only that JS file references the routing URL. |
| Live public GETs on 2026-12-12 UTC | Landing 200 with same HTML digest. Current planner 200 with digest `ed3222b1a118d2f5ec7ea7e9382a099a24b1f5930b77d68a716ea900439612f9`. Worker health 404. These were HTML and health reads only. No redirects were followed and no hosted routing POST was sent. |
| Cloudflare version and deployment IDs | Not issued or verified for this candidate. Capture the full version ID from the protected apply receipt and independently match the active deployment before accepting each stage. Never assume latest upload equals active. |

The previous Workers API HTTP 403 and the later version-upload error 10021 are distinct. Creation of the isolated shell succeeded before the latter failure. Cloudflare classifies [10021 as a validation error](https://developers.cloudflare.com/workers/observability/errors/). The native `DurableObject` export and current bundle passed local startup. Neither the previous root cause nor hosted acceptance is established.

## Scope for the shared protected turn

The exact account and store identifiers are already pinned by `ACCOUNT` and `STORE` in `scripts/cloudflare-session.py`. Their suffixes are `acf0` and `8630`. Use those constants and compare the Worker ID fingerprint returned by the CLI with Terraform. No additional token values belong in this file.

* Account Workers Scripts Edit (API Workers Scripts Write) covers the named Worker, versions, deployment and workers.dev configuration. Allow account metadata read for the protected session if identity discovery needs it. [Version API](https://developers.cloudflare.com/api/workers/versions/methods/create/)
* Account Secrets Store Edit is required to **bind** the existing label. A metadata read alone cannot establish this permission. The label must include the `workers` scope. The session may inspect metadata and attach this binding only. Never fetch the secret value or alter the store. [Secrets Store access control](https://developers.cloudflare.com/secrets-store/access-control/)
* The existing private R2 bucket is `market-river-tf-state`. The endpoint is `https://<ACCOUNT>.r2.cloudflarestorage.com`, region `auto`, path-style addressing. Permit listing needed by the backend, HEAD/GET/PUT for `great-circle/routing/terraform.tfstate` and HEAD/GET/conditional PUT/DELETE for its `.tflock` sibling. Lock release is the only intended delete. Do not delete state or touch another prefix. Use separate R2 Object Read & Write access where necessary.
* The protected process supplies `CLOUDFLARE_API_TOKEN` and R2-only `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and optional `AWS_SESSION_TOKEN`. The latter are Terraform S3-compatible backend variable names. The module fixes the R2 endpoint, disables metadata, identity and region probes and requires lockfiles. Never use an AWS credential, endpoint, CLI, test double or recovery procedure. Keep the shared credentials in the coordinator's protected environment, out of source, Terraform variables, logs, arguments and chat. No general credentials in GitHub.
* No GitHub write access is needed for staging. Future release permissions are repository contents and workflow changes via reviewed branch, Actions manual dispatch, repository Actions variable management, and `github-pages` deployment approval. The Pages job has contents read at build time and Pages write plus OIDC token write only for deployment. No application login exists. The enabled route accepts a public origin, so CORS alone does not authenticate a client.

## Terraform resources and allowed transitions

The only existing managed resource expected in this Terraform state at bootstrap is `cloudflare_worker.routing` named `great-circle-routing`. It must refresh unchanged with a stable ID. Observability, logs and traces remain disabled. No Worker, zone, DNS record, store, bucket, user or route data is created by the first plan.

Version metadata is `worker.mjs`, `application/javascript+module`, compatibility `2026-11-19`, `nodejs_compat`. The SQLite export is `RoutingCoordinator`, binding `ROUTING_COORDINATOR`, singleton `great-circle-routing-v1`. Binding `ORS_KEY` references `GREAT_CIRCLE_ORS_API_KEY` in the pinned store. The plain-text `ROUTING_ENABLED` flag selects the stage. The object starts with empty quota counters. Only keyed client digests persist for up to 26 hours. The global counter and one-shot claim are retained across rollbacks.

| Individually authorized stage | Only permitted creates | Traffic after verification |
| --- | --- | --- |
| `closed` | `cloudflare_worker_version.routing`, `cloudflare_workers_deployment.routing`, `cloudflare_workers_script_subdomain.routing` | 100% closed, flag `false`, workers.dev enabled, preview URLs disabled |
| `canary` | `cloudflare_worker_version.candidate["canary"]`, `cloudflare_workers_deployment.release["canary"]` | 100% capped version, flag `canary`. One exact public fixture only |
| `standby` | `cloudflare_workers_deployment.release["standby"]` | 100% original closed ID, even after a failed or uncertain canary |
| `open` | `cloudflare_worker_version.candidate["open"]`, `cloudflare_workers_deployment.release["open"]` | 100% enabled, flag `true`. Requires separate public activation authority |
| `rollback` | `cloudflare_workers_deployment.release["rollback"]` | 100% original closed ID, retained SQLite state |

Each new deployment is additive. Never walk the stage variable backwards, skip a stage, run a raw apply, use a target override, destroy, import, force-unlock or use the CLI to deploy. A second release cycle needs a new reviewed plan. The guard allows an exact no-op for verification. Any other partial state requires reconciliation before another write.

## Local verification completed

The existing locked dependencies were used without service credentials. Reproduce from the repository root with the pinned executables on PATH and the CLI package directories supplied locally.

```sh
npm run typecheck
npm run test:cloudflare
npm run build:cloudflare
node --test tests/pages-routing-gate.test.mjs
python3 -B scripts/test-cloudflare-session.py
terraform -chdir=infra/cloudflare init -backend=false -lockfile=readonly
terraform -chdir=infra/cloudflare test -json -verbose | python3 -B scripts/test-cloudflare-session.py --plans
bash scripts/verify-cloudflare-build.sh "$CF_PACKAGE" "$WRANGLER_PACKAGE"
bash scripts/stage-cloudflare-pages.sh
node scripts/test-cloudflare.mjs --pages
```

* 130 app tests in 21 suites, four Pages checks and seven release/diagnostic checks passed. The Cloudflare release suite excludes legacy adapters and service simulations. All five offline Terraform mock plans passed. The Python test also checked the planned additions against the release gate using synthetic prior IDs.
* `cf` 1.0.0 with Wrangler 4.166.0 built and profiled a separate local bundle. The startup check passed. The CLI output is disposable. Terraform uploads the pinned esbuild module only. CLI dry runs confirmed the intended Worker, versions, deployments and label metadata GET paths.
* `MINIFLARE_MODULE` pointed to the installed Miniflare 5.20261119.0-beta entry point. Playwright 1.64.1 used `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` for installed Chromium build 1243. The local browser used intercepted Pages files under the real URL paths, local workerd, real local SQLite and recorded ORS responses. Landing → Draw your circle → Generate loop → Download GPX yielded one browser POST, two offline responses, a closed route and all 432 points matching at seven decimals with CC BY-SA 4.0. The paused flow showed the paused message and no GPX. Duplicate simultaneous canaries admitted one request. Off-fixture traffic, origin failures, size limits and provider redirects were checked. Zero real ORS calls.
* The isolated candidate rebuilt byte-for-byte identical Pages files and Worker, and passed the regression suite. Its frontend, design, lockfile and legacy sources match main. Only manual workflows exist in the candidate. No branch has been pushed, merged or dispatched by this staging pass.

## Hosted preflight, lock and evidence

1. Wait for the exclusive protected turn and stage authority. Rebuild without credentials first. Confirm the exact source and hashes above, including the CLI and Terraform binaries. The default Homebrew Terraform on the staging machine is too old. Use 1.13.5. Do not inject credentials into the browser or build process.
2. Run `python3 -B scripts/verify-cloudflare-hosted.py shell --cf "$CF"` in the protected Cloudflare-only process. It permits GET requests under `https://api.cloudflare.com/client/v4/accounts/<ACCOUNT>` for `/workers/workers/great-circle-routing`, `/workers/subdomain`, `/secrets_store/stores/<STORE>/secrets?search=GREAT_CIRCLE_ORS_API_KEY&scopes=workers`, `/workers/workers/great-circle-routing/versions`, and `/workers/scripts/great-circle-routing/deployments`. Expect the exact Worker, `robin-stethem`, one scoped label and empty version/deployment lists. The two subdomain operations use direct fixed-host HTTPS GET because cf 1.0.0 lacks those commands. Stop on any unexpected response, including an ambiguous 404. During subsequent turns verify the previous active stage and immutable version instead of expecting an empty shell.
3. Set non-secret `GREAT_CIRCLE_WORKER_FINGERPRINT` from the verified receipt and `GREAT_CIRCLE_STAGE` to just the approved stage. Start `python3 -B scripts/cloudflare-session.py start-env "$TF"` in a private short TMPDIR. Use a credential-free client sharing that TMPDIR. `python3 -B scripts/cloudflare-session.py review-closed` initializes the pinned backend in the server process and plans under the R2 lock. The first successful review must show the unchanged Worker fingerprint, the exact three creates, pinned SHA-256 and a saved-plan digest. Check that the lock was released. No other app should use the protected session concurrently.
4. Only with the corresponding write authority, use `python3 -B scripts/cloudflare-session.py apply-closed` against that same server. It consumes the reviewed private plan once, checks its digest and fingerprint, reacquires the lock and returns a filtered Terraform version ID. Use `stop` promptly. The alternate closed-only shell wrapper creates a fresh plan on each invocation. Do not use two separate wrapper calls as a same-plan approval.
5. For any rejection capture only the phase, allowed resource addresses, HTTP status, numeric code and static category labels emitted by the runner. A denied read blocks writes. An interrupted apply or failed state save is uncertain. Inspect R2 lock/state, shell, versions, deployments and public health before any continuation. Preserve protected recovery state where necessary. Never print provider text, inspect a secret value, enable debug logging, upload plans, or retry the same denial.
6. Run `python3 -B scripts/verify-cloudflare-hosted.py closed --version "$VERSION_ID" --cf "$CF"` with the filtered Terraform ID. This checks the first [active deployment](https://developers.cloudflare.com/api/workers/deployments/methods/list/), 100% traffic, exact `/workers/workers/great-circle-routing/versions/<ID>?include=modules` code hash, binding names and mode, SQLite export and `/workers/scripts/great-circle-routing/subdomain`. Keep the redacted receipt. Repeat the locked review for a no-op. No raw state or metadata output belongs in evidence.
7. In a credential-free process run `VITE_LOOP_URL=https://great-circle-routing.robin-stethem.workers.dev/api/loop node scripts/check-pages-routing.mjs closed`. Require health 200 at `/api/health`, `secret=not-checked`, expected mode, exact-origin OPTIONS 204 allowing POST and Content-Type, untrusted origin 403 without CORS, malformed POST 503 paused with no-store, zero requests and zero providerRequests. This is a response-level receipt. Local instrumentation additionally established zero outbound sends. Never send a valid hosted request as a health probe.

## Canary, public acceptance and rollback

* Stop after closed acceptance unless the coordinator confirms one public Washington/La Cienega intersection generation, **up to two** ORS cycling requests within the authorized allowance and cost, and the standby rollback. The fixture is `tests/data/ors-la-intersection-2026-10-29.json`, SHA-256 `43186aab31e5539c2284eae1a965b40d91ad3ea3827ddb0396310e470e7f90a5`. There is no automatic retry. The provider endpoint is `https://api.heigit.org/openrouteservice/v2/directions/cycling-regular/geojson`.
* Repeat the same review, apply, active ID and public checks with `canary`. Malformed requests must return 400 and zero sends. The canary is public and fixture-limited, with one durable claim per singleton, including failures. It does not authenticate an operator. Run `node scripts/check-cloudflare-browser.mjs --authorized-one-live-canary` once from a credential-free process. This uses staged local Pages and the live Worker. Require a closed licensed route, exact GPX point fidelity and at most two provider sends. Do not retry if another client has consumed the claim. Move to `standby` immediately after the test, including failure, verify the original closed ID and repeat the closed probe.
* Only after canary acceptance and separate public authority, use `open`. Global limits are 36 sends/minute and 1,800 per rolling budget window, client limits three generations/minute and 60 per window, with a 20-second planner deadline. These are protective ceilings, not spending approval. Verify active ID and `open` probe with malformed POST 400, exact CORS and zero sends. Missing or wrong bindings, split traffic, unexpected spending or feature failures require the approved `rollback` deployment and closed acceptance.
* For an explicitly approved Pages cutover, recheck GitHub main at the pinned base. Use only the isolated release branch. Ensure the resulting tree contains the manual-only Pages workflow and no push-triggered release. Never push an intermediate main commit with its old workflow. Leave the historical manual workflow dormant. Set the repository variable `GREAT_CIRCLE_LOOP_URL` to the exact Terraform URL. Record the existing Pages deployment and variable in protected evidence. Review the resulting main SHA, then manually dispatch `pages.yml` on main with that exact `approved_sha`. The workflow separately gates on open health, CORS and the zero-spend malformed request.
* Re-fetch both public HTML entry points, verify the served planner JS targets the exact Worker, and load the actual landing page → planner in a clean browser. Confirm rendering, settings and the provider-free checks. A second live generation from published Pages needs separate cost authorization. Neither a local browser result nor a health response proves that final hosted flow.
* Before Pages cutover, leave Pages unchanged on any failure. After cutover, pause via the additive rollback and verify the retained version serves the paused UI without a download. If the frontend itself must be reverted, use a separately reviewed static artifact from the pinned main frontend rebuilt against the safe Worker URL, with the manual release gate retained. Never restore the legacy endpoint, old push workflow or DNS. With no safe authorized artifact, keep the Worker closed and stop for review.

**Outstanding evidence** includes the authenticated shell fingerprint, R2 lock/plan receipt, hosted version ID, active deployment and closed probes, authorized canary and standby proof, public activation, and explicit GitHub Pages release and live planner acceptance. No live application migration is claimed.
