---
bump: minor
section: Changed
---

- The base and node-cli presets now report CommonJS through `import/no-commonjs`. Migrate to ESM or configure an Oxlint override to disable the rule for intentional `.cjs` files.
