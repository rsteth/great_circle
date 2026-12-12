terraform {
  required_version = ">= 1.13, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.29.0"
    }
  }
  backend "s3" {
    region                      = "auto"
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
variable "routing_enabled" {
  type    = bool
  default = false
}
locals {
  name = "great-circle-routing"
}
resource "cloudflare_worker" "routing" {
  account_id = var.account_id
  name       = local.name
  observability = {
    enabled = false
    logs    = { enabled = false }
    traces  = { enabled = false }
  }
  lifecycle { ignore_changes = [subdomain] }
}
resource "cloudflare_worker_version" "routing" {
  account_id          = var.account_id
  worker_id           = cloudflare_worker.routing.name
  compatibility_date  = "2026-11-19"
  compatibility_flags = ["nodejs_compat"]
  main_module         = "worker.mjs"
  modules             = [{ name = "worker.mjs", content_type = "application/javascript+module", content_base64 = filebase64("${path.module}/.build/worker.mjs") }]
  exports             = { RoutingCoordinator = { type = "durable-object", storage = "sqlite" } }
  bindings = [
    { name = "ROUTING_COORDINATOR", type = "durable_object_namespace", class_name = "RoutingCoordinator" },
    { name = "ROUTING_ENABLED", type = "plain_text", text = tostring(var.routing_enabled) },
    { name = "ORS_KEY", type = "secrets_store_secret", store_id = var.secrets_store_id, secret_name = "GREAT_CIRCLE_ORS_API_KEY" },
  ]
  lifecycle { create_before_destroy = true }
}
resource "cloudflare_workers_deployment" "routing" {
  account_id  = var.account_id
  script_name = cloudflare_worker.routing.name
  strategy    = "percentage"
  versions    = [{ version_id = cloudflare_worker_version.routing.id, percentage = 100 }]
}
resource "cloudflare_workers_script_subdomain" "routing" {
  account_id       = var.account_id
  script_name      = cloudflare_worker.routing.name
  enabled          = true
  previews_enabled = false
  depends_on       = [cloudflare_workers_deployment.routing]
}
output "loop_url" {
  value = "https://${local.name}.${var.workers_subdomain}.workers.dev/api/loop"
}
