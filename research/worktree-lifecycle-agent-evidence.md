# Worktree lifecycle evidence

This summary anonymizes private operator observations and a separate agent
command study. The observations are not randomized and do not isolate every
proposed feature.

- In a sibling repo, 54/58 operator retirements succeeded; four failed after
  the Git admin directory disappeared. All 54 preserved volumes. In a second
  sibling repo, 35/35 retirements succeeded. No per-call timing was recorded.
- A harness removed worktrees directly in the first repo, leaving 14 database
  projects and about 25 GB of volumes. The second repo had zero observed orphan
  projects and registered its resources; different environments leave causation
  unproven. Compose volume labels alone did not identify worktree owners after
  containers disappeared.
- A reaper run removed 18 items, blocked two, failed none and took about eight
  minutes. No false positives were observed in that run. The reaper and a
  separate bridge together increased free space from 275 to 348 GB; the
  individual contributions were not measured.
- Of 115 finished worktrees, 111 had ignored paths outside a disposable filter;
  seven of about 105 were held for evidence, including one with 43 GB of dumps.
  A secrets directory mixed copied config and frozen archives. These figures
  measure the existing cleanup burden, not the effect of an external store or
  the proposed classification defaults.
- In 449 sessions in a sibling repo, an optional retire CLI appeared in 231;
  218 used raw removal. In separate selected setup sessions, 7/431 using the
  setup CLI had errors versus 48/674 using raw worktree add. See the
  [instructions-to-tooling study](instructions-to-tooling-agent-evidence.md)
  for study boundaries. Setup results do not establish retirement success.

The proposed external evidence store, raw-delete hook coverage and combined
classification and recovery design lack measured outcomes and costs. Measure
those before claiming their effectiveness or promoting an optional guard to
required enforcement.
