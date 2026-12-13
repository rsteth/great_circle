mock_provider "cloudflare" {}

variables {
  account_id        = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  secrets_store_id  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  workers_subdomain = "example-account"
}
run "closed_by_default" {
  command = plan
  assert {
    condition     = cloudflare_worker_version.routing.exports.RoutingCoordinator.storage == "sqlite"
    error_message = "Routing is coordinated by one SQLite-backed object class."
  }
  assert {
    condition     = one([for b in cloudflare_worker_version.routing.bindings : b.text if b.name == "ROUTING_ENABLED"]) == "false"
    error_message = "Do not open ORS calls by default."
  }
  assert {
    condition     = one([for b in cloudflare_worker_version.routing.bindings : b.secret_name if b.name == "ORS_KEY"]) == "GREAT_CIRCLE_ORS_API_KEY"
    error_message = "Only a secret label, never a secret value, belongs in Terraform."
  }
  assert {
    condition     = output.loop_url == "https://great-circle-routing.example-account.workers.dev/api/loop"
    error_message = "The browser endpoint must be the exact dedicated Worker route."
  }
}
run "one_canary" {
  command = plan
  variables { release_stage = "canary" }
  assert {
    condition     = one([for b in cloudflare_worker_version.candidate["canary"].bindings : b.text if b.name == "ROUTING_ENABLED"]) == "canary" && length(cloudflare_worker_version.candidate) == 1 && length(cloudflare_workers_deployment.routing.versions) == 1
    error_message = "Only the capped canary may be added and one active deployment targets it."
  }
}
run "standby" {
  command = plan
  variables { release_stage = "standby" }
  assert {
    condition     = length(cloudflare_worker_version.candidate) == 1 && length(cloudflare_workers_deployment.routing.versions) == 1
    error_message = "Reclose after the canary without replacing any version."
  }
}
run "explicit_open" {
  command = plan
  variables { release_stage = "open" }
  assert {
    condition     = one([for b in cloudflare_worker_version.candidate["open"].bindings : b.text if b.name == "ROUTING_ENABLED"]) == "true" && length(cloudflare_workers_deployment.routing.versions) == 1
    error_message = "Opening the API is explicit."
  }
  assert {
    condition     = cloudflare_workers_script_subdomain.routing.previews_enabled == false
    error_message = "Do not open untracked version preview URLs."
  }
}
run "rollback" {
  command = plan
  variables { release_stage = "rollback" }
  assert {
    condition     = length(cloudflare_worker_version.candidate) == 2 && length(cloudflare_workers_deployment.routing.versions) == 1
    error_message = "Rollback retains both candidates and keeps one deployment pointing at closed routing."
  }
}
