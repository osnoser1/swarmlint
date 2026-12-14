---
id: process/line-limit-headroom
kind: check
verdict: adopt
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

Parallel edits push shared modules up against their file-size ceiling. An early advisory gives agents time to extract a coherent responsibility before a later change forces a hurried split or a cosmetic rewrite.

## Configuration

Run `node tools/lint-checks/line-headroom.ts` from the repository root. This repository's `pnpm lint` discovers the script automatically. It reads the physical line limit from the checked-in Node CLI preset, counting comments and blank lines, and inspects changed JavaScript and TypeScript source files, including untracked, non-ignored additions. The trailing line terminator adds zero lines.

The default base is the merge base of `HEAD` and `origin/main`. A checkout without that merge base skips the advisory. To run against another branch, or to use a different physical line limit, run `node tools/lint-checks/line-headroom.ts --base <ref> --max <lines>` with the intended comparison ref and the same limit used by the blocking size check. Repositories using comment or blank-line exclusions need a matching counter before adopting this check.

## Message contract

Emit one line per changed source at or above 90% of the limit. Include the path, observed count, configured limit, and an instruction to move a cohesive responsibility and its related helpers into a sibling module and import it from the original. Keep exit status zero and stay silent below the threshold.

## Evidence

Five files near an 800-line ceiling received 24 to 46 commits each over two weeks. One merged at 803 lines and needed a follow-up to fit, while another reached 800 exactly. [Incident #717](https://github.com/swarm-ax/agent-orchestration/issues/717).

## Cost

Ten Node 26.15.0 invocations per case, including startup and Git, on a synthetic repository with 1,000 TypeScript files. The median was 79.4 ms for an empty diff (73.2–92.6 ms) and 122.5 ms when all 1,000 files changed to 351 lines each (106.3–156.5 ms). Both cases emitted zero diagnostics. Each reported file costs one short line, about 30 words plus its path. The check uses read-only Git operations and creates no shared state.

## Exceptions

Run the advisory only against editable source with a physical line ceiling. This repository excludes its generated package output.

### Bypass

The blocking [max-lines rule](../eslint/max-lines.md) still detects oversize files. Run the advisory with the same ceiling as the blocking check. Its process test verifies that a file at exactly 90% is reported. An extraction preserves behavior at the original call sites, which the consumer's existing tests can verify.
