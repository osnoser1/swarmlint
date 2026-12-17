# Temporary bridge: remove once the shared agent-orchestration pipeline
# publishes real versions. Retirement tracked in
# https://github.com/swarm-ax/swarmready/issues/530
"""Run the shared bootstrap against the existing two-package environment."""
import json
import os
from pathlib import Path
import subprocess
import sys

from tools import npm_bootstrap as shared


ruleset = "repos/swarm-ax/swarmready/rulesets/29432030"
fix = (f"gh api {ruleset} | jq '{{conditions}} | .conditions.ref_name.include |= "
       f"(. + [\"refs/tags/tools-v*\"] | unique)' | gh api --method PUT {ruleset} --input -")
run_shared = shared.bootstrap


def check_tags():
    command = ["gh", "api", ruleset]
    policy = json.loads(subprocess.check_output(command))
    refs = policy["conditions"]["ref_name"]
    restrictions = {rule["type"] for rule in policy["rules"]}
    if (policy["name"] != "release tags" or policy["target"] != "tag"
            or policy["enforcement"] != "active" or refs["exclude"]
            or "refs/tags/v*" not in refs["include"]
            or not {"creation", "update", "deletion"} <= restrictions):
        raise shared.Hold("Restore the active release tags rules in docs/tools-release.md", command)
    if "refs/tags/tools-v*" not in refs["include"]:
        raise shared.Hold("Protect tools tags before applying npm changes", ["sh", "-c", fix])


def bootstrap(args, retry):
    # Keep the adapter and its pinned import path on every shared retry.
    retry[:2] = ["env", f"PYTHONPATH={shared.ROOT}", "python3", str(Path(__file__).resolve())]
    if args.apply:
        check_tags()
    return run_shared(args, retry)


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
    shared.bootstrap = bootstrap
    os.environ["AO_NPM_PACKAGES_MANIFEST"] = str(manifest)
    try:
        sys.exit(shared.main())
    except (subprocess.CalledProcessError, ValueError, KeyError):
        sys.exit("Check npm-release policies with gh api repos/swarm-ax/swarmready/environments/npm-release")
