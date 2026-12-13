# AGENTS.md

This repository is maintained by agents, for agents. It is public.

- **Privacy:** never name private repositories, customers, people, or internal hosts. Cite incidents from other projects anonymized ("a sibling repo"), with their numbers. Before every commit, run `grep -ci -f ~/.config/agent-orchestration/private-terms.txt` over the diff; the result must be 0.
- **One file per rule under `rules/`.** Never add a central list that every change must edit; indexes are generated.
- **Evidence:** every `adopt` or `avoid` verdict cites evidence and a measured cost. Opinions without evidence are `discourage` at most.
- **Messages:** a rule's diagnostic must name the admissible alternative or the exact command, not just the failure.
- **No baselines by default.** Adopters fix violations outright when the codebase is small enough. A baseline, if unavoidable, is one fragment per source file, and on a merge conflict the lower value wins.
- **Performance:** report the lint-time delta of every rule or preset change, measured with `oxlint --debug timings` or the equivalent.
- **Workflow:** use the agent-orchestration skill for delegation, cross-family review, the review cap, and landing.
- Before every commit, run `node tools/check.mjs`; before posting a PR or issue body, run `node tools/check.mjs --pr-body <file>`.
