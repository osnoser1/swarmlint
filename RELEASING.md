# Releasing swarmready

The release coordinator makes the first publish manually from the merged commit. Use the Node and pnpm versions pinned in the repository.

1. Run `pnpm install --frozen-lockfile`, `pnpm check`, and `pnpm test:pack`.
2. Run `pnpm --filter @osnoser1/swarmready pack --pack-destination /absolute/scratch/path`. From that scratch directory, run `npm publish ./osnoser1-swarmready-0.1.0.tgz --dry-run` and review the tarball contents.
3. Publish that tarball with `npm publish ./osnoser1-swarmready-0.1.0.tgz --access public` using your authorized npm account.
4. In the package settings on npmjs.com, add a GitHub Actions [trusted publisher](https://docs.npmjs.com/trusted-publishers/) with owner `osnoser1`, repository `swarmready`, and workflow `release.yml`. Configure it before the next release, within npm's activation window.

For subsequent releases, merge the package version and changelog update, then push the matching `v<version>` tag from that commit. The release workflow runs the checks and publishes with OIDC and provenance.
