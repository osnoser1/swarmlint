"""Exercise retries without a registry or GitHub credentials."""
import json
import os
from types import SimpleNamespace
from pathlib import Path
import unittest
from unittest.mock import patch

import bootstrap
import release


class TagProtection(unittest.TestCase):
    def test_apply_requires_protection_before_npm(self):
        policy = {"name": "release tags", "target": "tag", "enforcement": "active",
                  "conditions": {"ref_name": {"exclude": [], "include": ["refs/tags/v*"]}},
                  "rules": [{"type": t} for t in ("creation", "deletion", "update")]}
        with patch.object(bootstrap.subprocess, "check_output", side_effect=lambda _: json.dumps(policy)), \
                patch.object(bootstrap, "run_shared") as run:
            args = SimpleNamespace(apply=True)
            with self.assertRaises(bootstrap.shared.Hold) as raised:
                bootstrap.bootstrap(args, ["python3", "shared.py", "--apply"])
            self.assertIn(bootstrap.fix, raised.exception.command)
            policy["conditions"]["ref_name"]["include"].append("refs/tags/tools-v*")
            for changes in ({"rules": []}, {"target": "branch"}, {"enforcement": "disabled"}):
                with patch.dict(policy, changes), self.assertRaises(bootstrap.shared.Hold):
                    bootstrap.bootstrap(args, [])
            run.assert_not_called()
            retry = ["python3", "shared.py", "--apply"]
            bootstrap.bootstrap(args, retry)
            run.assert_called_once_with(args, retry)
            self.assertEqual(retry[-2:], [str(Path(bootstrap.__file__).resolve()), "--apply"])


class Publication(unittest.TestCase):
    def setUp(self):
        self.version = "0.1.0"
        self.batch = [(p["name"], Path(str(i)), f"hash-{i}")
                      for i, p in enumerate([*release.packages[1:], release.packages[0]])]
        self.records = {}
        self.calls = []
        for replacement in (
            patch.dict(os.environ, TOOLS_NPM_PUBLISH="1", GITHUB_EVENT_NAME="push",
                       GITHUB_REPOSITORY="swarm-ax/swarmready", GITHUB_REF="refs/tags/tools-v0.1.0"),
            patch.object(release, "inspect", return_value=self.batch),
            patch.object(release, "view", side_effect=lambda npm, spec: self.records.get(spec)),
            patch.object(release.subprocess, "run", side_effect=self.write),
        ):
            replacement.start()
            self.addCleanup(replacement.stop)

    def write(self, command, check):
        self.assertTrue(check)
        self.assertEqual(command[:2], ["npm", "publish"])
        self.assertIn("--provenance", command)
        name, _, digest = self.batch[int(command[2])]
        self.calls.append(name)
        self.records[name + "@" + self.version] = {
            "version": self.version, "dist-tags": {"latest": self.version},
            "dist": {"integrity": digest, "attestations": {
                "provenance": {"predicateType": "https://slsa.dev/provenance/v1"}}},
        }

    def test_resume_then_skip(self):
        release.publish(self.version)
        self.assertEqual(self.calls, [p["name"] for p in release.packages[1:] + release.packages[:1]])
        self.calls.clear()
        self.records.pop(self.batch[-1][0] + "@" + self.version)
        release.publish(self.version)
        release.publish(self.version)
        self.assertEqual(self.calls, [release.packages[0]["name"]])

    def test_preflight_rejects_conflicts_before_writing(self):
        release.publish(self.version)
        self.calls.clear()
        self.records.pop(self.batch[0][0] + "@" + self.version)
        last = self.records[self.batch[-1][0] + "@" + self.version]
        for field in ("integrity", "attestations"):
            with patch.dict(last["dist"], {field: None}), self.assertRaises(ValueError):
                release.publish(self.version)
        self.assertEqual(self.calls, [])

    def test_npm_12_singleton_list(self):
        release.publish(self.version)
        self.calls.clear()
        self.records = {spec: [record] for spec, record in self.records.items()}
        release.publish(self.version)
        with patch.object(release, "view", return_value=[{}, {}]), self.assertRaises(ValueError):
            release.publish(self.version)
        self.assertEqual(self.calls, [])

    def test_default_off(self):
        del os.environ["TOOLS_NPM_PUBLISH"]
        with self.assertRaises(ValueError):
            release.publish(self.version)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
