---
id: oxlint/type-check
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

Compiler errors pass unnoticed when lint is the only check run on changed TypeScript files.

## Configuration

```json oxlint
{
  "options": {
    "typeCheck": true
  }
}
```

Set `"typeCheck": true` under `options` in the root Oxlint configuration. Install `tsrs` or another supported type-aware runner.

## Message contract

Report the compiler diagnostic and location so the author can correct the type error.

## Evidence

The [type-check coverage experiment](../../research/oxlint-typecheck-parity.md) (PR #241) compares compiler diagnostics, inheritance, file coverage and timing. Compare coverage before removing a separate compiler pass: lint ignores are excluded.

## Cost

See the paired timing measurements in the [experiment](../../research/oxlint-typecheck-parity.md).

## Exceptions

Set `options.typeCheck` to `false` in the root config if compiler diagnostics are checked separately.
