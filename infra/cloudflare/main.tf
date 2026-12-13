terraform {
  required_version = ">= 1.13, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.29.0"
    }
  }
  backend "s3" {
    bucket                      = "market-river-tf-state"
    key                         = "great-circle/routing/terraform.tfstate"
    endpoints                   = { s3 = "https://60612f83cd866effa469e3c2ca77acf0.r2.cloudflarestorage.com" }
    region                      = "auto"
    max_retries                 = 1
    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
    use_path_style              = true
    use_lockfile                = true
  }
}
variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[a-f0-9]{32}$", var.account_id))
    error_message = "Provide the verified Cloudflare account ID."
  }
}
variable "secrets_store_id" {
  type = string
  validation {
    condition     = can(regex("^[a-f0-9]{32}$", var.secrets_store_id))
    error_message = "Provide the Workers-scoped Cloudflare Secrets Store ID, not the secret value."
  }
}
variable "workers_subdomain" {
  type = string
  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$", var.workers_subdomain))
    error_message = "Provide only the verified account label before workers.dev."
  }
}
variable "release_stage" {
  type    = string
  default = "closed"
  validation {
    condition     = contains(["closed", "canary", "standby", "open", "rollback"], var.release_stage)
    error_message = "Choose a reviewed Great Circle release stage."
  }
}
locals {
  name = "great-circle-routing"
  # Never replace a version or delete a historical deployment to switch traffic.
  stages     = ["closed", "canary", "standby", "open", "rollback"]
  current    = index(local.stages, var.release_stage)
  releases   = toset(slice(local.stages, 1, local.current + 1))
  candidates = setintersection(local.releases, toset(["canary", "open"]))
  modules    = [{ name = "worker.mjs", content_type = "application/javascript+module", content_base64 = filebase64("${path.module}/.build/worker.mjs") }]
  exports    = { RoutingCoordinator = { type = "durable-object", storage = "sqlite" } }
  bindings = {
    for stage, flag in { closed = "false", canary = "canary", open = "true" } : stage => concat(
      [
        { name = "ORS_KEY", type = "secrets_store_secret", store_id = var.secrets_store_id, secret_name = "GREAT_CIRCLE_ORS_API_KEY" },
      ],
      stage == "closed" ? [] : [
        { name = "ROUTING_COORDINATOR", type = "durable_object_namespace", class_name = "RoutingCoordinator" },
      ],
      [
        { name = "ROUTING_ENABLED", type = "plain_text", text = flag },
      ],
    )
  }
}
resource "cloudflare_worker" "routing" {
  account_id = var.account_id
  name       = local.name
  observability = {
    enabled = false
    logs    = { enabled = false }
    traces  = { enabled = false }
  }
  lifecycle {
    ignore_changes  = [subdomain]
    prevent_destroy = true
  }
}
resource "cloudflare_worker_version" "routing" {
  account_id          = var.account_id
  worker_id           = cloudflare_worker.routing.name
  compatibility_date  = "2026-11-19"
  compatibility_flags = ["nodejs_compat"]
  main_module         = "worker.mjs"
  modules             = local.modules
  exports             = local.exports
  bindings            = local.bindings.closed
  lifecycle { create_before_destroy = true }
}
resource "cloudflare_worker_version" "candidate" {
  for_each            = local.candidates
  account_id          = var.account_id
  worker_id           = cloudflare_worker.routing.name
  compatibility_date  = "2026-11-19"
  compatibility_flags = ["nodejs_compat"]
  main_module         = "worker.mjs"
  modules             = local.modules
  exports             = local.exports
  bindings            = local.bindings[each.key]
  lifecycle { create_before_destroy = true }
}
resource "cloudflare_workers_deployment" "routing" {
  account_id  = var.account_id
  script_name = cloudflare_worker.routing.name
  strategy    = "percentage"
  versions    = [{ version_id = cloudflare_worker_version.routing.id, percentage = 100 }]
  lifecycle { create_before_destroy = true }
}
resource "cloudflare_workers_deployment" "release" {
  for_each    = local.releases
  account_id  = var.account_id
  script_name = cloudflare_worker.routing.name
  strategy    = "percentage"
  versions = [{
    version_id = contains(local.candidates, each.key) ? cloudflare_worker_version.candidate[each.key].id : cloudflare_worker_version.routing.id
    percentage = 100
  }]
  lifecycle { create_before_destroy = true }
}
resource "cloudflare_workers_script_subdomain" "routing" {
  account_id       = var.account_id
  script_name      = cloudflare_worker.routing.name
  enabled          = true
  previews_enabled = false
  depends_on       = [cloudflare_workers_deployment.routing]
  lifecycle { prevent_destroy = true }
}
output "loop_url" {
  value = "https://${local.name}.${var.workers_subdomain}.workers.dev/api/loop"
}
