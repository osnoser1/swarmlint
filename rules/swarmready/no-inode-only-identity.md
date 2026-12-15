---
id: swarmready/no-inode-only-identity
kind: lint
verdict: discourage
applies-to: [typescript, node]
blocking: false
---

## Agent failure it prevents

An agent equates files solely by inode. Inodes can collide across devices. A cleanup operation can accept a file on a different device as the original.

## Configuration

Keep this rule opt-in. Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/no-inode-only-identity": "error"` in an override for filesystem ownership and cleanup modules. It checks direct equality and inequality comparisons and `Object.is` between two `ino` or `inode` member reads, including simple constant aliases. It accepts a device comparison (`dev` or `device`) of the same two receivers in the same equality conjunction or inequality disjunction. It also accepts an immediately preceding mismatch guard that exits with `return`, `throw`, `break`, or `continue`, including negated equality and mismatch disjunctions, and a conditional with a device guard and a `false` fallback for equality or a `true` fallback for inequality. Each guard must compare the same receivers. Arbitrary helper calls, scalar inode values, and destructuring are outside its scope.

## Message contract

Compare device and inode of both files. Include birth time when guarding cleanup against replacement of a deleted file.

## Evidence

In a sibling repo's PR #1364, a replacement reused the same inode on the same device and was accepted, copied, and deleted. The cleanup already compared device and inode, so this rule would have missed the incident. Device plus inode catches cross-device collisions. Replacement-sensitive code also needs generation information such as birth time.

## Cost

An unscoped scan of this repository found 0 violations. Median callback time was 11.06 ms over 9,639 calls in this repository, across seven one-thread Oxlint 1.97.0 runs; see the [callback timing procedure](../../research/rule-callback-timings.md). The replay emitted one agent-format line of 220 characters (roughly 55 tokens). Consumer timing has yet to be measured. A path-specific opt-in requires no shared baseline.

## Exceptions

Reading inode metadata, logging it, or checking for a sentinel is outside this rule. Reuse the ownership helper when the repository already has a full identity comparison.

## Bypass

Changing operators from strict to loose equality, swapping the receivers, or adding a device check with the wrong receiver or boolean connective still reports the inode comparison. `swarmready/no-policy-suppression` detects inline disables. The incident’s complete device-and-inode comparison passes this rule. Use contract tests that preserve the original file and reject a replacement, including a same-device inode reuse case, to detect removed or weakened cleanup checks.
