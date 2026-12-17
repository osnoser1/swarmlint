"""Exercise retries without a registry or GitHub credentials."""
import os
from pathlib import Path
import unittest
from unittest.mock import patch

import release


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

    def test_default_off(self):
        del os.environ["TOOLS_NPM_PUBLISH"]
        with self.assertRaises(ValueError):
            release.publish(self.version)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
