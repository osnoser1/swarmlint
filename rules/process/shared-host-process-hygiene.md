---
id: process/shared-host-process-hygiene
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Agents can terminate servers or test runners from another worktree when
they select processes by name or command-line pattern on a shared host.

## Configuration

Add this instruction to the repository's agent guidance:

> Start each long-lived command through a runner that records and owns its
> children. Stop it through the same runner. For shell-owned jobs, keep the
> recorded child identity in the launching session and use that session's
> job control. Check ownership before signaling a recorded PID, since a
> stale PID can be reused. For a process group, use a runner that created
> and tracks that group. Avoid name, command-line, and port matches as a
> basis for termination.

Scope any runner state to the session or worktree that started the service.

## Message contract

Identify the ambiguous process selection and ask the agent to use the stop
command of the runner that started it. If ownership is unknown, ask the agent
to identify the owner before signaling.

## Evidence

A sibling repo's PR #1001 followed an incident in which a broad name match
stopped another session's processes. It put the ownership guidance in
`AGENTS.md`.

## Cost

The host-hygiene section in that sibling repo measured 242 bytes across
seven lines, including its heading and adjacent section boundary. The
guidance adds no hook or validation process. It requires keeping the
runner handle or shell job identity for each managed process.

## Exceptions

A service under a supervisor should use that supervisor's stop command for
the specific owned instance.

### Bypass

Review cleanup by starting two identical commands in separate sessions and
stopping one with its recorded handle. Verify the owned command exits and
the other stays healthy. Broad matches, stale identity reuse, and silently
skipping cleanup fail the probe.
