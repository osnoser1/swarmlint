---
id: process/isolate-browser-touch-media
kind: check
verdict: discourage
status: planned
applies-to: [typescript, chromium, tests, project-specific]
blocking: false
---

## Agent failure it prevents

A touch fixture changes target-wide Chromium pointer settings and leaves a reused page with incorrect media capabilities. An unrelated parallel test can match `:hover` while CSS guarded by hover or fine-pointer media stays inactive.

## Configuration

Keep touch CSS and local media-query simulation scoped to the test document and restore both at teardown. Use Chromium's `Input.dispatchTouchEvent` or the runner's touch-input API for tests that assert actual gestures. Classify `Emulation.setTouchEmulationEnabled` as a target-wide command even when it disables emulation. Restrict it to dedicated setup with a fresh browser context for the test and disposal at teardown.

Use a local guard over browser test and support globs. Probe new files in both scopes. Cover quoted and static-template command literals, document-scoped fixtures, actual touch input, and isolated setup.

## Message contract

Name the target-wide command and its call site. Use the document-scoped fixture for media or dispatch touch events for gesture assertions. For a capability test that needs target emulation, use the dedicated isolated setup.

## Evidence

A sibling repo's PR #1771 (issues #1711 and #1712) fixed hover and two screenshots that each failed in 1 of 3 fresh Chromium runs before and 0 of 3 after. The screenshot diffs were 1,689 and 342 pixels. The modified suites and scope probe passed all 13 targeted tests. [Swarmready #9](https://github.com/swarm-ax/swarmready/issues/9) tracks the portable touch-media check. [Issue #205](https://github.com/swarm-ax/swarmready/issues/205) tracks cross-consumer fixtures and cost.

## Cost

The sibling ran 361 browser tests per successful comparison round and kept the existing screenshot baselines. Runtime of a portable lint check and the cost of spawning additional isolated contexts remain unmeasured. Use document-local fixtures where they cover the existing assertions.

## Exceptions

Allow target-level emulation in a dedicated context when actual browser-reported capabilities are the contract under test. Dispose of the context before reuse of the worker.

### Bypass

Include support code in scope so moving a command behind a wrapper still reports its literal. A literal rule can miss dynamically assembled commands. Keep a behavior fixture that samples pointer and hover media before and after a touch fixture, and retain the existing gesture or computed-style assertions.
