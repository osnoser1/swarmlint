---
bump: minor
section: Changed
---

- Existing TypeScript compiler errors (for example TS2307, TS6133, or TS2322) now fail lint: fix them or set `options.typeCheck: false`; if disabling `typeAware`, set both options to `false`. After comparing coverage, remove a duplicate tsc/tsrs step; lint does not check ignored files.
