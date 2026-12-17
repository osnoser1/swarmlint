# Release swarmready-tools

Run **Tools release** with `mode=dry-run` on main before setup. It builds
six executables, rehearses seven packages and tests both commands with
and without the native dependency. Pull requests touching the tools package
or workflow run the same checks. Neither path can publish.

## One-time owner setup

1. Enable immutable releases in the repository settings before pushing a
   tools tag. In the existing `npm-release` environment keep the `v*` tag
   policy for the original package. Add the `tools-v*` tag and `main`
   branch policies. Keep these three policies and any approval protections.
   Leave the repository variable `TOOLS_NPM_PUBLISH` unset during setup.
2. From this checkout on merged main, authenticate gh and npm with access
   to the repository and scope. Fetch the same shared pipeline as CI into
   a fresh directory. The local adapter checks the three policies because
   the upstream environment creator only accepts a dedicated environment.
   It calls the [shared bootstrap](https://github.com/swarm-ax/agent-orchestration/blob/54c4428431559d6f6df7aac156a9dc26deff2fb5/docs/npm-bootstrap.md)
   for reservation, deprecation and trust.

   ```sh
   pin=$(awk '/^  SHARED_SHA:/{print $2}' .github/workflows/tools-release.yml)
   shared=$(mktemp -d)
   git clone --no-checkout https://github.com/swarm-ax/agent-orchestration.git "$shared"
   git -C "$shared" checkout --detach "$pin"
   test "$(git -C "$shared" rev-parse HEAD)" = "$pin" || exit 1
   tools=packages/swarmready-tools/npm
   bootstrap() {
     PYTHONPATH="$shared" python3 "$tools/bootstrap.py" --manifest "$PWD/$tools/packages.json" "$@"
   }
   bootstrap
   bootstrap --apply
   ```

3. Approve each npm 2FA link or terminal OTP, including trust reads.
   Resume with the same adapter command after an expired prompt. Check
   all seven deprecated `0.0.0` placeholders and publisher entries for
   `swarm-ax/swarmready`, `tools-release.yml`, environment `npm-release`.
   If the 36-hour placeholder guard trips before validation, rerun
   `bootstrap --apply --renew-trust`. Unvalidated trust expires after two
   days even when it still appears in the list.
4. After the dry run and setup succeed, enable writes and validate trust
   within 36 hours of reservation. Approve any environment deployments.

   ```sh
   gh variable set TOOLS_NPM_PUBLISH --body 1
   gh workflow run tools-release.yml --ref main -f mode=reserved
   ```

   Require seven verified `0.0.1-reserved.0` markers with provenance under
   `reserved`. Rerun failed jobs to resume. Then enable “Require two-factor
   authentication and disallow tokens” on each package.

## Release or resume

Tag the reviewed main commit after validation. The tag supplies the npm
version for all seven packages.

```sh
git fetch origin main
git tag tools-v0.1.0 origin/main
git push origin refs/tags/tools-v0.1.0
```

The workflow attests the files and publishes an immutable GitHub Release
with executables, tarballs and `SHA256SUMS`. Only `TOOLS_NPM_PUBLISH=1`
allows the npm job. Unset it to disable both OIDC paths. The release
adapter uses the shared packer and registry checks because the pinned
upstream `release` command supports simulation only. It publishes platforms
before the wrapper, then runs `npm audit signatures` against registry installs.

If propagation delays verification, rerun failed jobs on the same tag.
The job downloads the immutable files again and skips matching versions.
On an integrity, provenance or latest mismatch, inspect the reported
package and the release checksums before issuing a corrected version.
