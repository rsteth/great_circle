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
run "explicit_open" {
  command = plan
  variables { routing_enabled = true }
  assert {
    condition     = one([for b in cloudflare_worker_version.routing.bindings : b.text if b.name == "ROUTING_ENABLED"]) == "true"
    error_message = "Opening the API is explicit."
  }
  assert {
    condition     = cloudflare_workers_script_subdomain.routing.previews_enabled == false
    error_message = "Do not open untracked version preview URLs."
  }
}
