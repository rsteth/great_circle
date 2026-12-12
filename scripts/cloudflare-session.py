#!/usr/bin/env python3
"""One-hour, owner-local credential handoff for the Great Circle routing release."""
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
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
ALLOWED = {"cloudflare_worker.routing", "cloudflare_worker_version.routing",
           "cloudflare_workers_deployment.routing", "cloudflare_workers_script_subdomain.routing"}


def validated_plan(doc, mode):
    if doc.get("errored") or not doc.get("complete", True) or doc.get("resource_drift") or doc.get("deferred_changes"):
        raise RuntimeError("Plan is incomplete or has drift; no writes.")
    changes = {}
    for row in doc.get("resource_changes", []):
        change = row["change"]
        if change.get("importing") or row.get("previous_address"):
            raise RuntimeError("Unexpected state import or move; no writes.")
        if change["actions"] != ["no-op"]:
            changes[row["address"]] = change["actions"]
    if not changes:
        return changes
    if mode == "closed":
        wanted = {address: ["create"] for address in ALLOWED}
        # Only resume the known partial state where the isolated empty Worker
        # exists and all three downstream resources still need creation.
        partial = {k: v for k, v in wanted.items() if k != "cloudflare_worker.routing"}
        existing = [row for row in doc.get("resource_changes", [])
                    if row["address"] == "cloudflare_worker.routing"
                    and row["change"]["actions"] == ["no-op"]
                    and row["change"]["before"].get("name") == "great-circle-routing"
                    and row["change"]["before"].get("account_id") == ACCOUNT
                    and row["change"]["before"].get("id")]
        if changes != wanted and not (changes == partial and len(existing) == 1):
            raise RuntimeError("Closed plan does not match either verified isolated bootstrap state.")
    elif (set(changes) != {"cloudflare_worker_version.routing", "cloudflare_workers_deployment.routing"}
          or changes["cloudflare_worker_version.routing"] != ["create", "delete"]
          or changes["cloudflare_workers_deployment.routing"] not in (["update"], ["create", "delete"], ["delete", "create"])):
        raise RuntimeError("Opening would change more than the routing version and deployment.")
    if not doc.get("applyable"):
        raise RuntimeError("Plan is not applyable; no writes.")
    return changes


def secret(prompt, pattern):
    value = getpass.getpass(prompt).strip()
    if not re.fullmatch(pattern, value):
        raise SystemExit("Input format not recognized. No credentials were saved.")
    return value


def start(tf, credentials_from_env=False):
    if SOCK.exists():
        raise SystemExit("A routing session already exists. Inspect it; do not open another.")
    os.umask(0o077)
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
    base = {k: v for k, v in os.environ.items() if not k.startswith(("AWS_", "TF_", "CLOUDFLARE_"))}
    env = dict(base, CLOUDFLARE_API_TOKEN=account_token, AWS_ACCESS_KEY_ID=r2_id,
               AWS_SECRET_ACCESS_KEY=r2_secret, AWS_EC2_METADATA_DISABLED="true", TF_IN_AUTOMATION="1")
    if r2_session:
        env["AWS_SESSION_TOKEN"] = r2_session
    del account_token, r2_id, r2_secret, r2_session
    tf = str(Path(tf).resolve())
    artifact = ROOT / "infra/cloudflare/.build/worker.mjs"
    digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="great-circle-terraform-") as scratch, socket.socket(socket.AF_UNIX) as endpoint:
        scratch = Path(scratch)
        env["TF_DATA_DIR"] = str(scratch / "tfdata")
        def run(args, success=(0,), timeout=180):
            p = subprocess.run([tf, f"-chdir={ROOT / 'infra/cloudflare'}", *args], env=env,
                               capture_output=True, text=True, timeout=timeout)
            if p.returncode not in success:
                labels = {"AccessDenied": "credential scope rejected", "403": "provider HTTP 403",
                          "401": "provider HTTP 401", "state lock": "could not acquire state lock"}
                hints = sorted({name for pattern, name in labels.items() if pattern.lower() in p.stderr.lower()})
                # Don't return provider text or logs: they may contain headers or
                # values. Only return known resource names, phases and status codes.
                steps = sorted(address for address in ALLOWED
                               if re.search(r"(?m)^" + re.escape(address) + r": (?:Creating|Modifying)", p.stdout))
                if steps:
                    hints.append("started: " + ", ".join(steps))
                if "/workers/workers" in p.stderr:
                    hints.append("Workers API")
                    codes = sorted(set(re.findall(r'(?i)(?:\bcode\s*:\s*|"code"\s*:\s*)([1-9][0-9]{3,5})\b', p.stderr)))
                    if codes:
                        hints.append("Cloudflare error codes: " + ", ".join(codes))
                elif "r2.cloudflarestorage.com" in p.stderr or "operation error S3:" in p.stderr:
                    hints.append("R2 state backend")
                if re.search(r"(?i)exceeded the maximum number of workers|worker limit", p.stderr):
                    hints.append("Worker count limit")
                if re.search(r"(?i)authentication error|not authorized|permission denied", p.stderr):
                    hints.append("provider authorization denial")
                raise RuntimeError(f"Terraform {args[0]} failed: " + (", ".join(hints) or "see protected provider diagnostics separately"))
            return p.stdout
        try:
            run(["init", "-input=false", "-no-color", f"-backend-config=bucket={BUCKET}", f"-backend-config=key={KEY}",
                 f"-backend-config=endpoints={{s3=\"https://{ACCOUNT}.r2.cloudflarestorage.com\"}}"])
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
                        elif re.fullmatch(r"(review|apply)-(closed|open)", command):
                            action, mode = command.split("-")
                            if hashlib.sha256(artifact.read_bytes()).hexdigest() != digest:
                                raise RuntimeError("Artifact changed; no writes.")
                            path = scratch / f"{mode}.tfplan"
                            if action == "review":
                                approved_plans.pop(mode, None)
                                run(["plan", "-input=false", "-no-color", "-lock-timeout=30s", "-detailed-exitcode",
                                     f"-out={path}", f"-var=account_id={ACCOUNT}", f"-var=secrets_store_id={STORE}",
                                     "-var=workers_subdomain=robin-stethem", f"-var=routing_enabled={str(mode == 'open').lower()}"], (0, 2))
                                changes = validated_plan(json.loads(run(["show", "-json", str(path)])), mode)
                                approved_plans[mode] = (hashlib.sha256(path.read_bytes()).hexdigest(), changes)
                                out = {"mode":mode, "changes":changes, "secret_label":"GREAT_CIRCLE_ORS_API_KEY", "applied":False}
                            else:
                                receipt, changes = approved_plans.pop(mode, (None, None))
                                if not receipt or receipt != hashlib.sha256(path.read_bytes()).hexdigest():
                                    raise RuntimeError("A matching reviewed plan is required.")
                                if changes:
                                    run(["apply", "-input=false", "-lock-timeout=30s", "-no-color", str(path)])
                                out = {"mode":mode, "applied":bool(changes), "changes":changes,
                                       "loop_url":"https://great-circle-routing.robin-stethem.workers.dev/api/loop"}
                        else:
                            raise RuntimeError("Unsupported operation")
                    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
                        out = {"error":str(e), "applied":"not confirmed; inspect first" if command.startswith("apply-") else False}
                    conn.sendall((json.dumps(out)+"\n").encode())
                    if command == "stop":
                        break
        finally:
            SOCK.unlink(missing_ok=True)
            env.clear()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in {"start", "start-env"}:
        start(sys.argv[2], credentials_from_env=sys.argv[1] == "start-env")
    elif len(sys.argv) == 2 and re.fullmatch(r"status|stop|(review|apply)-(closed|open)", sys.argv[1]):
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(230)
            client.connect(str(SOCK))
            client.sendall((sys.argv[1]+"\n").encode())
            client.shutdown(socket.SHUT_WR)
            with client.makefile() as reply:
                print(reply.readline().strip())
    else:
        raise SystemExit("Use start /absolute/path/to/terraform, status, review-closed, review-open, or stop.")
