# Maintenance

- Resume a list with the same filters and `--cursor` set to `data.nextCursor` until it is null. Pages default to 50 runs. Use `--limit` from 1 to 500.
- Protect a run with `swarmready evidence pin "$run" --ref pr-42 --reason review --days 30 --json`. Keep `data.pinId` for `swarmready evidence unpin "$pin" --json`. A link alone does not guarantee retention.
- Inspect usage with `swarmready evidence size --by-producer --refresh --json` or `swarmready evidence size --by-agent --since 24h --json`. Use `swarmready evidence metrics --all` for OpenMetrics.
- Preview expiry with `swarmready evidence prune --offline --json` or repair with `swarmready evidence reconcile --json`. Review issues and scope before adding `--apply`. Check `hasMore` after each pass. Use `--all` only for host-wide maintenance. A resolver takes an argv array such as `--resolver-cmd '["resolve-changes","--batch"]'`.
- Move evidence from an older store or a leftover worktree with `swarmready evidence import --root "$old_store" --entries entries.json --json`. Your reader writes one entry per source record with its `sourceDigest`, its recorded `createdAt` and its `producer`. Review each `import`, `skip-duplicate` or `reject` row in the plan, then rerun with `--apply`. A repeated `--apply` reports `changes: 0`.
- Print an hourly host-wide job with `swarmready evidence prune --print-schedule cron`. Alternatives are `systemd` and `launchd`. The job uses absolute executable paths and includes `AGENT_EVIDENCE_ROOT` if set when printed. Install it separately under the account that owns the store. Regenerate it if those paths change.
- Print the repository instructions with `swarmready evidence init --print-agents-md`. Discover flags with `swarmready help evidence --json`.
