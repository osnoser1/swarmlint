---
id: tsconfig/no-property-access-from-index-signature
kind: check
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent can mistake a dynamic key for a declared field. A blanket bracket-notation gate adds edits even where the dictionary contract is clear.

## Configuration

Set `"compilerOptions": { "noPropertyAccessFromIndexSignature": false }` in `tsconfig.json`. Run the project's checker in CI (for example, `tsc --noEmit`, `tsrs --noEmit`, or Oxlint with `options.typeCheck` enabled in the root config).

## Message contract

Use bracket access for genuinely dynamic keys or declare known fields in the interface.

## Evidence

[TypeScript compiler option](https://www.typescriptlang.org/tsconfig/#noPropertyAccessFromIndexSignature). [Engine rollout](https://github.com/swarm-ax/agent-orchestration/issues/735).

## Cost

42 additional compiler errors when enabling the check in isolation with tsrs 7.1.0-rc.3 over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tsconfig.json) at `92b121a`. Compiler runtime delta: not measured.

## Exceptions

Retain the existing callback or interface contract where required. Scope generated or fixture code separately when its compiler contract differs.
