# Great Circle Cloudflare Routing (`infra/cloudflare`)

Manages `great-circle-routing` on Cloudflare Workers (`https://great-circle-routing.robin-stethem.workers.dev/api/loop`) using R2 remote state (`market-river-tf-state`, key `great-circle/routing/terraform.tfstate`).

## Build & Verify

```sh
npm run build:cloudflare
/Users/robinstethem/Programs/.tooling/bin/terraform -chdir=infra/cloudflare test
```

## Terraform Workflow

Requires `/Users/robinstethem/.config/cloudflare-tf.env` (`CLOUDFLARE_API_TOKEN`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) and gitignored `infra/cloudflare/terraform.tfvars`:

```sh
/Users/robinstethem/Programs/.tooling/bin/cf-tf -chdir=infra/cloudflare init -plugin-dir=/Users/robinstethem/Programs/.tooling/tf-mirror
/Users/robinstethem/Programs/.tooling/bin/cf-tf -chdir=infra/cloudflare plan -lock=true
/Users/robinstethem/Programs/.tooling/bin/cf-tf -chdir=infra/cloudflare apply -lock=true
```

- `release_stage` controls additive routing stages in order: `closed` → `canary` → `standby` → `open` → `rollback`.
- `closed` omits the `ROUTING_COORDINATOR` binding so Cloudflare provisions the `RoutingCoordinator` SQLite Durable Object namespace on first deploy; `canary` and `open` bind `ROUTING_COORDINATOR`.
- Verify live routing without provider spend:

```sh
VITE_LOOP_URL=https://great-circle-routing.robin-stethem.workers.dev/api/loop node scripts/check-pages-routing.mjs open
```

- Frontend publishing is via `.github/workflows/pages.yml` (`workflow_dispatch` on `main` using repo variable `GREAT_CIRCLE_LOOP_URL`).
