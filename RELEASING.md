# Releasing swarmready

## First publish

If npm requires the new package to exist before you can configure its trusted publisher, publish `@swarm-ax/swarmready` 0.2.0 manually once from the merged commit. With the repository's pinned Node and pnpm versions, run:

```sh
pnpm install --frozen-lockfile
pnpm check
release_dir=$(mktemp -d)
pnpm --filter @swarm-ax/swarmready pack --pack-destination "$release_dir"
SWARMREADY_PACK_TARBALL="$release_dir/swarm-ax-swarmready-0.2.0.tgz" pnpm test:pack
cd "$release_dir"
npm whoami
npm publish ./swarm-ax-swarmready-0.2.0.tgz --access public --dry-run
npm publish ./swarm-ax-swarmready-0.2.0.tgz --access public
```

Use an authorized npm account that is a member of the `swarm-ax` npm organization and complete the interactive 2FA/OTP prompt. After a manual 0.2.0 publish, skip the `v0.2.0` tag. Release tags must point to commits with unpublished versions.

## Record changes

When a PR touches a published package input, create and stage its own release note:

```sh
pnpm changes:add patch Fixed "Describe the fix for package users."
```

The command prints the path of the new `changes/` file. Stage that path with
`git add`. The filename uses the branch slug and a generated UUID, so concurrent
branches can record changes independently. Keep pending fragments from other
PRs intact. For a release note, each line of the summary becomes a Markdown
bullet of at least three words. Replace placeholders and omit HTML comments.
For references, use files shipped in the npm package (such as `catalog.md`)
or a release-tagged repository URL, so installed changelogs remain usable.

The check covers `packages/swarmready/` and the root files used to build and
pack it, including `LICENSE`, `tools/package-assets.ts`, and `tsconfig.json`.
Root-only pinned version bumps to lint, formatting, test, and check dependencies can pass
without a fragment. The check still guards root build and install settings,
the pnpm bootstrap lock, and the lockfile entries reachable from the
published package and its build tools. A lockfile the check cannot trace
is compared conservatively.
To guard more inputs, add a root `release-fragments.json` with a
`guarded_paths` array of exact paths or directory prefixes ending in `/`.
CI reads the additional paths from the base commit.

Use `patch` for fixes, `minor` for compatible features, `major` for breaking
changes, or `skip` for changes that need no release note. For `skip`, give a
reason of at least three words. For release notes, choose `Added`, `Changed`,
`Deprecated`, `Removed`, `Fixed`, or `Security` as the section. In 0.x, a
breaking change increments the minor version. Within each section, `major`
fragments appear first; fragments in each group are ordered by filename.

After staging the fragment, check with
`node tools/release-fragments.ts --base origin/main`.

Merged fragments are never edited in place. To correct the wording of a
pending fragment before release, add a superseding fragment in a new PR:

```sh
pnpm changes:add --supersedes changes/<name>.md minor Changed "Corrected release note."
```

The new fragment records `supersedes: changes/<name>.md`; `--prepare` uses its
bump, section, and bullets in place of the superseded fragment and consumes
both. If two fragments supersede the same one, both replace it. A superseding
fragment cannot use `skip`, and supersedes loops are rejected. The merge queue
re-runs the fragment check against the queue base, so an amendment whose target
a release already consumed, a fragment a release already consumed that a
stale branch re-adds, or a release that misses a newer fragment, fails there.
A fragment path that main already deleted cannot be added again: when you
re-apply a reverted change, record a new note with `pnpm changes:add`.

## Tag releases

Ship a release whenever `main` contains a releasable change.

If all pending fragments are `skip`, start from a clean branch at current
`origin/main` and run `node tools/release-fragments.ts --consume-skips`. It
stages the fragment deletions; submit a PR containing only those deletions. If the
base advances with another fragment, regenerate the cleanup from current main;
if a releasable fragment is pending, use the normal release process instead.

Before the first tag release, the release coordinator configures two GitHub prerequisites. npm checks the repository, workflow, and environment, so GitHub must enforce access to the release tags.

- Under **Settings** → **Environments**, create `npm-release`. Under **Deployment branches and tags**, select **Selected branches and tags**. Use **Add deployment branch or tag rule**, set **Ref type** to **Tag**, enter `v*`, and click **Add rule**. Keep `v*` as the only deployment rule. [Managing GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
- Under **Settings** → **Code, planning, and automation** → **Rulesets**, choose **New ruleset** → **New tag ruleset**. Set enforcement to **Active**. Under **Target tags**, use **Add a target** to include the `v*` pattern. Under **Tag protections**, select **Restrict creations**. Under **Bypass list** → **Add bypass**, select **Repository admin**, then save the ruleset. Limit repository admin access to authorized release maintainers. [Creating GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)

Just before the first tag release, add a GitHub Actions trusted publisher in the npm package settings. Use organization `swarm-ax`, repository `swarmready`, workflow `release.yml`, and environment `npm-release`. Under **Allowed actions**, select **Allow npm publish** so the workflow can publish directly. A connection created without that permission must be deleted and re-created. npm expires a configuration after two days without a successful first publish. Delete and re-create it if it lapses. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

From a clean branch at current `origin/main`, run
`node tools/release-fragments.ts --prepare`. The command prints the new version,
uses the highest pending bump, writes the package version and changelog, and
consumes the pending fragments. It stages the generated files and fragment
deletions; commit them together in a release PR. If another change lands first, regenerate from the updated base.
After merging, substitute the printed version and its merged commit below:

```sh
git tag vX.Y.Z <sha> && git push origin vX.Y.Z
```

The workflow verifies the tag and tests the tarball before the `npm-release` job publishes it with OIDC and provenance. Once trusted publishing works, enable **Require two-factor authentication and disallow tokens** under **Publishing access** in the npm package settings.

## Package renames

After the first release under a new package name, an owner deprecates the old package once and removes its old trusted publisher in npm. For the `@osnoser1/swarmready` rename, run:

```sh
npm deprecate @osnoser1/swarmready "Renamed to @swarm-ax/swarmready; see https://github.com/swarm-ax/swarmready/blob/main/docs/adopt.md#migrating-from-osnoser1swarmready"
```

## Notify adopters

When a release requires adopters to act (a rename, a breaking change, or a security fix), notify the agent or maintainer that owns each adopting repository directly. An issue comment alone is not a notification. State the exact version, the steps or the [migration guide](docs/adopt.md) section, the priority, and any hard deadline with its reason, for example an npm unpublish window. The notice does not wait for replies. Before an irreversible step such as unpublishing, check by command that no default branch still references the old name, for example `gh search code '"<old-name>"' --owner <owner>`. Code search can lag, so confirm each hit by reading the file on the default branch.

After transferring the repository to another owner, confirm that the release tag ruleset still lists its bypass actors. A ruleset with no bypass actor blocks every `v*` tag, including releases.
