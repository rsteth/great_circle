"""Read-only, filtered Cloudflare checks. Run through the protected session only."""
import argparse
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile

release = runpy.run_path(str(Path(__file__).with_name("cloudflare-session.py")))
ACCOUNT, STORE, WORKER, LABEL = [release[key] for key in ("ACCOUNT", "STORE", "WORKER", "LABEL")]
require = release["require"]


def verify(get, api, stage, expected):
    worker = get("workers", "get", WORKER)
    require(worker["name"] == WORKER and worker["id"], "Worker identity mismatch.")
    account = api("/workers/subdomain")
    require(account["subdomain"] == "robin-stethem", "Wrong workers.dev account.")
    secrets = get("secrets-store","secrets","list","--store-id",STORE,"--search",LABEL,"--scopes","workers")
    scoped = [item for item in secrets if item["name"] == LABEL and "workers" in item["scopes"]]
    require(len(scoped) == 1, "Missing or ambiguous Workers secret label.")
    versions = get("workers","versions","list","--worker",WORKER)
    deployments = get("workers","deployments","list","--worker",WORKER)
    if isinstance(deployments, dict):
        deployments = deployments["deployments"]
    require(isinstance(versions,list) and isinstance(deployments,list), "Unexpected inventory response.")
    receipt = {"worker":WORKER, "worker_fingerprint":hashlib.sha256(worker["id"].encode()).hexdigest(),
               "label":LABEL, "stage":stage, "versions_seen":len(versions), "deployments_seen":len(deployments)}
    if stage == "shell":
        require(not versions and not deployments and not expected, "Shell is no longer empty. Inspect before planning.")
        return receipt
    require(expected and re.fullmatch("[a-f0-9-]{32,36}",expected), "Expected full Terraform version ID.")
    require(deployments and len(deployments[0]["versions"]) == 1, "Missing deployment or split traffic.")
    active = deployments[0]["versions"][0]
    require(active["version_id"] == expected and active["percentage"] == 100
            and any(v["id"] == expected for v in versions), "Active version mismatch.")
    version = get("workers","versions","get",expected,"--worker",WORKER,"--include","modules")
    require(version["id"] == expected and version["compatibility_date"] == "2026-11-19"
            and "nodejs_compat" in version["compatibility_flags"] and version["main_module"] == "worker.mjs",
            "Unexpected version metadata.")
    module, = version["modules"]
    digest = hashlib.sha256(base64.b64decode(module["content_base64"], validate=True)).hexdigest()
    require(module["name"] == "worker.mjs" and digest == release["SHA256"], "Uploaded code differs from release.")
    bindings = {entry["name"]:entry for entry in version["bindings"]}
    require(set(bindings) == {"ROUTING_COORDINATOR","ROUTING_ENABLED","ORS_KEY"} and len(version["bindings"]) == 3
            and bindings["ROUTING_COORDINATOR"]["class_name"] == "RoutingCoordinator"
            and bindings["ORS_KEY"]["type"] == "secrets_store_secret" and bindings["ORS_KEY"]["store_id"] == STORE
            and bindings["ORS_KEY"]["secret_name"] == LABEL
            and bindings["ROUTING_ENABLED"]["text"] == release["FLAGS"].get(stage, "false"),
            "Hosted bindings differ from release.")
    export = version["exports"]["RoutingCoordinator"]
    require(export["type"] == "durable-object" and export["storage"] == "sqlite", "Missing SQLite export.")
    domain = api(f"/workers/scripts/{WORKER}/subdomain")
    require(domain["enabled"] is True and domain["previews_enabled"] is False, "Unexpected subdomain settings.")
    return {**receipt, "active_version":expected, "percentage":100, "artifact_sha256":digest}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("shell", *release["STAGES"]))
    parser.add_argument("--version")
    parser.add_argument("--cf", required=True, type=Path)
    args = parser.parse_args()
    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    require(token, "Protected Cloudflare environment required.")
    cf = str(args.cf.resolve(strict=True))
    with tempfile.TemporaryDirectory(prefix="great-circle-check-") as directory:
        env = {"PATH":os.environ["PATH"],"HOME":directory,"CI":"1","CF_SEND_TELEMETRY":"false",
               "WRANGLER_SEND_METRICS":"false","CLOUDFLARE_ACCOUNT_ID":ACCOUNT,"CLOUDFLARE_API_TOKEN":token}
        def get(*args):
            result = subprocess.run([cf,*args],capture_output=True,text=True,env=env,cwd=directory,timeout=40)
            if result.returncode:
                raise RuntimeError(f"cf {args[0]} {args[1]} failed: " + release["diagnostics"](result.stderr))
            return json.loads(result.stdout)

        def api(path):
            # These two GET operations are absent from cf 1.0.0. Never follow redirects.
            connection = http.client.HTTPSConnection("api.cloudflare.com",timeout=15)
            try:
                connection.request("GET", f"/client/v4/accounts/{ACCOUNT}"+path,headers={"Authorization":"Bearer "+token})
                response = connection.getresponse()
                require(response.status == 200, f"Subdomain metadata failed with HTTP {response.status}.")
                data = json.load(response)
                require(data.get("success"), "Subdomain metadata unavailable.")
                return data["result"]
            finally:
                connection.close()
        print(json.dumps(verify(get,api,args.stage,args.version)))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
    except Exception:
        raise SystemExit("Unexpected or incomplete metadata. Inspect the operation before continuing.") from None
