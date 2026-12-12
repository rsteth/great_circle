"""Offline gate checks. Pass Terraform test -json -verbose via --plans for the real mock-plan schema."""
import base64
import copy
import json
from pathlib import Path
import runpy
import sys
import unittest

lib = runpy.run_path(str(Path(__file__).with_name("cloudflare-session.py")))
validate, diagnostics = lib["validated_plan"], lib["diagnostics"]
SHELL, CLOSED, DOMAIN, DEPLOYMENT = [lib[name] for name in ("SHELL", "CLOSED", "DOMAIN", "DEPLOYMENT")]
ACCOUNT, WORKER = lib["ACCOUNT"], lib["WORKER"]
version, deployment = lib["version"], lib["deployment"]
STAGES = lib["STAGES"]
artifact = (lib["ROOT"] / "infra/cloudflare/.build/worker.mjs").read_bytes()


def plan(stage="closed"):
    values = {
        SHELL: {"name": WORKER, "id": "verified-shell"},
        DOMAIN: {"script_name": WORKER, "enabled": True, "previews_enabled": False},
    }
    for step in STAGES[:STAGES.index(stage)+1]:
        if step in lib["FLAGS"]:
            values[version(step)] = {
                "worker_id": WORKER, "compatibility_date":"2026-11-19", "compatibility_flags":["nodejs_compat"],
                "main_module":"worker.mjs", "modules":[{"name":"worker.mjs", "content_type":"application/javascript+module",
                "content_base64":base64.b64encode(artifact).decode()}],
                "exports":{"RoutingCoordinator":{"type":"durable-object","storage":"sqlite"}},
                "bindings":[
                    {"name":"ROUTING_COORDINATOR","type":"durable_object_namespace","class_name":"RoutingCoordinator"},
                    {"name":"ROUTING_ENABLED","type":"plain_text","text":lib["FLAGS"][step]},
                    {"name":"ORS_KEY","type":"secrets_store_secret","store_id":lib["STORE"],"secret_name":lib["LABEL"]},
                ],
            }
            if step != stage:
                values[version(step)]["id"] = step+"-version"
        values[deployment(step)] = {"script_name": WORKER, "strategy":"percentage",
                                    "versions":[{"percentage":100,"version_id":values[version(step)].get("id")}]}
    rows = []
    for address, after in values.items():
        after["account_id"] = ACCOUNT
        create = address in lib["additions"](stage)
        if not create:
            after.setdefault("id", "existing")
        rows.append({"address":address, "provider_name":"registry.terraform.io/cloudflare/cloudflare",
                     "change":{"actions":["create" if create else "no-op"], "before":None if create else copy.deepcopy(after),
                               "after":after, "after_unknown":{"versions":[{"version_id":True}]}}})
    return {"complete":True,"resource_changes":rows,"applyable":True,"output_changes":{"loop_url":{"after":lib["LOOP_URL"]}}}


def change(doc, address):
    return next(row["change"] for row in doc["resource_changes"] if row["address"] == address)


class GateTests(unittest.TestCase):
    def test_redacted_cli_receipts(self):
        verify = runpy.run_path(str(Path(__file__).with_name("verify-cloudflare-hosted.py")))["verify"]
        identity = "12345678-1234-1234-1234-123456789abc"
        worker = {"name":WORKER,"id":"verified-shell"}
        candidate = {**change(plan(),CLOSED)["after"],"id":identity}
        inventory = {"get":worker, "secrets":[{"name":lib["LABEL"],"scopes":["workers"],"comment":"private"}],
                     "versions":[], "deployments":[]}
        def api(path):
            return {"subdomain":"robin-stethem","enabled":True,"previews_enabled":False}
        def get(*args):
            return candidate if args[1:3] == ("versions","get") else inventory[args[1]]
        receipt = verify(get,api,"shell",None)
        self.assertNotIn("private",json.dumps(receipt))
        inventory["versions"] = [candidate]
        inventory["deployments"] = [{"versions":[{"version_id":identity,"percentage":100}]}]
        self.assertEqual(verify(get,api,"closed",identity)["active_version"],identity)
        with self.assertRaises(RuntimeError):
            verify(get,api,"shell",None)
        with self.assertRaises(RuntimeError):
            verify(get,api,"open",identity)
        inventory["deployments"][0]["versions"][0]["percentage"] = 1
        with self.assertRaises(RuntimeError):
            verify(get,api,"closed",identity)

    def test_sequential_additions_only(self):
        for stage in STAGES:
            with self.subTest(stage=stage):
                self.assertEqual(set(validate(plan(stage), stage)), lib["additions"](stage))

    def test_no_bootstrap_or_stage_skip(self):
        for stage in STAGES:
            doc = plan(stage)
            existing = SHELL if stage == "closed" else DEPLOYMENT
            change(doc, existing).update(actions=["create"], before=None)
            with self.subTest(stage=stage), self.assertRaises(RuntimeError):
                validate(doc, stage)

    def test_wrong_identity_or_scope(self):
        for address,key,value in [(SHELL,"name","wrong"),(DOMAIN,"previews_enabled",True),(CLOSED,"account_id","wrong"),
                                  (DEPLOYMENT,"versions",[{"percentage":99}]),(CLOSED,"exports",{}),
                                  (CLOSED,"compatibility_flags",[]),(CLOSED,"worker_id","wrong")]:
            doc = plan()
            change(doc, address)["after"][key] = value
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                validate(doc, "closed")

    def test_unexpected_traffic_or_module(self):
        doc = plan()
        change(doc, CLOSED)["after"]["modules"][0]["content_base64"] = "YWJj"
        with self.assertRaises(RuntimeError):
            validate(doc, "closed")
        doc = plan()
        change(doc, CLOSED)["after"]["bindings"][1]["text"] = "true"
        with self.assertRaises(RuntimeError):
            validate(doc, "closed")
        doc = plan("rollback")
        change(doc, deployment("rollback"))["after"]["versions"][0]["version_id"] = "open-version"
        with self.assertRaises(RuntimeError):
            validate(doc, "rollback")

    def test_imports_drift_replacements_or_unrelated_writes(self):
        for field in ["resource_drift", "deferred_changes"]:
            with self.subTest(field=field), self.assertRaises(RuntimeError):
                validate({**plan(), field: [{}]}, "closed")
        for update in [{"importing":{"id":"unknown"}},{"actions":["delete","create"]},{"actions":["update"]}]:
            doc = plan()
            change(doc,CLOSED).update(update)
            with self.assertRaises(RuntimeError):
                validate(doc, "closed")
        doc = plan()
        doc["resource_changes"].append({"address":"cloudflare_dns_record.unrelated","change":{"actions":["create"]}})
        with self.assertRaises(RuntimeError):
            validate(doc, "closed")

    def test_error_redaction(self):
        auth = diagnostics("POST /workers/workers 403 Forbidden bearer DO_NOT_RETURN")
        self.assertIn("HTTP 403", auth)
        failure = diagnostics('POST /workers/workers/test/versions 400 Bad Request {"code":10021} '
                              'failed to fetch secrets store binding due to authorization error DO_NOT_RETURN')
        self.assertIn("10021 validation", failure)
        self.assertIn("secret binding authorization or scope", failure)
        self.assertNotIn("403", failure)
        self.assertNotIn("DO_NOT_RETURN", failure + auth)


def check_terraform_plans():
    # The mock plans lack pre-existing IDs. Supply the prior stage's synthetic IDs
    # and compare every planned addition to the same guard used in the live runner.
    checked = []
    for line in sys.stdin:
        event = json.loads(line)
        if "test_plan" not in event:
            continue
        stage = STAGES[len(checked)]
        doc = plan(stage)
        actual = event["test_plan"]
        assert {r["address"] for r in actual["resource_changes"]} == {r["address"] for r in doc["resource_changes"]}
        for address in lib["additions"](stage):
            candidate = change(actual, address)
            after = candidate["after"]
            assert after["account_id"] == "a"*32
            after["account_id"] = ACCOUNT
            if "bindings" in after:
                assert after["bindings"][2]["store_id"] == "b"*32
                after["bindings"][2]["store_id"] = lib["STORE"]
            if stage in ("standby","rollback"):
                after["versions"][0]["version_id"] = "closed-version"
            change(doc,address).update(candidate)
        validate(doc, stage)
        checked.append(stage)
    assert tuple(checked) == STAGES
    print("Validated all five offline Terraform release plans against the production release guard.")


if __name__ == "__main__":
    if sys.argv[1:] == ["--plans"]:
        check_terraform_plans()
    else:
        unittest.main()
