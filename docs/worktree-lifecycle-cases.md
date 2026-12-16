# Worktree lifecycle cases

This inventory and proposed fixture catalog cover [#409](https://github.com/swarm-ax/swarmready/issues/409). The shared tool owns checkout creation, setup dispatch, inventory, and retirement. Projects supply setup and resource policy. The evidence store in [#400](https://github.com/swarm-ax/swarmready/issues/400) supplies export proof.

## Existing tooling

### agent-orchestration

The harness creates the checkout. The setup script installs from the pinned lockfile in the engine workspace, tries the offline store first, retries with cache preference, and prints installer output. `orch.py worktrees` reads NUL-delimited Git registrations and reports a verdict per checkout. Its display ID is the basename, with a path-hash suffix when basenames collide. Unfiltered inventory caches the count of eligible detached checkouts for `board` and `tick`. The caller's checkout is excluded from the advisory. Filtered runs leave the full summary intact.

`--retire` re-inspects the selected paths and branches, derives eligibility again, and calls unforced Git removal. It leaves other registrations alone. Landing can advise or auto-retire through the GitHub adapter. See the [source](https://github.com/swarm-ax/agent-orchestration/blob/3eb246725bb80b537a41cf663eb9f4c80b2ba658/skills/agent-orchestration/scripts/orch_worktrees.py), [fixtures](https://github.com/swarm-ax/agent-orchestration/blob/3eb246725bb80b537a41cf663eb9f4c80b2ba658/tests/test_worktrees.py), and [setup script](https://github.com/swarm-ax/agent-orchestration/blob/3eb246725bb80b537a41cf663eb9f4c80b2ba658/scripts/worktree-setup.sh). [Issue #1026](https://github.com/swarm-ax/agent-orchestration/issues/1026) proposed adapter-free branch retirement and Git pruning. [PR #1028](https://github.com/swarm-ax/agent-orchestration/pull/1028) shipped the Git and forge guards. [PR #1044](https://github.com/swarm-ax/agent-orchestration/pull/1044) corrected the advisory cache and caller exclusion.

### Sibling A

Setup installs dependencies and copies required environment files from the primary checkout, overwriting destinations and failing on a failed required copy. Runtime tooling separately selects or reuses a profile by checkout path, allocates named service ports, and records ownership in a local profile and a locked registry. The allocator accounts for reserved slots and checks ports on new allocations.

The retire command selects a Git registration by path. It refuses primary, invoking, locked, and dirty checkouts. It checks provider identity, owners, and occupied services, releases the stopped profile and verified owned resources, and preserves volumes. It repeats the cleanliness check before unforced Git removal. The command has no publication, PR, or idle-age gate.

### Sibling B

Harness setup installs from the lockfile, resolves the configuration source through the harness or Git, preserves existing private files, reports missing sources, and skips checkout-owned records. Resource acquisition runs separately. The Git inventory reads paths, branches, HEADs, locks, and prunable flags. A separate inventory reads resource state and owner records.

The retire command requires a canonical, reachable, registered, unlocked linked checkout. It protects the primary checkout and checks the invoking cwd as described in [WL-018](#wl-018-protected-checkout-or-branch). It checks tracked files, untracked files, and submodule status. It holds admission through owner-scoped release and repeated Git checks, removes without force, and verifies deregistration. Uncertain ownership or incomplete closure blocks release. The separate branch reconciler uses terminal PR state and revision ancestry to qualify resource release. Checkout removal has no publication, PR, or idle-age gate.

### T3 Code

T3 Code creates a linked worktree for a thread under a configurable root. Create actions can block startup until setup finishes. Automatic cleanup is opt-in, with inactivity, settlement, and merge triggers, including squash and rebase merges. Active sessions and shared worktrees are protected. The default policy protects tracked edits and untracked files. Projects can change how ignored and untracked files are handled. The cleanup UI reports removed, kept, and orphaned directories. Orphans stay outside automatic deletion. [Project settings](https://t3.codes/docs/project-settings#storage-cleanup), [project actions](https://t3.codes/docs/t3-json#project-actions-scripts).

### Codex desktop

Codex creates a detached linked checkout from the selected commit, by default under `$CODEX_HOME/worktrees`, and associates it with a chat. A local environment script can install dependencies. Managed local worktrees can copy selected ignored files through `.worktreeinclude` and carry source edits into the new checkout. Archive and retention cleanup protect pinned and in-progress chats. Codex snapshots work before deleting a managed checkout and offers restoration on reopening the chat. [Codex worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees).

The harness descriptions cover their managed checkouts. Swarmready's rules cover [setup](../rules/process/silent-worktree-setup.md), [dependency sync](../rules/process/worktree-dependency-sync.md), [retirement](../rules/process/worktree-retire-command.md), [owned resources](../rules/process/worktree-owned-resources.md), and [external evidence](../rules/process/evidence-outside-worktree.md). The [observations](../research/worktree-lifecycle-agent-evidence.md) recorded four missing-admin failures in 58 retirements and 14 orphaned database projects after direct harness removal. Those counts describe the existing workflow. The proposed tool has yet to be measured.

## Retirement cases

**Keep** preserves the checkout and reports a reason and the exact configured retry, repair, export, classification, or inspection command. **Retire** means eligible for explicit retirement after live revalidation. Inventory is report-only. Discover checkouts from Git registrations across all paths for the selected repository. A configured harness root can help find repositories. An unregistered directory requires a separate recorded-ownership recovery path.

Use a temporary repository and a clean, idle linked checkout. The attached baseline has a single same-repository merged PR with its exact HEAD. The detached baseline has a trusted remote-tracking ref containing its exact HEAD. Stub clocks, forge, processes, ownership, and project hooks as needed. Start with no active owners, unexported evidence, or resources to release. Age files and Git metadata after setup, except when testing activity.

Use the `WL-xxx` identifiers in test names. Add each case as its own block and leave existing IDs fixed. **Differs** marks different outcomes or a check present in only some inspected tools.

### WL-001 Clean, idle, verified checkout

**Retire.** Use the baseline. Assert the selected registration disappears and the local branch and other registrations remain.

### WL-002 Tracked edits

**Keep.** Modify a tracked file. Repeat with the edit staged. Assert both the index and worktree survive.

### WL-003 Untracked files

**Keep.** Create a non-ignored untracked file and assert it survives. **Differs.** [T3 Code](#t3-code) can allow removal under its tracked-edits-only policy.

### WL-004 Disposable ignored files

**Retire.** Create and age a cache file under a disposable project pattern. **Differs.** Agent-orchestration already retires aged ignored-only checkouts. It applies no classification or size limit, and unforced Git removal deletes ignored files. [T3 Code](#t3-code) can protect them under a broader policy.

### WL-005 Hidden index edits

**Keep.** Modify a present tracked file after setting `assume-unchanged`. Repeat with a present `skip-worktree` file and sparse checkout disabled. **Differs.** Agent-orchestration checks index flags. The sibling retire commands rely on status and Git removal.

### WL-006 Local-only HEAD or worktree-local ref

**Keep.** Create an attached HEAD ahead of the published PR head. Repeat with a detached HEAD reachable only from a local branch, then with an otherwise eligible HEAD and a local-only commit reachable from `refs/worktree/`. **Differs.** The sibling checkout commands have no publication gate. [Sibling A](#sibling-a), [Sibling B](#sibling-b).

### WL-007 Upstream branch deleted, terminal PR at HEAD

**Retire.** Delete the upstream topic branch, fetch with pruning, and return the merged PR with the original HEAD. **Differs.** Agent-orchestration accepts the matching terminal PR. The sibling checkout commands can remove the checkout independently of upstream state.

### WL-008 Upstream branch deleted, publication unknown

**Keep.** Delete the upstream topic branch, fetch with pruning, and return no PR. **Differs.** The sibling checkout commands have no PR gate. [Sibling A](#sibling-a), [Sibling B](#sibling-b).

### WL-009 Open PR

**Keep.** Return an open PR and a merged PR for the same head repository and branch. Assert the open PR prevents removal. **Differs.** The sibling checkout commands have no PR gate. [Sibling A](#sibling-a), [Sibling B](#sibling-b).

### WL-010 Merged PR at exact HEAD

**Retire.** Squash the topic onto the target branch and return the original commit ID as the merged PR head. Assert eligibility even though the target branch has a different commit. **Differs.** Agent-orchestration accepts the exact PR head and [T3 Code](#t3-code) has a merge trigger. The sibling checkout commands have no PR gate.

### WL-011 Closed PR at exact HEAD

**Retire.** Close the PR without merging. Create a fixture forge PR head ref, delete its topic branch, and return the exact closed PR head. Assert the forge PR head ref still resolves after retirement. **Differs.** Agent-orchestration accepts the exact closed head. [Sibling B](#sibling-b) recognizes closed PRs in its separate resource reconciler.

### WL-012 Terminal PR at a different HEAD

**Keep.** Advance and push the checkout by one commit, then return the older terminal PR head. **Differs.** The sibling checkout commands have no exact-HEAD gate. [Sibling A](#sibling-a), [Sibling B](#sibling-b).

### WL-013 Unknown or ambiguous PR

**Keep** with `unknown-pr`. Publish the HEAD and return no PR, two terminal matches, or a matching head branch only from a fork. Repeat with a local branch name different from the forge head branch. **Differs.** The sibling checkout commands have no PR gate. [Sibling A](#sibling-a), [Sibling B](#sibling-b).

### WL-014 Forge response unavailable or incomplete

**Keep** with `unknown-pr`. Return a timeout, authorization failure, stale observation, malformed result, or an incomplete response. Include the agent-orchestration GitHub limit fixture with 100 and more than 100 results, including an apparently eligible PR. **Differs.** The sibling checkout commands can run without a checkout PR lookup.

### WL-015 Detached HEAD reachable from a trusted remote

**Retire.** Detach at the target tip and give the fixture a trusted local remote-tracking ref containing the commit. Make the forge stub fail if called. **Differs.** Agent-orchestration uses `git branch -r --contains HEAD` over all local remote-tracking refs without fetching. [Codex desktop](#codex-desktop) uses chat retention and snapshots.

### WL-016 Detached HEAD with equivalent patch only

**Keep.** Cherry-pick the detached commit onto the target with a different commit ID, remove remote refs containing the original, and verify the patch IDs match. **Differs.** The sibling checkout commands have no exact reachability gate.

### WL-017 Nested repository or submodule

**Keep.** Create a registered child worktree, ignored clone, bare repository, or gitlink in separate fixtures. Include an initialized submodule with a commit in its worktree-specific Git administration. Removing that administration can delete the submodule's local repository under the checkout admin directory's `modules/`. **Differs.** Agent-orchestration guards registered descendants, nested Git metadata, and gitlinks. [Sibling B](#sibling-b) checks submodule status.

### WL-018 Protected checkout or branch

**Keep.** Target the primary checkout. Separately invoke from the candidate root and from a candidate subdirectory, move the default branch to a linked checkout, and add a topic branch to protected-branch policy. **Differs.** Agent-orchestration checks whether the candidate contains the cwd. Sibling A uses the invoking checkout's root. Sibling B compares the canonical candidate with the exact canonical cwd, so a cwd in a candidate subdirectory bypasses its invoking-checkout guard.

### WL-019 Worktree lock

**Keep.** Lock the candidate with `git worktree lock` and verify the lock remains.

### WL-020 Recent activity

**Keep.** After aging the fixture, touch an ignored file or the worktree index. **Differs.** Agent-orchestration checks tree and Git metadata mtimes. [T3 Code](#t3-code) uses harness activity.

### WL-021 Unreadable or inconsistent Git identity

**Keep.** Make the `.git` pointer unreadable, replace it with a symlink or directory, return a Git command timeout, or give the registration a different HEAD or admin identity in separate runs. Assert the selected directory and other registrations survive. Agent-orchestration reports unreadable Git state as `unreadable` and uses a 2 s Git command timeout.

### WL-022 Unregistered directory under a harness root

**Keep.** Put an unrelated directory under the discovery root. Assert inventory grants no eligibility and the directory survives. **Differs.** Agent-orchestration inventories Git registrations. [T3 Code](#t3-code) also reports orphan folders.

### WL-023 Active orchestration owner

**Keep.** Return an active claim keyed by canonical path, admin directory, branch, or PR. Include non-terminal plan items in progress, pending, and blocked, plus active threads and delegates. Assert branch and PR claims cover every matching checkout. **Differs.** Agent-orchestration's current retirement checks have no live ownership adapter. The harnesses protect their own active sessions.

### WL-024 Unknown orchestration ownership

**Keep.** Parameterize adapter timeout, error, malformed output, missing or invalid timestamps, future observation, elapsed validity, excessive age, wrong repository, explicit unknown claim, and an unmatched checkout in a partial snapshot. Include an incomplete snapshot with a matching clear claim. An unmatched checkout in a fresh, complete snapshot passes the ownership check. Assert that explicit `ownership: none` reports the mode and that a clear or disabled check leaves every independent keep in effect.

### WL-025 Another process in the checkout

**Keep.** Start another process with a cwd in the candidate's subdirectory, then invoke retirement from the primary checkout. Repeat with unavailable process inspection. **Differs.** Agent-orchestration checks its caller's cwd. [Sibling A](#sibling-a) checks known services and listeners.

### WL-026 Required evidence lacks a verified export

**Keep.** Write a classified ignored artifact smaller than the unknown-file threshold. Test missing, wrong-path, wrong-digest, expired, and checkout-local receipts. Repeat with matching durable export proof and expect **Retire**. **Differs.** Agent-orchestration can retire aged ignored-only checkouts regardless of evidence class ([WL-004](#wl-004-disposable-ignored-files)).

### WL-027 Unknown ignored files at or over the threshold

**Keep** above the limit and emit the configured classification or export command. **Retire** at the exact limit when all other checks pass. Test one file a byte over the limit and several individually small files whose combined size is a byte over. **Differs.** Agent-orchestration applies no size threshold ([WL-004](#wl-004-disposable-ignored-files)).

### WL-028 Stopped, verified resources or eligible port reservations

**Retire** after verified release. Register a stopped owned container, volume, and port reservation. Assert release of all three by default. Repeat with explicit volume preservation and assert the volume and its owner record survive. **Differs.** Sibling A preserves volumes. Sibling B checks resource closure. Agent-orchestration's retire operation calls Git alone.

### WL-029 Busy, shared, unknown, or partly released resources

**Keep.** Mark the resource active, shared, or owner-unknown in separate runs. Have release fail after releasing one of two resources. Assert preservation of ownership records and release receipts, then retry from live state and release only the outstanding resource. **Differs.** The sibling commands have project resource guards. Agent-orchestration's retire operation calls Git alone.

### WL-030 State changes before final revalidation

**Keep.** After project release and before final revalidation, swap the registration, change HEAD, add a lock, start a process in the checkout, or add tracked, untracked, ignored, or evidence writes in separate runs. Also reopen the PR and return a new owner claim in separate runs. Assert no Git removal call and preservation of the cleanup record and release receipts. **Differs.** The shared tool pins the candidate identity and HEAD across revalidation. [agent-orchestration](#agent-orchestration), [Sibling A](#sibling-a), [Sibling B](#sibling-b).

### WL-031 Clean sparse checkout

**Retire** when excluded paths and `skip-worktree` flags match the effective sparse configuration and the path checks pass. Run `git sparse-checkout set` in a clean checkout. Repeat with an unexpected flag on an included file or unverifiable patterns and expect **Keep**. **Differs.** Agent-orchestration treats skip-worktree entries as `dirty`, including clean sparse exclusions.

### WL-032 Stash entries shared across worktrees

**Retire.** A normal `refs/stash` entry survives checkout removal and needs no checkout attribution. Stash an edit in the candidate and assert that the original stash commit still resolves after retirement. Keep the stash outside checkout-specific cleanup and omit it from retirement diagnostics.

### WL-033 Incomplete tree inspection

**Keep** with `inspection-incomplete`. Use a configurable tree-walk time budget. Stub a monotonic clock to exceed it, and separately deny reads in an ignored subdirectory or inject a read error. Assert a partial scan grants no eligibility. **Differs.** Agent-orchestration uses a 1 s walk budget and reports either case as `nested`.

### WL-034 Git operation in progress

**Keep** even with otherwise clean status. Parameterize over `rebase-merge`, `rebase-apply` (rebase or `git am`), `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `sequencer`, `BISECT_LOG`, and `BISECT_START`. Include a rebase paused at `edit` and a real `git bisect start` with a clean, aged detached checkout whose HEAD a trusted ref contains. **Differs.** Agent-orchestration checks these Git markers. The sibling commands rely on status and Git removal.

### WL-035 Missing worktree admin directory

**Retire** via [recorded ownership recovery](#recorded-ownership-recovery) once the resource and directory checks pass. Delete the candidate's `.git/worktrees/<id>` after setup with a durable owner record and a registered resource. With corroborating evidence, assert resource release and scoped directory removal. With valid resource proof and insufficient checkout proof, assert resource release, a kept directory, durable receipts, and the configured repair command. With a mismatched owner, replaced directory, or missing record, assert no release or removal. **Differs.** Agent-orchestration keeps the unreadable checkout. Sibling A can fail its Git checks. Sibling B requires a reachable, verified registration.

### WL-036 Prunable registration

**Keep** with a protection reason for this checkout operation. A registration with an absent checkout is a candidate for separate resource reconciliation. Move the checkout aside and then remove it in separate runs. Assert no checkout removal or repository-wide pruning. Test resource reconciliation inside and outside the configured grace period, with known and unknown owners, and assert report-only mode never releases anything. **Differs.** Agent-orchestration reports prunable registrations as `protected`. [T3 Code](#t3-code) lists orphan folders separately from Git registrations.

### WL-037 Concurrent retirement

**Retire** once. Start the landing-triggered and explicit retire concurrently for the same recorded checkout identity. Assert one release and one removal. The second invocation waits on the same admission, observes durable completion for that identity, and succeeds without repeating either operation. Reuse the path with a different checkout and assert the stale invocation leaves it untouched.

### WL-038 Per-PR or global automatic-retirement opt-out

**Keep.** Apply the configured per-PR opt-out label, then disable automatic retirement globally in a separate run. Assert zero release or removal calls. Report the exact explicit retire command for the checkout, subject to all retirement checks and preferences. Test both merge and terminal-PR reconciliation triggers.

### WL-039 Several checkouts for the same PR branch

**Retire** the eligible checkouts only. Feed multiple registered candidates on the exact PR head branch through the discovery fixture. Give one an independent keep reason and assert all candidates are checked and only eligible ones are sent through retire. Assert one repository ownership query per pass and no direct directory deletion.

### WL-040 Copied ignored configuration

**Retire.** Copy and age a project-classified local config file such as an `.env` file. Assert it is removed with the checkout and its values are absent from diagnostics and receipts. **Differs.** Agent-orchestration can retire these as aged ignored files without a configuration class ([WL-004](#wl-004-disposable-ignored-files)).

### WL-041 Detached HEAD reachable only from an untrusted remote

**Keep.** Point a fork or other untrusted remote-tracking ref at the exact detached commit. Assert the commit is unavailable from trusted refs. **Differs.** Agent-orchestration uses all local remote-tracking refs ([WL-015](#wl-015-detached-head-reachable-from-a-trusted-remote)).

### WL-042 Ignored symlink pointing outside the checkout

**Retire** when project policy classifies the link itself as disposable and the remaining checks pass. Create an ignored link to an external directory. Age the link with `os.utime(..., follow_symlinks=False)`. Inspect the link with `lstat` and assert the destination and its contents survive removal.

### WL-043 Symlink in the registered checkout path

**Keep** when the canonical target is protected or the registration fails identity validation. Route the registered path through a symlink to the invoking checkout and invoke from a subdirectory. Assert the invoking guard compares canonical paths and prevents deletion. For a valid alias to an otherwise eligible checkout, assert both spellings use one admission key and one verified target.

### WL-044 Non-UTF-8 worktree path or branch

**Keep** only the affected entry. Feed NUL-delimited registrations with a non-UTF-8 path and, separately, a non-UTF-8 branch. Assert the other entries retain their verdicts and no removal uses a replacement-character path.

### WL-045 Git removal fails after revalidation

**Keep** with `remove-failed` and exit 1. Stub failure after final revalidation of an advisory-eligible detached checkout. Assert the checkout remains in the advisory summary and ownership records and release receipts remain available for retry.

### WL-046 Retirement disabled by user preference

**Keep.** Disable retirement in user preferences and enable it in repository policy. Assert user preference wins, including for an explicit retire invocation, and report the exact configured command to inspect or change the preference.

### WL-047 Invalid advisory cache

Ignore the cache and issue no advice from it. Parameterize over a FIFO, symlink, another owner, mode other than `0600`, oversized data, expired TTL, and mismatched idle threshold. Include a valid cache as a positive advisory control.

### WL-048 Inventory cache at retirement

**Keep** when live inspection finds a keep reason, even with a valid cache showing eligibility. Repeat with current eligibility and a cached keep. Assert that retirement derives both verdicts from live state and never reads inventory or advisory caches as input.

Git LFS upload and local LFS object retention are outside this fixture catalog. Exact Git commit reachability proves publication of the Git history, including LFS pointer files.

## Retirement protocol

Take admission for the verified checkout identity. Inspect live eligibility, release verified project resources as needed, and immediately revalidate before `git worktree remove` without force. Compare canonical path, Git admin identity, branch or detached state, and HEAD against the initial inspection. Recheck required forge, activity, process, evidence, policy, and ownership signals. Hold admission through removal and verification of deregistration. Preserve other registrations and branch refs.

Keep a durable completion record keyed by checkout identity for concurrent retries. Retain ownership records and release receipts following a failed check or partial release, and retry from live state. Admission serializes cooperating setup, retirement, and resource acquisition.

### Recorded ownership recovery

When the Git admin directory is missing, use the recorded owner ID, repository identity, canonical checkout path, and durable directory identity recorded at setup. Verify the current directory matches those records. Reject path substitution or uncertain resource ownership. Under admission, release only verified, stopped or otherwise eligible resources belonging to that owner. Recheck current ownership and activity before release.

Remove the directory only if independently verifiable evidence supplies the otherwise missing Git safety checks. Require a durable clean checkout record with branch or detached state, exact HEAD, and a tracked-tree manifest, plus live verification of the filesystem against that manifest and the project's ignored-path policy. The evidence must rule out staged or hidden changes, a worktree lock, operation markers, and local-only refs up to the loss of the admin directory. For example, a recorded final inspection remains usable when administration vanishes during retirement and admission has stayed in effect, with independent proof that nothing changed the Git state after inspection. A setup-time ownership receipt establishes resource scope only. Recheck publication for that exact HEAD, protected paths and branches, idle state, processes, ownership, nested repositories, and export proof. If the project cannot substantiate any check, keep the directory and print its configured repair command. With complete proof, use a path-scoped recovery operation under the same admission and verify the target is gone. The normal Git removal path remains mandatory for registered checkouts with intact administration.

### Accepted risks

- Removing a checkout drops its HEAD reflog. A commit reachable only through that reflog can become unreachable and be pruned, as with commits superseded by amend or rebase. [agent-orchestration #1028](https://github.com/swarm-ax/agent-orchestration/pull/1028).
- A writer outside admission can race the final check. Unforced Git removal rejects tracked or untracked changes and a Git lock. A new ignored file written after the final check can be deleted, including a newly written ignored artifact. [agent-orchestration #1028](https://github.com/swarm-ax/agent-orchestration/pull/1028).

## Interfaces

### Setup and project resources

Create or attach supplies the canonical checkout path, Git admin and repository identities, common directory, selected revision and branch or detached state, verified source checkout, and trusted project configuration. Use the same dispatch for tool-created and harness-registered checkouts. Resolve the hook even for revisions that predate the repository wrapper. T3 Code may skip create actions for worktrees initiated by agents below Full access. Check setup readiness before using the checkout. [T3 Code project actions](https://t3.codes/docs/t3-json#project-actions-scripts).

Setup is retryable for the same identity. Report readiness and any project state, including port and profile assignments, when requested. Keep successful setup quiet. Failures name the repair command. Where dependency sync is enabled, record the successful install fingerprint per checkout. Projects define required files, ordered setup steps, merge or overwrite policies, and paths to exclude. Support lazy resource allocation. Copied config conveys no ownership.

Resource acquisition records the stable checkout owner and resource handles outside the checkout or in durable resource metadata. The release hook receives that identity and any explicit preservation request. It returns verified release, intentional preservation with a retained owner record, or a retryable failure with remaining resources. Keep secret values out of receipts and diagnostics.

### Orchestration ownership snapshot

Query once per repository per inspection pass and match the result against checkouts locally. For a retirement batch, share one fresh repository snapshot across its final revalidation pass after project release. Evaluate freshness at each removal and keep candidates whose snapshot expires before use. A configured command reads the repository identity, writes JSON to stdout, and runs with a configured timeout. A configured file may supply the same JSON envelope. Re-read it at final revalidation and apply the same freshness and completeness checks.

The envelope is `{repo, observed_at, valid_until, complete, sources[], claims[]}`. Each source reports its identifier and status. Each claim carries one selector (`path`, `admin_dir`, `branch`, or `pr`), a state (`active`, `clear`, or `unknown`), and an opaque `owner_ref`. Paths and admin directories are canonical. Branches are full refs. PR identities include the forge, repository, and PR identifier. A selector matches every applicable checkout in the named repository. Active claims include every non-terminal plan item, including pending and blocked ones, and active threads and delegates.

A fresh snapshot satisfies `observed_at <= now < valid_until` and `now - observed_at <= max_age`, where the consumer configures a positive maximum age. Missing, malformed, future-dated, expired, or too-old observations yield `unknown`, as do adapter failure, timeout, and a mismatched repository. Completeness means all configured sources succeeded and the snapshot covers the repository. A matching active or unknown claim keeps the checkout, including when sources are partial. An unmatched checkout or a matching clear claim passes the ownership check only with a fresh, complete snapshot. When claims conflict, keep.

Set `ownership: none` explicitly for a standalone repository and include that mode in output. Unset or failed configuration yields `unknown`. Ownership only adds keeps. A clear or disabled ownership check leaves the Git, forge, idle, and other checks in effect.

### Forge and trusted remotes

For an attached checkout, query the configured forge adapter with the repository identity and exact head branch. The response carries PR identity, head repository and branch, state (`open`, `merged`, `closed`, or `unknown`), exact published head commit, observation and expiry timestamps, and pagination completeness. Use a fresh observation within the configured maximum age, with a complete result set. The current capped GitHub lookup treats results of 100 or more as incomplete. Any same-repository open PR for the branch blocks retirement. Otherwise require one unambiguous same-repository terminal PR at the exact HEAD. Keep on incomplete, stale, unknown, or conflicting forge evidence. Verify terminal PR publication after upstream branch deletion through the forge's retained PR head.

For a detached checkout or worktree-local ref, test exact commit ancestry against local remote-tracking refs from an explicit repository allowlist of remotes. Verify each allowed remote still resolves to its configured repository identity. A same-named remote, a fork outside policy, or a local branch supplies no proof. Run the reachability check without a fetch or forge query for detached HEAD. Worktree-local refs must independently pass this publication check even for attached checkouts.

### Protected branches and switches

Read the default branch and the repository's additional exact protected refs or patterns from trusted configuration. Keep if this policy cannot be verified. The primary and canonical invoking checkouts are always protected. Inspect the configured per-PR label and global switch on automatic triggers and revalidate them before removal. Apply the user retirement preference to all triggers.

### Ignored paths and export receipts

The project supplies repository-relative patterns for evidence, disposable paths, and local configuration copied from the primary checkout. Evidence matches take precedence. Ambiguous rules keep the checkout pending classification. Unmatched paths are unknown. Sum the logical sizes of unknown ignored entries across the whole checkout and keep when the total exceeds the configured byte threshold. Count a symlink using its own metadata, and do not traverse its target. Use the configured export and classification commands in diagnostics.

For each evidence artifact, verify a receipt from the configured evidence-store adapter. Bind the receipt to the repository and checkout identity, relative artifact path, SHA-256 digest of the current bytes, and a durable object reference outside the checkout. The adapter verifies that the object is available under its retention policy and has the same digest. Missing, unavailable, mismatched, or expired proof keeps the checkout. Revalidate proof after release, before removal.
