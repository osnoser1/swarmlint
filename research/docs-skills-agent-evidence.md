# Documentation and skills: conflict and context evidence

## Questions and method

We tested whether file size predicts merge conflicts, whether formatting reduces them, and how agents load instructions, skill bodies, references, and general documentation. Git three-way replays used no model tokens. Across six repositories, 4,668 PRs yielded 972 evaluable concurrent file pairs and 239 conflicts. A counterfactual replay applied one sentence per line to 163 Markdown conflicts; a separate replay removed table padding. We also mined 2,238 sessions: 1,424 Claude Code, 450 Codex, and 364 threshold-harness runs. These are observational samples, not randomized task-quality experiments.

## Results by file kind

| Kind                | Conflicts / evaluable pairs | Interpretation                                                                                                              |
| ------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Agent instructions  | 0 / 6                       | Too few pairs to establish immunity.                                                                                        |
| Skill bodies        | 28 / 41                     | 22 conflicts came from one pre-fragment version hotspot.                                                                    |
| Skill references    | 20 / 80                     | One repository accounted for 17 / 70 despite references of 10–248 lines.                                                    |
| General docs        | 74 / 538                    | Shared tables and active guides were hotspots.                                                                              |
| Central doc indexes | 44 / 162                    | The [cursor/plugins README](https://github.com/cursor/plugins) accounted for 31 / 86.                                       |
| Changelog fragments | 10 / 10                     | All ten were delete/modify conflicts with long-open release PRs, not feature-PR conflicts.                                  |
| Central JSON        | 63 / 135                    | The cursor/plugins marketplace had 33 / 100; a [t3code](https://github.com/pingdotgg/t3code) context-budget file had 7 / 7. |

[Agent-orchestration #166](https://github.com/swarm-ax/agent-orchestration/pull/166) moved release changes to fragments: its skill version had 22 / 22 conflicts before and zero afterwards; 289 commits touched fragments, but there were no evaluable concurrent fragment pairs, so this is not a measured conflict rate. In [mattpocock/skills](https://github.com/mattpocock/skills), the ten fragment conflicts involved long-open release PRs [#503](https://github.com/mattpocock/skills/pull/503) and [#849](https://github.com/mattpocock/skills/pull/849). In a sibling repo's shared table, removing column padding eliminated 8 / 15 conflicts, while one sentence per line eliminated 0 / 15. Overall one sentence per line resolved 8 / 163 Markdown conflicts.

After stratifying by churn and excluding the skill-version hotspot, documents over 400 lines had an 11.7% conflict rate per pair versus 17.7% for shorter ones; the Mantel–Haenszel odds ratio was 0.73. This does not establish that longer documents prevent conflicts. Shared edits and selection effects matter.

In sampled traces, agent instruction files were injected whole in 445 Claude and 450 Codex sessions. Sampled median skill listings were approximately 2.9k–6.3k tokens per turn, often exceeding repository instructions; they included global and plugin skills as well as repository skills; these estimates use four characters per token. The [pstack](https://github.com/cursor/plugins/tree/main/pstack) listing was 292 bytes for 63 skills, compared with 7,471 bytes for 45 skills in a sibling repo; the different repositories do not establish a causal saving. [Codex CLI 0.176.0 and later](https://developers.openai.com/codex/skills/) omit descriptions from the initial list by default, retaining names and paths. Skill bodies were read whole in 86.2% of Codex shell reads, 94.7% of Claude `Read` calls, and 100% of Claude skill-tool loads. References were read through Claude `Read` in 0.4% of sessions; Codex shell accesses were 57.3% full and 42.7% windowed. General docs were 83.4% full in Claude `Read` and 57.7% full in Codex shell accesses.

[SkillsBench](https://arxiv.org/abs/2602.12670) found that compact and standard skills outperformed comprehensive manuals on its task set. [An evaluation of repository context files](https://arxiv.org/abs/2602.11988) found inference costs rose by over 20% on average without a general success gain. [IFScale](https://arxiv.org/abs/2507.11538) measured instruction-following degradation with many simultaneous constraints; its business-report tasks do not directly establish a software-document threshold.

## Limits and decisions to revisit

The sampled repositories and workflows are not representative of every team. Squash histories exclude some pairs with overlapping intervening changes; the zero-conflict instruction sample is especially small. Trace token estimates are approximate, caching reduces direct billing impact, and the loading data does not measure task success. Neither the replay nor the cited studies validates a universal line or word cutoff.

Controlled tasks across at least two model families could change the guidance if a specific cap improves success or cost without losing necessary information. A controlled listing experiment could establish whether restricting invocation harms autonomous routing. Replays of splitting long, non-table documents could establish a conflict benefit; measured broken-reference rates could justify stronger link checks. Measure local tradeoffs before adopting a blocking threshold.
