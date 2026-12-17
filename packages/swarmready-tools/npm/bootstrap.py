"""Run the shared bootstrap against the existing two-package environment."""
import json
import os
from pathlib import Path
import subprocess
import sys

from tools import npm_bootstrap as shared


def check_environment(target, apply):
    # The upstream creator only accepts a dedicated environment. This one
    # must keep the original package's v* rule. Leave all settings to admins.
    endpoint = "repos/swarm-ax/swarmready/environments/npm-release"
    command = ["gh", "api", endpoint + "/deployment-branch-policies", "--paginate", "--slurp"]
    environment = json.loads(subprocess.check_output(["gh", "api", endpoint]))
    policy = environment.get("deployment_branch_policy") or {}
    pages = json.loads(subprocess.check_output(command))
    actual = {(rule["type"], rule["name"]) for page in pages for rule in page["branch_policies"]}
    expected = {("tag", "v*"), ("tag", target["tag_pattern"]), ("branch", target["branch"])}
    if (not policy.get("custom_branch_policies") or policy.get("protected_branches")
            or actual != expected):
        raise shared.Hold("Allow only main (branch), v* and tools-v* (tags) in npm-release", command)


if __name__ == "__main__":
    manifest = Path(__file__).resolve().with_name("packages.json")
    os.chdir(shared.ROOT)  # Run npm outside the pnpm-only workspace.
    shared.environment = check_environment
    os.environ["AO_NPM_PACKAGES_MANIFEST"] = str(manifest)
    try:
        sys.exit(shared.main())
    except (subprocess.CalledProcessError, ValueError, KeyError):
        sys.exit("Check npm-release policies with gh api repos/swarm-ax/swarmready/environments/npm-release")
