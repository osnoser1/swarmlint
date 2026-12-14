---
id: process/quiet-hook-output
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Hook banners and colors fill commit transcripts and bury the lines an agent
needs to fix a failed check.

## Configuration

In the repository's Lefthook configuration, retain failure and command output:

```yaml
output: [failure, execution_out]
colors: false
```

Keep the existing hook commands and their exit codes. Configure each command
to be quiet on success and to emit actionable diagnostics on failure.
Lefthook's color setting covers its own output. Use each child tool's
documented plain-text mode where needed.

## Message contract

A failing command reports its location and fix in one line per violation.
If it has no structured diagnostics, print the exact command to rerun.

## Evidence

A sibling repo's PR #492 removed decorative truecolor output from non-interactive
commit transcripts and disabled forced terminal styling in validation logs.

## Cost

In a temporary repository, Lefthook 2.1.14 running a clean
`git diff --cached --check` emitted 539 bytes across seven lines with defaults
and zero bytes with the settings above. With trailing whitespace staged, the
quiet hook exited 1 and displayed the file and line. No extra check process
or coordination step is required.

## Exceptions

An explicit debugging run can show full command output to investigate a failure.

### Bypass

Run the same hook on a clean index and on a staged violation. Check for empty
success output and a nonzero failure with the original diagnostic. Removing
the command or discarding its failure output fails this probe.
