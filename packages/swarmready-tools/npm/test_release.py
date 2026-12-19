"""Exercise retries without a registry or GitHub credentials."""
import contextlib
import io
import json
import os
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from pathlib import Path
import unittest
from unittest.mock import patch

from tools import npm_publish

import bootstrap
import release


class Rehearsal(unittest.TestCase):
    def select_version(self, event, ref, cwd, ref_type="tag"):
        output = Path(cwd) / "output"
        output.unlink(missing_ok=True)
        subprocess.run(
            ["bash", "-e", str(release.root / "version.sh")],
            cwd=cwd, env={**os.environ, "GITHUB_EVENT_NAME": event, "GITHUB_REF_TYPE": ref_type,
                          "GITHUB_REF_NAME": ref, "GITHUB_OUTPUT": str(output)},
            check=True, capture_output=True, text=True,
        )
        return output.read_text().removeprefix("version=").strip()

    def test_untagged_events(self):
        with TemporaryDirectory() as cwd:
            for event in ("pull_request", "merge_group", "workflow_dispatch"):
                with self.subTest(event=event):
                    self.assertEqual(self.select_version(event, "main", cwd), "999999.0.0")
            self.assertEqual(self.select_version("push", "main", cwd, ref_type="branch"), "999999.0.0")

    def test_real_tag_preserves_version_and_requires_main_ancestry(self):
        with TemporaryDirectory() as cwd:
            def git(*args):
                subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)

            git("init", "--quiet")
            git("-c", "user.name=Test", "-c", "user.email=test",
                "commit", "--allow-empty", "--no-gpg-sign", "-m", "Test")
            with self.assertRaises(subprocess.CalledProcessError):
                self.select_version("push", "tools-v0.1.0", cwd)
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            self.assertEqual(self.select_version("push", "tools-v0.1.0", cwd), "0.1.0")
            self.assertEqual(self.select_version("push", "tools-v999998.0.0", cwd), "999998.0.0")
            for tag in ("tools-v0.0.0", "tools-v0.1.0-preview", "tools-v999999.0.0",
                        "tools-v999999.1.0", "tools-v1000000.0.0", "tools-v18446744073709551616.0.0"):
                with self.subTest(tag=tag), self.assertRaises(subprocess.CalledProcessError):
                    self.select_version("push", tag, cwd)

    def test_dry_runs_with_published_versions(self):
        name = release.packages[0]["name"]
        published = {"0.0.0": True, "0.1.0": False,
                     "1000000.0.0": True, "1000000.0.0-rc.0": False}
        attempts = []

        def pack(_npm, _packages, _target, folder, _dry, _root, version, **_kwargs):
            path = folder / f"{name[1:].replace('/', '-')}-{version}.tgz"
            data = json.dumps({"name": name, "version": version}).encode()
            entry = tarfile.TarInfo("package/package.json")
            entry.size = len(data)
            with tarfile.open(path, "w:gz") as archive:
                archive.addfile(entry, io.BytesIO(data))
            return {name: (path, "sha512-test")}

        def registry(command, *, check=False):
            self.assertEqual(command[:2], ["npm", "publish"])
            self.assertIn("--dry-run", command)
            with tarfile.open(command[2]) as archive:
                version = json.load(archive.extractfile("package/package.json"))["version"]
            explicit_tag = "--tag" in command
            attempts.append((version, explicit_tag))
            stable = {tuple(map(int, v.split("."))) for v, deprecated in published.items()
                      if not deprecated and "-" not in v}
            candidate = tuple(map(int, version.split(".")))
            duplicate = candidate in stable
            implicit_latest = not explicit_tag and any(v >= candidate for v in stable)
            status = int(duplicate or implicit_latest)
            result = subprocess.CompletedProcess(command, status, "", "")
            if check:
                result.check_returncode()
            return result

        def shared_dry_run(version):
            with patch.dict(os.environ, GITHUB_REF=f"refs/tags/tools-v{version}"), \
                    patch.object(npm_publish, "pack", side_effect=pack), \
                    patch.object(npm_publish.NpmCommand, "read", side_effect=registry), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = npm_publish.main(["release", "--dry-run", "--manifest",
                                           str(release.root / "packages.json")])
            return status, output.getvalue()

        with TemporaryDirectory() as cwd:
            rehearsal = self.select_version("pull_request", "123/merge", cwd)
            with patch.object(release, "out", Path(cwd)), \
                    patch.object(release, "packages", release.packages[:1]), \
                    patch.object(release, "pack", side_effect=pack), \
                    patch.object(release.subprocess, "run", side_effect=registry):
                release.prepare(rehearsal)
                self.assertEqual(attempts[-1], (rehearsal, False))
                for version in ("0.0.0", "0.1.0"):
                    with self.subTest(version=version), self.assertRaises(subprocess.CalledProcessError):
                        release.prepare(version)

            status, output = shared_dry_run("0.0.0")
            self.assertEqual(status, 0)
            self.assertIn(f"dry-run: {name}@0.0.0", output)
            published["0.0.0"] = False
            for version in ("0.0.0", "0.1.0"):
                with self.subTest(version=version):
                    status, output = shared_dry_run(version)
                    self.assertEqual(status, 1)
                    self.assertIn("dry-run failed", output)
            status, output = shared_dry_run(rehearsal)
            self.assertEqual(status, 0)
            self.assertIn(f"dry-run: {name}@{rehearsal}", output)
            self.assertEqual(attempts[-1], (rehearsal, True))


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
        self.batch = {p["name"]: (Path(str(i)), f"hash-{i}")
                      for i, p in enumerate(release.packages)}
        names = list(self.batch)
        self.order = names[1:] + names[:1]
        self.records = {}
        self.calls = []
        self.checks = {}
        self.hidden = {}
        self.view_error = {}
        self.conflict = None
        self.publish_error = None
        self.clock = 0
        for replacement in (
            patch.dict(os.environ, TOOLS_NPM_PUBLISH="1", GITHUB_EVENT_NAME="push",
                       GITHUB_REPOSITORY="swarm-ax/swarmready", GITHUB_REF="refs/tags/tools-v0.1.0",
                       GITHUB_RUN_ID="123"),
            patch.object(release, "inspect", return_value=self.batch),
            patch.object(release.npm, "read", side_effect=self.registry),
            patch.object(bootstrap.shared, "monotonic", side_effect=lambda: self.clock),
            patch.object(bootstrap.shared, "sleep", side_effect=self.advance_clock),
        ):
            replacement.start()
            self.addCleanup(replacement.stop)
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def advance_clock(self, seconds):
        self.clock += seconds

    def registry(self, command, *, timeout=None):
        self.assertEqual(command[0], "npm")
        if command[1:3] == ["dist-tag", "ls"]:
            return subprocess.CompletedProcess(command, 0, "", "")
        if command[1] == "view":
            name, version = command[2].rsplit("@", 1)
            self.assertEqual(version, self.version)
            self.checks[name] = self.checks.get(name, 0) + 1
            if error := self.view_error.get(name):
                if name in self.records:
                    return subprocess.CompletedProcess(command, 1, "", error)
            if self.hidden.get(name, 0):
                self.hidden[name] -= 1
            elif name in self.records:
                return subprocess.CompletedProcess(command, 0, json.dumps(self.records[name]), "")
            return subprocess.CompletedProcess(command, 1, "", "npm error code E404")
        self.assertEqual(command[:2], ["npm", "publish"])
        self.assertIn("--provenance", command)
        name = next(name for name, (path, _) in self.batch.items() if str(path) == command[2])
        self.calls.append(name)
        if self.publish_error is not None:
            return subprocess.CompletedProcess(command, 1, "", self.publish_error)
        if name in self.records:
            self.assertIn(self.conflict, ("E409", "E403"))
            stderr = f"npm error code {self.conflict}"
            if self.conflict == "E403":
                stderr += (
                    f"\nnpm error 403 403 Forbidden - PUT https://registry.npmjs.org/{name}"
                    f" - You cannot publish over the previously published versions: {self.version}."
                )
            return subprocess.CompletedProcess(command, 1, "", stderr)
        self.records[name] = {
            "version": self.version, "dist-tags": {"latest": self.version},
            "dist": {"integrity": self.batch[name][1], "attestations": {
                "provenance": {"predicateType": "https://slsa.dev/provenance/v1"}}},
        }
        return subprocess.CompletedProcess(command, 0, "", "")

    def test_resume_then_skip(self):
        release.publish(self.version)
        self.assertEqual(self.calls, self.order)
        self.calls.clear()
        self.records.pop(self.order[-1])
        release.publish(self.version)
        release.publish(self.version)
        self.assertEqual(self.calls, [self.order[-1]])

    def test_delayed_readback_succeeds_in_one_run(self):
        name = self.order[0]
        self.hidden[name] = 3
        release.publish(self.version)
        self.assertEqual(self.calls, self.order)
        self.assertEqual(self.checks[name], 4)

    def test_readback_timeout_names_exact_rerun(self):
        name = self.order[0]
        self.hidden[name] = 100
        with self.assertRaisesRegex(release.Hold, f"registry propagation timed out for {name}") as raised:
            release.publish(self.version)
        self.assertEqual(self.clock, release.trust["propagation_timeout_seconds"])
        self.assertEqual(raised.exception.command,
                         ["gh", "run", "rerun", "123", "--failed", "--repo", "swarm-ax/swarmready"])
        self.assertEqual(self.calls, [name])

    def test_readback_5xx_names_exact_rerun(self):
        name = self.order[0]
        self.view_error[name] = "npm error code E503"
        with self.assertRaisesRegex(release.Hold, "npm error code E503") as raised:
            release.publish(self.version)
        self.assertTrue(raised.exception.transient)
        self.assertEqual(raised.exception.command,
                         ["gh", "run", "rerun", "123", "--failed", "--repo", "swarm-ax/swarmready"])
        self.assertEqual(self.calls, [name])

    def test_authorization_403_fails_fast(self):
        name = self.order[0]
        self.publish_error = (
            "npm error code E403\n"
            f"npm error 403 403 Forbidden - PUT https://registry.npmjs.org/{name} - Forbidden"
        )
        with self.assertRaisesRegex(
            release.Hold,
            rf"publish failed for {name} \| npm error code E403 \| 403 Forbidden - PUT {name} - authorization or trusted publisher rejected",
        ) as raised:
            release.publish(self.version)
        self.assertEqual(self.clock, 0)
        self.assertEqual(raised.exception.command,
                         ["gh", "run", "rerun", "123", "--failed", "--repo", "swarm-ax/swarmready"])
        self.assertEqual(self.calls, [name])

    def test_conflicting_publish_reuses_matching_registry_version(self):
        release.publish(self.version)
        name = self.order[0]
        for code in ("E409", "E403"):
            with self.subTest(code=code):
                self.calls.clear()
                self.hidden[name] = 2
                self.conflict = code
                release.publish(self.version)
                release.publish(self.version)
                self.assertEqual(self.calls, [name])

    def test_conflicting_publish_rejects_mismatched_integrity(self):
        release.publish(self.version)
        name = self.order[0]
        self.calls.clear()
        self.hidden[name] = 1
        self.conflict = "E409"
        self.records[name]["dist"]["integrity"] = "different"
        with self.assertRaisesRegex(release.Hold, "integrity mismatch"):
            release.publish(self.version)
        self.assertEqual(self.calls, [name])

    def test_preflight_rejects_conflicts_before_writing(self):
        release.publish(self.version)
        self.calls.clear()
        self.records.pop(self.order[-1])
        last = self.records[self.order[-2]]
        for field in ("integrity", "attestations"):
            with patch.dict(last["dist"], {field: None}), self.assertRaises(release.Hold):
                release.publish(self.version)
        self.assertEqual(self.calls, [])

    def test_npm_12_singleton_list(self):
        release.publish(self.version)
        self.calls.clear()
        self.records = {spec: [record] for spec, record in self.records.items()}
        release.publish(self.version)
        self.records[self.order[0]] = [{}, {}]
        with self.assertRaises(release.Hold):
            release.publish(self.version)
        self.assertEqual(self.calls, [])

    def test_default_off(self):
        del os.environ["TOOLS_NPM_PUBLISH"]
        with self.assertRaises(ValueError):
            release.publish(self.version)
        self.assertEqual(self.calls, [])

    def test_reserved_versions_cannot_be_published(self):
        for version in ("0.0.0", "999999.0.0", "999999.1.0", "1000000.0.0", "18446744073709551616.0.0"):
            with self.subTest(version=version), \
                    patch.dict(os.environ, GITHUB_REF=f"refs/tags/tools-v{version}"), \
                    self.assertRaisesRegex(ValueError, "below 999999.0.0"):
                release.publish(version)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
