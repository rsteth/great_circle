#!/usr/bin/env python3
"""One-hour, owner-local credential handoff for the Great Circle routing release."""
import base64
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
SOCK = Path(tempfile.gettempdir()) / f"great-circle-cloudflare-{os.getuid()}.sock"
ACCOUNT = "60612f83cd866effa469e3c2ca77acf0"
STORE = "da61f9ea81714425bf353a71b5ac8630"
BUCKET = "market-river-tf-state"
KEY = "great-circle/routing/terraform.tfstate"
WORKER = "great-circle-routing"
LOOP_URL = "https://great-circle-routing.robin-stethem.workers.dev/api/loop"
LABEL = "GREAT_CIRCLE_ORS_API_KEY"
SHA256 = "b0e59c8df86732ddeb2d3d3e26175135e7ca1e7e5910628bf516a23ac38aaebb"
SHELL = "cloudflare_worker.routing"
CLOSED = "cloudflare_worker_version.routing"
DEPLOYMENT = "cloudflare_workers_deployment.routing"
DOMAIN = "cloudflare_workers_script_subdomain.routing"
STAGES = ("closed", "canary", "standby", "open", "rollback")
FLAGS = {"closed": "false", "canary": "canary", "open": "true"}
COMMAND = r"(review|apply)-(closed|canary|standby|open|rollback)"


def version(stage):
    return f'cloudflare_worker_version.candidate["{stage}"]' if stage in ("canary", "open") else CLOSED


def deployment(stage):
    return DEPLOYMENT if stage == "closed" else f'cloudflare_workers_deployment.release["{stage}"]'


def additions(stage):
    if stage == "closed":
        return {CLOSED, DEPLOYMENT, DOMAIN}
    return {deployment(stage)} | ({version(stage)} if stage in FLAGS else set())


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def compact(value):
    return {k: v for k, v in value.items() if v is not None}


def validate_version(value, stage):
    require(value["worker_id"] == WORKER and value["compatibility_date"] == "2026-11-19"
            and value["compatibility_flags"] == ["nodejs_compat"] and value["main_module"] == "worker.mjs",
            "Unexpected version target or runtime.")
    module, = value["modules"]
    require(module["name"] == "worker.mjs" and module["content_type"] == "application/javascript+module"
            and hashlib.sha256(base64.b64decode(module["content_base64"], validate=True)).hexdigest() == SHA256,
            "Unexpected module content.")
    require(list(value["exports"]) == ["RoutingCoordinator"]
            and compact(value["exports"]["RoutingCoordinator"]) == {"type":"durable-object","storage":"sqlite"},
            "Unexpected Durable Object export.")
    wanted = [
        {"name":"ROUTING_COORDINATOR","type":"durable_object_namespace","class_name":"RoutingCoordinator"},
        {"name":"ROUTING_ENABLED","type":"plain_text","text":FLAGS[stage]},
        {"name":"ORS_KEY","type":"secrets_store_secret","store_id":STORE,"secret_name":LABEL},
    ]
    require([compact(binding) for binding in value["bindings"]] == wanted, "Unexpected version bindings.")


def validated_plan(doc, mode):
    require(mode in STAGES and doc.get("complete") is True and not doc.get("errored")
            and not doc.get("resource_drift") and not doc.get("deferred_changes"),
            "Plan is incomplete or has drift.")
    stages = STAGES[:STAGES.index(mode)+1]
    allowed = {SHELL}.union(*(additions(stage) for stage in stages))
    rows = doc["resource_changes"]
    by_address = {row["address"]: row["change"] for row in rows}
    require(len(rows) == len(allowed) and set(by_address) == allowed, "Unexpected resource set.")
    require(set(doc["output_changes"]) == {"loop_url"} and doc["output_changes"]["loop_url"]["after"] == LOOP_URL,
            "Unexpected Terraform output.")
    changes = {}
    for row in rows:
        change, address = row["change"], row["address"]
        require(not change.get("importing") and not row.get("previous_address") and not row.get("deposed")
                and row["provider_name"] == "registry.terraform.io/cloudflare/cloudflare"
                and change["after"]["account_id"] == ACCOUNT, "Unexpected import, move, provider or account.")
        if change["actions"] != ["no-op"]:
            require(change["actions"] == ["create"] and change.get("before") is None, "Non-additive plan.")
            changes[address] = change["actions"]
        else:
            require(change["before"].get("id") and change["before"]["account_id"] == ACCOUNT, "Unknown existing resource.")
    require(not changes or (doc.get("applyable") and set(changes) == additions(mode)),
            "Incomplete release or skipped stage.")
    worker = by_address[SHELL]
    require(worker["actions"] == ["no-op"] and worker["before"]["name"] == WORKER and worker["after"]["name"] == WORKER,
            "Expected the existing Worker shell.")
    domain = by_address[DOMAIN]["after"]
    require(domain["script_name"] == WORKER and domain["enabled"] is True and domain["previews_enabled"] is False,
            "Unexpected workers.dev settings.")
    for stage in stages:
        candidate = by_address[version(stage)]["after"]
        if version(stage) in changes:
            validate_version(candidate, stage)
        else:
            require(candidate["worker_id"] == WORKER and candidate.get("id"), "Unexpected retained version.")
        target = by_address[deployment(stage)]["after"]
        traffic, = target["versions"]
        require(target["script_name"] == WORKER and target["strategy"] == "percentage" and traffic["percentage"] == 100
                and traffic.get("version_id") == candidate.get("id"), "Unexpected deployment or traffic split.")
        if deployment(stage) in changes and version(stage) in changes:
            require(by_address[deployment(stage)]["after_unknown"]["versions"][0].get("version_id") is True,
                    "Deployment must reference the new version.")
    return changes


def diagnostics(stderr, stdout=""):
    # Return fixed labels and recognized numeric codes only, never provider text,
    # URLs, request/response bodies, secret values, headers or source snippets.
    message = " ".join(stderr.split())
    labels = {
        r"\b(?:HTTP|status(?: code)?|StatusCode)[: /]*(?:[1-3]\.\d )?403\b|\b403 Forbidden\b": "HTTP 403",
        r"\b(?:HTTP|status(?: code)?|StatusCode)[: /]*(?:[1-3]\.\d )?401\b|\b401 Unauthorized\b": "HTTP 401",
        r"\b400 Bad Request\b|\bHTTP 400\b": "HTTP 400",
        r"AccessDenied|permission denied|not authorized|authentication error": "authorization denied",
        r"state lock": "state lock failure",
        r"/workers/workers/[^ /]+/versions": "Workers version API",
        r"/workers/scripts/[^ /]+/deployments": "Workers deployment API",
        r"r2\.cloudflarestorage\.com|operation error S3:": "Cloudflare R2",
        r"\b10021\b": "10021 validation",
        r"failed to fetch secrets store binding due to authorization error": "secret binding authorization or scope",
        r"secrets?[_ ]store": "Secrets Store",
        r"durable.object|RoutingCoordinator": "Durable Object",
        r"does not export|not exported|missing export": "missing export",
        r"no such module|module not found|cannot find module": "missing module",
        r"startup|global scope|top.level": "startup",
        r"\b(?:TypeError|SyntaxError|ReferenceError)\b": "JavaScript exception",
        r"\b(?:migrations?|reconciliation)\b": "export reconciliation",
        r"worker limit|maximum number of workers": "Worker limit",
    }
    hints = [label for pattern, label in labels.items() if re.search(pattern, message, re.I)]
    for address in {SHELL}.union(*(additions(stage) for stage in STAGES)):
        if re.search(r"(?m)^" + re.escape(address) + r": Creating", stdout):
            hints.append("started " + address)
    if "/workers/workers" in message and "Workers version API" not in hints:
        hints.append("Workers API")
    for code in re.findall(r'(?i)(?:"?code"?\s*:\s*|\[code:\s*)([1-9][0-9]{3,5})\b', message):
        hints.append("code " + code)
    return ", ".join(sorted(set(hints))) or "unclassified provider error"


def secret(prompt, pattern):
    value = getpass.getpass(prompt).strip()
    if not re.fullmatch(pattern, value):
        raise SystemExit("Input format not recognized. No credentials were saved.")
    return value


def start(tf, credentials_from_env=False):
    if SOCK.exists():
        raise SystemExit("A routing session already exists. Inspect it; do not open another.")
    os.umask(0o077)
    allowed_stage = os.environ.get("GREAT_CIRCLE_STAGE", "closed")
    shell_fingerprint = os.environ.get("GREAT_CIRCLE_WORKER_FINGERPRINT", "")
    if allowed_stage not in STAGES:
        raise SystemExit("Unknown release stage.")
    def read(prompt, pattern, name):
        if not credentials_from_env:
            return secret(prompt, pattern)
        value = os.environ.pop(name, "")
        if not re.fullmatch(pattern, value):
            raise SystemExit(f"Missing or malformed protected credential: {name}.")
        return value
    account_token = read("Cloudflare Workers Scripts Edit token (hidden): ", r"[A-Za-z0-9_-]{20,180}", "CLOUDFLARE_API_TOKEN")
    r2_id = read("R2 state bucket Access Key ID (hidden): ", r"[a-fA-F0-9]{32}", "AWS_ACCESS_KEY_ID")
    r2_secret = read("R2 state bucket Secret Access Key (hidden): ", r"[a-fA-F0-9]{64}", "AWS_SECRET_ACCESS_KEY")
    # R2 temporary credentials also require their S3 session token.
    r2_session = os.environ.pop("AWS_SESSION_TOKEN", "") if credentials_from_env else ""
    base = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
    base.update(AWS_CONFIG_FILE=os.devnull, AWS_SHARED_CREDENTIALS_FILE=os.devnull,
                CHECKPOINT_DISABLE="1", TF_INPUT="0")
    env = dict(base, CLOUDFLARE_API_TOKEN=account_token, AWS_ACCESS_KEY_ID=r2_id,
               AWS_SECRET_ACCESS_KEY=r2_secret, AWS_EC2_METADATA_DISABLED="true", TF_IN_AUTOMATION="1")
    if r2_session:
        env["AWS_SESSION_TOKEN"] = r2_session
    del account_token, r2_id, r2_secret, r2_session
    tf = str(Path(tf).resolve())
    artifact = ROOT / "infra/cloudflare/.build/worker.mjs"
    digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
    if digest != SHA256:
        raise SystemExit("Worker differs from the pinned release build.")
    with tempfile.TemporaryDirectory(prefix="great-circle-terraform-") as scratch, socket.socket(socket.AF_UNIX) as endpoint:
        scratch = Path(scratch)
        # Ignore local overrides and keep sensitive plans and any recovery files out of Git.
        module = scratch / "module"
        (module / ".build").mkdir(parents=True)
        for filename in ("main.tf", ".terraform.lock.hcl", ".build/worker.mjs"):
            shutil.copyfile(ROOT / "infra/cloudflare" / filename, module / filename)
        env["TF_DATA_DIR"] = str(scratch / "tfdata")
        def run(args, success=(0,), timeout=180):
            p = subprocess.run([tf, f"-chdir={module}", *args], env=env,
                               capture_output=True, text=True, timeout=timeout)
            if p.returncode not in success:
                raise RuntimeError(f"Terraform {args[0]} failed: " + diagnostics(p.stderr, p.stdout))
            return p.stdout
        try:
            run(["init", "-input=false", "-no-color", "-lockfile=readonly"])
        except RuntimeError as e:
            raise SystemExit(str(e))
        endpoint.bind(str(SOCK))
        endpoint.listen()
        endpoint.settimeout(2)
        deadline = time.monotonic() + 3600
        approved_plans = {}
        print("Great Circle Cloudflare session ready for one hour. No resources have been changed.", flush=True)
        try:
            while time.monotonic() < deadline:
                try:
                    conn, _ = endpoint.accept()
                except TimeoutError:
                    continue
                with conn:
                    conn.settimeout(2)
                    command = conn.recv(80).decode("ascii", errors="ignore").strip()
                    try:
                        if command == "status":
                            out = {"active": True, "seconds_left": int(max(0, deadline-time.monotonic())), "artifact_sha256": digest}
                        elif command == "stop":
                            out = {"stopped": True}
                        elif re.fullmatch(COMMAND, command):
                            action, mode = command.split("-")
                            require(mode == allowed_stage, "Stage outside this session.")
                            if hashlib.sha256(artifact.read_bytes()).hexdigest() != digest:
                                raise RuntimeError("Artifact changed; no writes.")
                            path = scratch / f"{mode}.tfplan"
                            if action == "review":
                                approved_plans.clear()
                                run(["plan", "-input=false", "-no-color", "-lock-timeout=30s", "-detailed-exitcode",
                                     f"-out={path}", f"-var=account_id={ACCOUNT}", f"-var=secrets_store_id={STORE}",
                                     "-var=workers_subdomain=robin-stethem", f"-var=release_stage={mode}"], (0, 2))
                                plan = json.loads(run(["show", "-json", str(path)]))
                                changes = validated_plan(plan, mode)
                                worker_id = next(row["change"]["before"]["id"] for row in plan["resource_changes"] if row["address"] == SHELL)
                                fingerprint = hashlib.sha256(worker_id.encode()).hexdigest()
                                approved_plans[mode] = (hashlib.sha256(path.read_bytes()).hexdigest(), changes, fingerprint)
                                out = {"mode":mode, "changes":changes, "secret_label":LABEL, "applied":False,
                                       "worker_fingerprint":fingerprint,
                                       "artifact_sha256":digest, "plan_sha256":approved_plans[mode][0]}
                            else:
                                receipt, changes, fingerprint = approved_plans.pop(mode, (None, None, None))
                                require(fingerprint and fingerprint == shell_fingerprint, "Missing or mismatched cf Worker fingerprint.")
                                if not receipt or receipt != hashlib.sha256(path.read_bytes()).hexdigest():
                                    raise RuntimeError("A matching reviewed plan is required.")
                                if changes:
                                    run(["apply", "-input=false", "-lock-timeout=30s", "-no-color", str(path)])
                                resources = json.loads(run(["show","-json"]))["values"]["root_module"]["resources"]
                                expected = next((r["values"]["id"] for r in resources if r["address"] == version(mode)), "")
                                require(re.fullmatch("[a-f0-9-]{32,36}", expected), "Missing version ID. Inspect deployment.")
                                out = {"mode":mode, "applied":bool(changes), "changes":changes, "expected_version":expected,
                                       "loop_url":LOOP_URL, "artifact_sha256":digest, "plan_sha256":receipt}
                        else:
                            raise RuntimeError("Unsupported operation")
                    except (RuntimeError, OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError, IndexError) as e:
                        approved_plans.clear()
                        out = {"error":str(e) if isinstance(e, RuntimeError) else "Invalid response or interrupted operation", "applied":"not confirmed; inspect first" if command.startswith("apply-") else False}
                    conn.sendall((json.dumps(out)+"\n").encode())
                    if command == "stop":
                        break
        finally:
            SOCK.unlink(missing_ok=True)
            env.clear()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in {"start", "start-env"}:
        start(sys.argv[2], credentials_from_env=sys.argv[1] == "start-env")
    elif len(sys.argv) == 2 and re.fullmatch(r"status|stop|" + COMMAND, sys.argv[1]):
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(230)
            client.connect(str(SOCK))
            client.sendall((sys.argv[1]+"\n").encode())
            client.shutdown(socket.SHUT_WR)
            with client.makefile() as reply:
                print(reply.readline().strip())
    else:
        raise SystemExit("Use start /absolute/path/to/terraform, status, review-closed, review-open, or stop.")
