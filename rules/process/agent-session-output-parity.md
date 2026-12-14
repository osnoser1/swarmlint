---
id: process/agent-session-output-parity
kind: check
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

A tool detects the agent session and changes its terminal report. An agent writes a parser against that report, then verifies it in the same environment. CI runs the same command but emits a human-oriented format the parser cannot read.

## Configuration

Have consumers of tool output request a documented machine format or call the tool's API. For example, read the Oxlint rule catalog with `oxlint --rules --format=json`, and validate the fields the parser consumes. Use the tool's exit status for success or failure. Keep human output available for troubleshooting.

Use one agent-free test pass. If CI already provides a clean test environment, document that fact in the repo's agent instructions and keep a process test that runs the real tool with a minimal environment. Swarmready runs [its tests in hosted CI](../../.github/workflows/validate.yml) and exercises [the ratchet with a minimal environment](../../tools/ratchet.process.test.ts). For a local CI-parity run from Bash:

```bash
(
  unset AI_AGENT CLAUDECODE
  for key in "${!CODEX_@}"; do unset "$key"; done
  pnpm test
)
```

Add any other detection variables documented by the tools you invoke. Preserve the runtime and tool paths the tests need.

## Message contract

Identify the parser and command. Tell the agent to request the supported machine format or API, then run the process fixture without the tool's agent-detection variables. Exit with one line naming the command and expected fields if a schema check fails.

## Evidence

In [PR #84](https://github.com/swarm-ax/swarmready/pull/84), a parser for Oxlint 1.97.0's rule listing passed locally for two agents and failed all five ratchet tests in CI. [Issue #110](https://github.com/swarm-ax/swarmready/issues/110) records the output change. A replay with a minimal environment produced the Markdown table in the clean run and the compact listing with either `AI_AGENT=1` or `CLAUDECODE=1`. Explicit JSON gave the same 889 entries in all three cases.

## Cost

A clean `pnpm test` pass took 39.14 s on Node 26.15.0 and pnpm 12.29.0 (one local run at `4404c1d`, 569 passing tests and two opt-in skips). That is the wall-time cost of adding a second full run. Running the existing pass in the clean environment uses one run and requires no shared configuration list or retry coordination.

## Exceptions

When a tool has only human output, use its exit code and retain the output for humans. If consumers need structured findings, choose a tool or API with a machine-readable contract.

### Bypass

Run a required process fixture against the pinned tool with agent detection both on and off. Assert the same known rule ID and a non-empty result. Check that both runs reject an invalid rule so an empty fallback, a removed assertion, or a missing invocation cannot pass the fixture.
