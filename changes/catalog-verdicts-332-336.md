---
bump: minor
section: Changed
---

- The base and derived presets now report import cycles with `import/no-cycle`. Extract shared code into a leaf module to break a cycle; fix violations without a baseline by default.
- The strict preset no longer enables `typescript/no-misused-promises`; the catalog discourages it.
