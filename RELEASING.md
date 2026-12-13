# Releasing swarmready

## First publish

The release coordinator publishes 0.1.0 manually from the merged commit. With the repository's pinned Node and pnpm versions, run:

```sh
pnpm install --frozen-lockfile
pnpm check
release_dir=$(mktemp -d)
pnpm --filter @osnoser1/swarmready pack --pack-destination "$release_dir"
SWARMREADY_PACK_TARBALL="$release_dir/osnoser1-swarmready-0.1.0.tgz" pnpm test:pack
cd "$release_dir"
npm whoami
npm publish ./osnoser1-swarmready-0.1.0.tgz --access public --dry-run
npm publish ./osnoser1-swarmready-0.1.0.tgz --access public
```

Use an authorized npm account and complete the interactive 2FA/OTP prompt. After a manual 0.1.0 publish, skip the `v0.1.0` tag. Release tags must point to commits with unpublished versions.

## Tag releases

Before the first tag release, the release coordinator configures two GitHub prerequisites. npm checks the repository, workflow, and environment, so GitHub must enforce access to the release tags.

- Under **Settings** → **Environments**, create `npm-release`. Under **Deployment branches and tags**, select **Selected branches and tags**. Use **Add deployment branch or tag rule**, set **Ref type** to **Tag**, enter `v*`, and click **Add rule**. Keep `v*` as the only deployment rule. [Managing GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
- Under **Settings** → **Rules** → **Rulesets**, choose **New ruleset** → **New tag ruleset**. Set enforcement to **Active**. Under **Target tags**, use **Add a target** to include the `v*` pattern. Under **Tag protections**, select **Restrict creations**. Grant bypass access only to authorized release maintainers, then save the ruleset. [Creating GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)

Just before the first tag release, add a GitHub Actions trusted publisher in the npm package settings. Use repository `osnoser1/swarmready`, workflow `release.yml`, and environment `npm-release`. Under **Allowed actions**, select **Allow npm publish** so the workflow can publish directly. A connection created without that permission must be deleted and re-created. npm expires a configuration after two days without a successful first publish. Delete and re-create it if it lapses. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

Merge the package version and changelog update into `main`. Substitute the unpublished version and its merged commit below:

```sh
git tag vX.Y.Z <sha> && git push origin vX.Y.Z
```

The workflow verifies the tag and tests the tarball before the `npm-release` job publishes it with OIDC and provenance. Once trusted publishing works, enable **Require two-factor authentication and disallow tokens** under **Publishing access** in the npm package settings.

## Release timing

After publishing, record the registry publish time in UTC and the earliest time the release clears pnpm's default release-age check (publish time plus 24 hours) in the GitHub release notes or the changelog. Use `npm view @osnoser1/swarmready time --json` to get the registry timestamp. Avoid publishing a patch shortly before a consumer rollout unless it fixes a defect that affects that rollout.
