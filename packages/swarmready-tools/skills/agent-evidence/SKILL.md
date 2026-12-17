---
name: agent-evidence
description: Store test logs or measurements before checkout removal, cite an EvidenceRef, recover a run, or maintain the local evidence store.
---

# Durable evidence

Save results that another run needs to verify a claim. Keep caches and intermediate output in the worktree. Sanitize the input first. The store is private to the local user and host.

Run these commands from the source checkout with a temporary directory outside it. Set `TMPDIR` to a directory outside the checkout if needed. Replace the example paths, change request and IDs with the actual values. Check `ok` and `warnings` on every response. On failure, follow [recovery](references/recovery.md) for the returned `error.code`.

1. Save the input and keep the response for linking and citation. Set `capture_key` to a unique key for this capture and reuse it on retries.

   ```sh
   put_json=$(mktemp)
   swarmready evidence put results/log.txt --producer integration-test --idempotency-key "$capture_key" --json > "$put_json"
   run=$(jq -r .data.runId "$put_json")
   ```

2. When the change request exists, link the run. If you already have its ID at capture time, add `--cr pr-42` to `put` instead.

   ```sh
   swarmready evidence link --cr pr-42 --run "$run" --json
   ```

3. Cite one EvidenceRef per file. Copy `repo` and `runId` from the manifest, and `path` and `sha256` from the same entry in `files`. Include `source.headSha` as `headSha` when available. This filter converts the saved response to refs.

   ```sh
   jq '.data.manifest | {version:1,repo,runId,headSha:.source.headSha} as $run | .files[] | $run + {path,sha256} | with_entries(select(.value != null))' "$put_json"
   rm -f "$put_json"
   ```

4. To recover evidence, locate the run if needed, verify it and extract into a temporary directory outside the checkout. After checkout removal, add `--repo "$repo"` from the ref. Compare the extracted file's SHA-256 with the cited digest before relying on it.

   ```sh
   swarmready evidence list --cr pr-42 --since 7d --json
   swarmready evidence verify "$run" --json
   recovery_dir=$(mktemp -d)
   swarmready evidence extract "$run" "$recovery_dir/recovered" --json
   ```

For retention, paging, capacity, schedules, repair, importing older evidence or setup, read [maintenance](references/maintenance.md).
