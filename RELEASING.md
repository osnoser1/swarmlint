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

Use an authorized npm account and complete the interactive 2FA/OTP prompt. After a manual 0.2.0 publish, skip the `v0.2.0` tag. Release tags must point to commits with unpublished versions.

## Tag releases

Ship a release whenever `main` contains a releasable change.

Before the first tag release, the release coordinator configures two GitHub prerequisites. npm checks the repository, workflow, and environment, so GitHub must enforce access to the release tags.

- Under **Settings** → **Environments**, create `npm-release`. Under **Deployment branches and tags**, select **Selected branches and tags**. Use **Add deployment branch or tag rule**, set **Ref type** to **Tag**, enter `v*`, and click **Add rule**. Keep `v*` as the only deployment rule. [Managing GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
- Under **Settings** → **Rules** → **Rulesets**, choose **New ruleset** → **New tag ruleset**. Set enforcement to **Active**. Under **Target tags**, use **Add a target** to include the `v*` pattern. Under **Tag protections**, select **Restrict creations**. Grant bypass access only to authorized release maintainers, then save the ruleset. [Creating GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)

Just before the first tag release, add a GitHub Actions trusted publisher in the npm package settings. Use organization `swarm-ax`, repository `swarmready`, workflow `release.yml`, and environment `npm-release`. Under **Allowed actions**, select **Allow npm publish** so the workflow can publish directly. A connection created without that permission must be deleted and re-created. npm expires a configuration after two days without a successful first publish. Delete and re-create it if it lapses. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

Merge the package version and changelog update into `main`. Substitute the unpublished version and its merged commit below:

```sh
git tag vX.Y.Z <sha> && git push origin vX.Y.Z
```

The workflow verifies the tag and tests the tarball before the `npm-release` job publishes it with OIDC and provenance. Once trusted publishing works, enable **Require two-factor authentication and disallow tokens** under **Publishing access** in the npm package settings.

## Notify adopters

When a release requires adopters to act (a rename, a breaking change, or a security fix), notify the agent or maintainer that owns each adopting repository directly. An issue comment alone is not a notification. State the exact version, the steps or the [migration guide](docs/adopt.md) section, the priority, and any hard deadline with its reason, for example an npm unpublish window. The notice does not wait for replies. Before an irreversible step such as unpublishing, check by command that no default branch still references the old name, for example `gh search code '"<old-name>"' --owner <owner>`. Code search can lag, so confirm each hit by reading the file on the default branch.

After transferring the repository to another owner, confirm that the release tag ruleset still lists its bypass actors. A ruleset with no bypass actor blocks every `v*` tag, including releases.
