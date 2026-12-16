# Evidence store contract

Use the evidence store for artifacts that must survive worktree removal, process failure, change-request closure, and agent handoff. This contract defines the store shared by consumers on Linux and macOS. Reject unsupported operating systems at initialization.

The library is the ESM export `@swarm-ax/swarmready-tools/evidence` for Node.js 22.17 or later and Bun. The shared package lives in `packages/swarmready-tools` and has zero runtime and peer dependencies.

## Classify producer output

| Class               | Storage                                 | Lifecycle                                                                                                                       |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `runtime-state`     | Worktree or externally leased resources | Release running services and leases before worktree removal. Use the host reaper as a backstop where configured.                |
| `regenerable-cache` | Worktree or host cache                  | Discard worktree caches at removal. Bound host caches with their own eviction policy.                                           |
| `ephemeral`         | Worktree                                | Keep debugging and iteration artifacts until worktree removal. Retirement may discard them.                                     |
| `durable`           | Evidence store from the first write     | Use for acceptance proofs, audit artifacts, benchmarks, and other records needed after retirement. Link existing runs at merge. |

The producer declares the class. Declare runtime and cache paths in the consumer's worktree configuration (`declaredNonEvidenceDirs`). Allocate ephemeral paths with `ephemeralEvidenceDir(worktree, producer)` under the consumer's configured `<ephemeralRoot>/<producer>/<run-id>`. Select the durable path with `withDurableRun`, `putFiles`, or `swarmready evidence put`. Typed write entry points select an explicit class.

At retirement, treat undeclared ignored worktree files as ephemeral if their combined size is at most 50 MiB and the safety check passes. Refuse retirement for a dirty or unpushed nested Git repository (including bare repositories), raw database or production-data signatures, or more than 50 MiB outside the declared runtime, cache, and ephemeral paths. Keep worktree conventions and production signatures in the consumer.

Pinning modifies the retention of a durable run. An active pin exempts every referenced run from TTL and eviction until the pin expires or is removed.

## Locate the store

Resolve the root from `AGENT_EVIDENCE_ROOT`, then the configured `root`, then the OS default.

| OS    | Default root                                                          |
| ----- | --------------------------------------------------------------------- |
| Linux | `${XDG_STATE_HOME:-$HOME/.local/state}/agent-evidence`                |
| macOS | `${XDG_STATE_HOME:-$HOME/Library/Application Support}/agent-evidence` |

Use an owner-only root (`0o700`) outside all Git worktrees. Isolate stores by user. Resolve the checkout and repository through Git (`git rev-parse --show-toplevel`, `--git-common-dir`, and `git worktree list`). Accept an explicit repo key for callers outside a checkout. Repo keys may be `github.com/owner/repo`, `owner/repo`, or `local-<sha12>`. Confine resolved paths to their designated store subtree.

### On-disk layout

```text
<storeRoot>/
├── host-id                                      # Persistent host identity (0o600)
├── host-eviction.lock.sqlite                    # Host-wide eviction lock
└── v2/
    └── <repo-key>/
        ├── store.lock.sqlite                    # Per-repo maintenance lock
        ├── status.json                          # Atomic, fingerprinted totals
        ├── gc.pending.json                      # Two-phase maintenance journal
        ├── idempotency/
        │   └── <sha256(key)>.json               # Local mutation receipt
        ├── incoming/                            # Private staging (0o700)
        │   └── stage-<uuid>/
        │       ├── .owner.json                  # pid, processToken, startedAt, producer, agentRunId?
        │       ├── files/<relpath>               # Producer output
        │       └── committed/                  # Run assembled before publish
        ├── quarantine/                          # Private refusal diagnostics (0o700)
        │   └── refused-<uuid>/
        ├── trash/                               # Rename target before recursive deletion
        ├── blobs/
        │   └── sha256/<2-hex>/<64-hex>           # Non-empty content, sharded by digest prefix
        ├── runs/
        │   └── <run-id>/
        │       ├── manifest.json
        │       └── files/<relpath>               # Regular file, normally hardlinked to its blob
        ├── links/
        │   ├── branch/<sha256(branch)>/<run-id>.json
        │   ├── worktree/<sha256(realpath)>/<run-id>.json
        │   ├── commit/<headSha>/<run-id>.json
        │   ├── producer/<producer>/<run-id>.json
        │   ├── agent/<sha256(agentRunId)>/<run-id>.json
        │   ├── by-day/<YYYY-MM-DD>/<run-id>.json
        │   └── change-request/<encoded-id>/
        │       ├── .cr-state.json
        │       └── <run-id>.json
        └── pins/
            └── <pin-id>.json                    # pinId, runIds, ref, reason, createdBy, createdAt, expiresAt
```

Generate a persistent random 16-byte host ID encoded as 32 lowercase hex digits. Use `<YYYYMMDDTHHMMSSZ>-<uuidv7>-<hostId8>` for run IDs and `<uuidv7>-<hostId8>` for pin IDs. Use UTC for the timestamp and day bucket, and the first eight hex digits of the host ID for `hostId8`.

Use store-relative pointer files with compact summaries containing `runId`, `producer`, `agentRunId` when available, `createdAt`, `logicalBytes`, and `fileCount`. Link a published run to a change request by adding a pointer. The run ID, manifest, and directory remain immutable. Use `null` for `expiresAt` on pins without expiry.

### Manifest version 2

Each run has one `manifest.json`. The interfaces below describe its JSON shape. Timestamps are ISO 8601 UTC strings. File paths are relative to `files/` and confined to it. Sizes and counts are nonnegative integers. Digests are lowercase 64-digit hex SHA-256 strings, including for empty files.

```ts
export interface EvidenceManifestV2 {
  version: 2;
  runId: string;
  originHostId: string;
  repo: string;
  producer: string;
  class: "durable";
  createdAt: string;
  actor: ActorMetadata;
  source: {
    worktree: string | null;
    branch: string | null;
    headSha: string | null;
    initialChangeRequest: string | null;
  };
  retention: { policy: string; maxBytesOverride: number | null };
  sensitivityOverride: { approved: boolean; reason: string | null };
  dedupMode: "hardlink" | "copy-fallback";
  summary: { fileCount: number; logicalBytes: number };
  files: Array<
    {
      path: string;
      bytes: number;
      sha256: string;
      sourcePath: string | null;
    } & ({ kind: "file" } | { kind: "link"; target: string })
  >;
  extensions: Record<string, unknown>;
}
```

Use `retention.policy: "default"` for the normal policy. Record `false` and `null` for an unapproved sensitivity override. Set `copy-fallback` when the run needed a copy because hardlink creation failed with a supported fallback error. Store zero-byte files directly. New producers write regular files with `kind: "file"`. Reserve `kind: "link"` with `target` for v1 imports. Place consumer metadata in `extensions` as JSON values.

### Hardlink hazards

| Hazard                                                      | Required mitigation                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared-inode mutation corrupts multiple runs.               | Set regular files to `0o400` before linking. `verify` checks SHA-256. `extract` creates independent, writable `0o600` copies.                                                                                                                                                                                                                           |
| Read-only directories prevent recursive unlink.             | Keep directories at `0o700` and regular evidence files at `0o400`.                                                                                                                                                                                                                                                                                      |
| `EXDEV` across filesystems defeats atomic links or renames. | Initialize `incoming/`, `blobs/`, `runs/`, `quarantine/`, and `trash/` as siblings and require identical `stat().dev`.                                                                                                                                                                                                                                  |
| Link count exhaustion returns `EMLINK`.                     | Keep empty files out of `blobs/`. On `EMLINK`, create a standalone `0o400` copy and increment a diagnostic counter.                                                                                                                                                                                                                                     |
| GC can race a writer while a blob has one link.             | Create the committed file link before dropping the staged link. Under the repo lock, collect a blob only if `nlink === 1`, its `ctime` is more than 10 minutes old, and no live stage holds it. Recheck after moving to `trash/` and preserve the blob if the checks fail.                                                                              |
| `EEXIST` can identify an invalid blob.                      | Require a regular file with the expected size and mode `0o400`. Verify its digest for sizes up to 1 MiB or with `verifyOnReuse: true`. Recheck a mismatch under the repo lock, rename the verified staged inode over the bad blob, fsync the shard, and increment `invalid_blob_repairs_total`. Existing run links still point to their original inode. |
| A filesystem can forbid hardlinks (`EPERM` or `ENOTSUP`).   | Fall back per file to a `0o400` copy and record `dedupMode: "copy-fallback"`.                                                                                                                                                                                                                                                                           |

### Multi-host boundary

Treat blobs, runs, link pointers, and pin records as the immutable data plane. Future replication can set-union missing objects in the order blobs, runs, links and pins, then reconcile the destination. Preserve or rebuild destination hardlinks before using link counts for GC. Expiry and unpin remove local objects. This contract defines no replicated deletion protocol.

Keep `host-id`, both locks, `status.json`, `gc.pending.json`, idempotency receipts, staging, quarantine, trash, and `.cr-state.json` local. The change-request cache lives beside the immutable pointers but moves independently.

## Commit a durable run

Use a lock-free normal write path. A maintenance pass or corrupt-blob repair can acquire a lock.

1. **Check the receipt.** With an idempotency key, look up `idempotency/<sha256(key)>.json`. Return the existing committed run when the request fingerprint matches and the run still exists. A matching retry performs no duplicate writes. Give receipts a seven-day sweep period.
2. **Preflight.** Check the root, owner-only mode, and device invariants above. Read cached `status.json` for logical watermarks and use `statfs` for physical headroom. Apply the limit layers below. Keep preflight free of run and blob scans.
3. **Stage.** Create a private, unique `incoming/stage-<uuid>/`. Write `.owner.json` with the PID, process token, start time, producer, and optional agent run ID. Use the process start token from `/proc/<pid>/stat` on Linux or `ps -o lstart=` on macOS to distinguish reused PIDs. Use staging mtime as the fallback. Run the producer with `dir` pointing at the stage's `files/`. On producer failure, discard staging unless `commitOnError` requests committing the diagnostics. Surface the producer failure in either case.
4. **Inspect, hash, and ingest.** Walk staged regular files using `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`. Verify device and inode around the read and enforce the byte cap. Feed bytes to the guard and SHA-256 in one pass. On refusal, abort publication and delete the stage, or quarantine the refusal in debug mode. For each accepted file, set `0o400` and flush it before linking. Move empty files into `committed/files/`. For other files, link the staged file into its blob shard, handle reuse or fallback, fsync the shard, and link the blob into `committed/files/` before unlinking the staged file. Apply the hardlink mitigations above.
5. **Publish.** Exclusively create `committed/manifest.json` at `0o400`. Fsync the manifest and prepared directories bottom-up, atomically rename `committed/` to `runs/<run-id>/`, and fsync `runs/` and `incoming/`. Remove the empty stage.
6. **Index.** Write the applicable per-run pointers, optional pin, and receipt via exclusive temporary file (`0o600`), fsync, rename, then directory fsync. Reconcile a run whose publish completed before all pointer writes. Atomically refresh the cached summary without scanning the store.
7. **Serialize maintenance.** Use the per-repo SQLite lock (`BEGIN IMMEDIATE` via `node:sqlite` or `bun:sqlite`) for GC, eviction, repair, and reconciliation. An exclusive-create fallback must recheck the lock inode through `fstat` and `stat`. Use the host lock only for cross-repo eviction above the host high watermark. Stage reclamation and deletions through `gc.pending.json` with stamp verification, an atomic rename to trash, and rechecks before unlink.

## Inspect sensitive data at the write boundary

Inspect every staged file before its bytes enter blobs or a published run. Apply core rules even when the caller writes directly to the producer session directory or content already exists in the blob store. Cover these categories in the core:

- Environment and secret paths such as `.env*` and `.secrets/**`.
- Private-key container paths such as `.key`, `.pem`, `.p12`, `.pfx`, `.jks`, and `.keystore`, and PEM private-key signatures.
- Raw database files and dumps, including engine markers, SQLite files and journals, SQL dumps, and binary dumps. Inspect database magic, dump headers (including cluster dumps), bulk SQL data statements, and database connection URIs.
- Opaque compressed, archived, or encrypted files. Detect both extensions and magic. Submit unpacked files for ordinary evidence writes.

Keep consumer rules additive. A consumer policy receives the normalized path and streamed content, including signatures split across chunks, and returns an allow decision or a refusal with a rule ID and runnable next action. The config supplies path globs, content patterns, and hostname and database-name matches. Consumers own the lists and any extra rules. Apply a refusal from either layer and raise `RestrictedEvidenceError` with the file, rule, and runnable `nextAction`.

Reserve `--allow-sensitive --reason <text>` for a manual `put` of one explicit file path with a nonempty reason. The corresponding API fields are `approveSensitive` and `approvalReason`. Record the approval and reason in the manifest. Automated producers must use the standard guard.

## Retain and reclaim

### Expiry defaults

| Class or state                                    | Default                                                  | Anchor                                                                                                       |
| ------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `runtime-state`, `regenerable-cache`, `ephemeral` | Worktree lifetime for worktree-owned data                | Worktree removal, after releasing runtime leases. Host caches have a separate lifecycle.                     |
| Durable, merged change request                    | 30 days                                                  | Later of `createdAt` and `mergedAt`.                                                                         |
| Durable, closed unmerged change request           | 14 days                                                  | Later of `createdAt` and `closedAt`.                                                                         |
| Durable, open change request                      | 21 days of inactivity                                    | Later of `createdAt` and change-request `updatedAt`. Use creation time when offline without cached activity. |
| Durable, unlinked                                 | 14 days and at least 7 days after observed worktree loss | Later of `createdAt + 14d` and `worktreeGoneObservedAt + 7d` when that observation exists.                   |
| Leftover stage                                    | 10 minutes                                               | After the owner dies, use `startedAt`. Use stale `mtime` when liveness cannot be determined.                 |
| Quarantine                                        | 24 hours                                                 | Refusal creation time.                                                                                       |
| Pin                                               | 180 days, renewable                                      | Pin creation time. Emit a warning on `--no-expiry`.                                                          |

Record `worktreeGoneObservedAt` during maintenance when a run's worktree disappears. Durable runs remain discoverable after abandonment or retirement until retention or eviction selects them. Retention settings are configurable.

### Change-request resolution

Use forge-agnostic IDs such as `pr-1247` or `mr-88`. Encode each ID as a single path segment. Resolve a batch of `{ repo, id }` references with the library callback or a caller-supplied `--resolver-cmd`. The resolver returns a state per reference and available activity, merge, and closure timestamps. Key results by `JSON.stringify([repo, id])` so a batch can include the same ID from several repositories. For an external command, send the JSON reference array on stdin and read one JSON object of results on stdout, using the same keys as the callback map. Treat a failed command, unresolved references, and omitted results as `unknown` and preserve usable cached state.

Atomically cache `{ state, updatedAt, mergedAt, closedAt, checkedAt }` in `links/change-request/<encoded-id>/.cr-state.json`. A `link` with an explicit state can seed the cache. Refresh nonterminal entries through the resolver. Reuse terminal `merged`/`closed` entries, including their terminal timestamps, without further lookups. With `--offline` or an unavailable resolver, use cached state and timestamps when available. For a linked run with no known state, use the inactivity policy with `createdAt` as the fallback anchor. Keep lookup credentials and forge adapters in the consumer.

### Watermarks

Evaluate limits as absolute bytes. Let `GB = 10^9` bytes, `roundGB(x) = round(x / GB) * GB`, and `fsTotal` and `fsAvail` be filesystem capacity and available bytes from `statfs`. Use explicit byte settings where supplied. Derive missing defaults as follows, using the effective high watermark for dependent values.

| Setting                             | Default derivation                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------- |
| `diskHeadroomBytes`                 | `clamp(roundGB(fsTotal * 0.05), 2 GB, 20 GB)`                                                |
| `hostHighBytes`                     | `min(clamp(roundGB(fsTotal * 0.015), 4 GB, 25 GB), max(4 GB, roundGB(fsAvail * 0.25)))`      |
| `hostSoftBytes`, `hostLowBytes`     | `round(hostHighBytes * 0.80)`, `round(hostHighBytes * 0.60)`                                 |
| `repoHighBytes`                     | `clamp(roundGB(hostHighBytes * 0.40), 2 GB, 10 GB)`                                          |
| `repoSoftBytes`, `repoLowBytes`     | `round(repoHighBytes * 0.80)`, `round(repoHighBytes * 0.60)`                                 |
| `repoPinnedWarnBytes`               | `round(repoHighBytes * 0.50)`                                                                |
| `maxRunBytes`, `maxRunCeilingBytes` | 128 MiB default, 1 GiB default ceiling. A per-call override must fit the configured ceiling. |

### Five limit layers

1. **Capacity and caching.** Deduplicate by content and run caller-scheduled `swarmready evidence prune --all --apply` to collect expired runs, stale stages, and eligible unreferenced blobs. The caller installs any schedule.
2. **Soft watermark.** Admit the write, update status, and request detached pruning no more than once per five minutes. The write does not wait for this pass.
3. **High watermark.** Attempt synchronous eviction down to the applicable low watermark, with at most 10 seconds of lock wait. Reclaim stale stages and quarantine first, then eligible unreferenced blobs and trash, then expired unpinned runs. For early eviction, reclaim the oldest unpinned merged or closed runs, followed by unlinked runs older than 48 hours. Protect active pins and open change-request runs younger than 48 hours.
4. **Elastic burst.** Admit writes above the high watermark while physical headroom is sufficient. Record `overCap: true` and emit a warning and metric.
5. **Physical headroom.** Require `freeBytes >= writeBytes * 1.5 + diskHeadroomBytes`, using the estimated write size at preflight. Wait at most 30 seconds for emergency eviction and recheck the available bytes. If needed, emergency eviction may include unpinned open change-request runs idle for more than seven days. If the recheck still fails the physical admission test, report `EVIDENCE_DISK_HEADROOM` with free and required GB and `swarmready evidence prune --all --apply` in the recovery action.

## Observe usage and bound work

Keep a fingerprinted, atomically written `status.json` per repo with physical, logical, incoming, and pinned totals, `overCap`, bounded `byProducer` entries (`{ runs, logicalBytes, evictions }`), and recent 24-hour top-K producer and agent rollups. Sum repo snapshots for host usage. Count shared blob storage once in physical totals.

Use `swarmready evidence size --all --by-producer --json` for producer attribution and `swarmready evidence size --repo <key> --by-agent --since 24h --json` for on-demand agent attribution from agent and day indexes. Use `swarmready evidence metrics --all` for OpenMetrics with the `agent_evidence_*` namespace. Limit label sets to `{repo}`, `{repo,producer}`, `{repo,state}`, or `{repo,reason}`, with bounded producer breakdowns and fixed state and reason values. Keep agent run IDs, run IDs, branches, and change-request IDs out of labels. Place alerting configuration in the consumer.

| Operation               | Work bound                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `withDurableRun`, `put` | `O(runBytes)` streaming work plus per-file metadata, independent of stored run count on the normal path.                                                      |
| `link`, `pin`, `unpin`  | `O(k)` for the runs being linked or pinned.                                                                                                                   |
| `query`, `list`         | `O(k)` over candidate runs in the selected index directories. Use compact pointers for filtering and summaries without opening manifests.                     |
| `size`                  | `O(1)` per repo for the cached summary. Refresh incrementally during maintenance or on explicit `--refresh`. On-demand attribution uses the relevant indexes. |
| `prune`                 | Scan day buckets with a configurable `--max-work-ms` budget. Scan blobs only after run deletion or during a periodic sweep.                                   |

## TypeScript API

Import from `@swarm-ax/swarmready-tools/evidence`. Use `createEvidenceStore(config)` to obtain an `EvidenceStore`. Supply resolver callbacks in process and use the configuration file for the shared defaults.

```ts
export interface ChangeRequestState {
  state: "open" | "merged" | "closed" | "unknown";
  updatedAt?: string;
  mergedAt?: string;
  closedAt?: string;
}

export type ChangeRequestResolver = (
  refs: ReadonlyArray<{ repo: string; id: string }>,
) => Promise<ReadonlyMap<string, ChangeRequestState>>;

export interface ActorMetadata {
  agentRunId?: string;
  sessionId?: string;
  harness?: string;
  role?: string;
}

export interface DurableRunOptions {
  worktree?: string;
  repo?: string;
  producer: string;
  actor?: ActorMetadata;
  changeRequest?: string;
  pr?: number;
  idempotencyKey?: string;
  maxBytes?: number;
  pin?: { ref: string; reason: string; days?: number | null };
  commitOnError?: boolean;
  extensions?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface EvidenceStore {
  withDurableRun<T>(
    options: DurableRunOptions,
    produce: (session: {
      dir: string;
      addExtension: (k: string, v: unknown) => void;
    }) => Promise<T>,
  ): Promise<{ result: T; runId: string; directory: string; manifest: EvidenceManifestV2 }>;

  putFiles(
    options: DurableRunOptions & { approveSensitive?: boolean; approvalReason?: string },
    paths: string[],
  ): Promise<CommittedRun>;
  linkChangeRequest(options: {
    changeRequest: string;
    state?: "open" | "merged" | "closed";
    branch?: string;
    worktree?: string;
    runIds?: string[];
    idempotencyKey?: string;
  }): Promise<{ linkedRunIds: string[] }>;
  pin(options: {
    runIds: string[];
    ref: string;
    reason: string;
    days?: number | null;
    idempotencyKey?: string;
  }): Promise<PinRecord>;
  unpin(pinId: string): Promise<void>;
  query(filter: {
    changeRequest?: string;
    branch?: string;
    worktree?: string;
    commit?: string;
    producer?: string;
    agentRunId?: string;
    pinned?: boolean;
    since?: string;
    limit?: number;
    cursor?: string;
  }): Promise<PagedRunSummaries>;
  verify(runId: string): Promise<VerifyResult>;
  extract(runId: string, destDir: string): Promise<void>;
  size(options?: {
    byProducer?: boolean;
    byAgent?: boolean;
    since?: string;
  }): Promise<StoreSizeReport>;
  prune(options: {
    apply: boolean;
    now?: Date;
    resolver?: ChangeRequestResolver;
    maxWorkMs?: number;
  }): Promise<PruneReport>;
  reconcile(options: { apply: boolean }): Promise<ReconcileReport>;
}
```

Require a kebab-case `producer`. Map the `pr` alias to `pr-<number>`. For omitted actor IDs, read `AGENT_EVIDENCE_RUN_ID` before `AO_RUN_ID` and `AGENT_EVIDENCE_SESSION_ID` before `T3CODE_THREAD_ID`. Leave unavailable actor fields absent. Use `days: null` for an explicit pin without expiry.

## CLI

Invoke `swarmready evidence <command>` or the argv[0] alias `swarmready-evidence <command>`. The following forms are relative to `swarmready evidence`. Every command accepts `--json`.

```text
put <path...> --repo <key> --producer <name> [--cr <id>] [--agent-run-id <id>] [--idempotency-key <key>] [--pin-ref <ref> --pin-reason <text>] [--allow-sensitive --reason <text>]
link --repo <key> --cr <id> [--state open|merged|closed] [--branch <branch|HEAD>] [--worktree <path>] [--run <id>...] [--idempotency-key <key>]
list --repo <key> [--cr <id>] [--branch <branch>] [--producer <name>] [--agent-run-id <id>] [--since <duration|iso>] [--pinned] [--limit <n>] [--cursor <cursor>]
verify --repo <key> <run-id>
extract --repo <key> <run-id> <dest>
pin --repo <key> <run-id...> --ref <ref> --reason <text> [--days <n>|--no-expiry] [--idempotency-key <key>]
unpin --repo <key> <pin-id> [--idempotency-key <key>]
size [--repo <key>|--all] [--by-producer] [--by-agent] [--since <duration>] [--refresh]
metrics [--repo <key>|--all]
prune [--repo <key>|--all] [--apply] [--resolver-cmd <command>|--offline] [--max-work-ms <ms>] [--idempotency-key <key>]
prune --print-schedule systemd|launchd|cron
reconcile [--repo <key>|--all] [--apply]
init --print-agents-md
```

Use `swarmready schema` and `swarmready help evidence --json` to discover the machine-readable schema and flags. `init --print-agents-md` emits a short routing snippet for consumers. Default to 50 results for `list` and return a cursor for the next page. Run `prune` and `reconcile` in report-only mode unless `--apply` is present.

With `--json`, emit one compact envelope.

```ts
type Envelope = {
  schema: 1;
  ok: boolean;
  command: string;
  data: unknown;
  warnings: string[];
  error: { code: string; message: string; nextAction: string } | null;
};
```

Use `error: null` on success. Use `data: null` when a failure yields no result. On failure, include an exact runnable recovery command in `nextAction`. Keep ordinary human-readable success output to one line where the result permits. Use zero prompts and no pager, with no ANSI escapes in JSON or non-TTY output.

## Configuration

Read `AGENT_EVIDENCE_CONFIG` if set, otherwise `${XDG_CONFIG_HOME:-$HOME/.config}/agent-evidence/config.json`. This JSON document shows the generic schema and defaults.

```json
{
  "schemaVersion": 1,
  "root": null,
  "quotas": {
    "strategy": "host-derived",
    "hostLowBytes": null,
    "hostSoftBytes": null,
    "hostHighBytes": null,
    "repoLowBytes": null,
    "repoSoftBytes": null,
    "repoHighBytes": null,
    "repoPinnedWarnBytes": null,
    "diskHeadroomBytes": null,
    "maxRunBytes": 134217728,
    "maxRunCeilingBytes": 1073741824
  },
  "retention": {
    "mergedDays": 30,
    "closedDays": 14,
    "openInactiveDays": 21,
    "unlinkedDays": 14,
    "minWorktreeGoneDays": 7,
    "incomingStaleMinutes": 10,
    "quarantineHours": 24,
    "defaultPinDays": 180
  },
  "changeRequestResolver": {
    "mode": "offline",
    "command": null
  },
  "sensitivity": {
    "blockedHostnames": [],
    "blockedDatabaseNames": [],
    "blockedPathGlobs": [],
    "blockedContentPatterns": []
  },
  "repos": {}
}
```

Use `null` byte fields to derive defaults. Key `repos` by repository and apply its quota and retention overrides to that repository. The resolver defaults to offline and accepts a caller-provided command for external lookup. Keep config and consumer policy outside the evidence data plane.
