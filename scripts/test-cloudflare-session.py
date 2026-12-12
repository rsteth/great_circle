"""Exact deploy gate tests; no remote access and no credentials."""
import copy
from pathlib import Path
import runpy
import unittest

lib = runpy.run_path(str(Path(__file__).with_name("cloudflare-session.py")))
validate, allowed = lib["validated_plan"], lib["ALLOWED"]
worker = "cloudflare_worker.routing"
known = {"id": "isolated-example", "account_id": lib["ACCOUNT"], "name": "great-circle-routing"}

def plan(existing=None):
    rows = []
    for address in sorted(allowed):
        before = existing if address == worker else None
        rows.append({"address": address, "change": {"actions": ["no-op" if before else "create"], "before": before}})
    return {"resource_changes": rows, "applyable": True}

class GateTests(unittest.TestCase):
    def test_new_and_known_partial_pass(self):
        self.assertEqual(set(validate(plan(), "closed")), allowed)
        self.assertEqual(set(validate(plan(known), "closed")), allowed - {worker})

    def test_wrong_identity_stops(self):
        for key in known:
            candidate = {**known, key: "" if key == "id" else "unexpected"}
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                validate(plan(candidate), "closed")

    def test_imports_and_resource_drift_stop(self):
        base = plan(known)
        for field in ["resource_drift", "deferred_changes"]:
            with self.subTest(field=field), self.assertRaises(RuntimeError):
                validate({**base, field: [{}]}, "closed")
        modified = copy.deepcopy(base)
        modified["resource_changes"][0]["change"]["importing"] = {"id": "unexpected"}
        with self.assertRaises(RuntimeError):
            validate(modified, "closed")

    def test_unrelated_write_stops(self):
        base = plan(known)
        base["resource_changes"].append({"address": "cloudflare_dns_record.unrelated", "change": {"actions": ["update"]}})
        with self.assertRaises(RuntimeError):
            validate(base, "closed")

if __name__ == "__main__":
    unittest.main()
