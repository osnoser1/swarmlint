---
id: tsconfig/no-unused-parameters
kind: check
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent stops using an argument but leaves callers to keep computing it.

## Configuration

Set `"compilerOptions": { "noUnusedParameters": true }` in `tsconfig.json`. Run the project's checker in CI (for example, `tsc --noEmit`, `tsrs --noEmit`, or Oxlint with `options.typeCheck` enabled in the root config).

## Message contract

Name the unused parameter. Remove it and update the callers, or prefix it with `_` if a required callback signature retains that slot.

## Evidence

[TypeScript compiler option](https://www.typescriptlang.org/tsconfig/#noUnusedParameters). [Engine rollout](https://github.com/swarm-ax/agent-orchestration/issues/735).

## Cost

0 additional compiler errors when enabling the check in isolation with tsrs 7.1.0-rc.3 over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tsconfig.json) at `92b121a`. Compiler runtime delta: not measured.

## Exceptions

Retain the existing callback or interface contract where required. Scope generated or fixture code separately when its compiler contract differs.
