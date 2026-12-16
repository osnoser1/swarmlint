---
id: swarmready/no-shared-target-emulation
kind: lint
verdict: adopt
applies-to: [browser-tests]
blocking: true
---

## Agent failure it prevents

A browser test changes target-wide emulation and leaves a shared target with touch or viewport settings that affect another test.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Enable the rule only for the test and support files of a project that shares browser targets. Load the plugin and configure an override, for example:

```json
{
  "jsPlugins": ["@swarm-ax/swarmready"],
  "overrides": [
    {
      "files": ["tests/shared-target/**/*.ts"],
      "rules": {
        "swarmready/no-shared-target-emulation": [
          "error",
          {
            "allowedFiles": ["tests/shared-target/support/restore.ts"],
            "allowedFunctions": ["restoreMetrics"]
          }
        ]
      }
    }
  ]
}
```

The default methods are `Emulation.setTouchEmulationEnabled`, `Emulation.setEmitTouchEventsForMouse`, and `Emulation.clearDeviceMetricsOverride`. Supply `methods` as an array to replace that list. `allowedFiles` matches exact paths or path suffixes on directory boundaries; `allowedFunctions` matches function declarations, named function expressions, and functions assigned to variables. Restrict each exemption to the owner of restoration. This rule is absent from all generated presets.

## Message contract

Name the command and use a per-test browser context, document-scoped simulation such as `matchMedia` or CSS media overrides, or an isolated project.

## Evidence

In a sibling repo, the three commands accounted for 5 defects and 4 latent risks in shared-target tests. One selection failed 2/3 runs before document-scoped simulation and 0/3 after; viewport repairs passed 12/12 and 14/14 paired runs. See the [incident evidence and decision](https://github.com/swarm-ax/swarmready/issues/9#issuecomment-7774708312) and [consumer measurement scope](https://github.com/swarm-ax/swarmready/issues/205#issuecomment-7774709431).

## Cost

On a synthetic 12-file fixture with 1,224 calls, Oxlint 1.97.0 with one thread and `--debug=timings --format default` reported 7.930 ms across 1,224 rule callbacks when enabled, versus zero callbacks when disabled: a callback-time delta of +7.930 ms. This excludes startup and the cost of creating per-test contexts; those costs were not measured.

## Exceptions

Per-test contexts, CDP protocol tests, and isolated groups can use target-wide commands. Scope those files out with an override. The rule also accepts a context created within a test callback and closed with `await` directly in a `finally` block around the command. Real touch input and per-test `hasTouch` context options are allowed.

## Bypass

Include support modules in the override and audit dynamic CDP method names and helper exemptions. The rule resolves local constants but cannot identify a dynamic method or prove the origin of every `send` receiver. Check shared-target behavior with a fixture that samples pointer and viewport state across tests.
