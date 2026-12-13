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

Create the `npm-release` environment in the repository's GitHub settings. Just before the first tag release, add a GitHub Actions [trusted publisher](https://docs.npmjs.com/trusted-publishers/) in the npm package settings. Use repository `osnoser1/swarmready`, workflow `release.yml`, and environment `npm-release`. npm expires a configuration after two days without a successful first publish. Delete and re-create it if it lapses.

Merge the package version and changelog update into `main`. Substitute the unpublished version and its merged commit below:

```sh
git tag vX.Y.Z <sha> && git push origin vX.Y.Z
```

The workflow verifies the tag and tests the tarball before the `npm-release` job publishes it with OIDC and provenance. Once trusted publishing works, enable **Require two-factor authentication and disallow tokens** under **Publishing access** in the npm package settings.
