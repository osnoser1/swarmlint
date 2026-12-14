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

The sibling ran 361 browser tests per successful comparison round and kept the existing screenshot baselines. A separate replay with Chromium 156.0.8078.4 reproduced loss of fine-pointer and hover media and the computed hover color after the raw command. On a fresh page, the document-scoped helper changed touch CSS, preserved mouse media and restored the CSS on teardown. A separate disposable context reported coarse pointer and received a trusted touch event. The original page's media and hover color stayed intact before and after disposal.

On a 12-file paired isolation fixture with one lint thread, Oxlint 1.97.0 took a median 69.5 ms with the touch check disabled and 75.9 ms enabled, over 11 interleaved runs per setting after warm-up. The paired median delta was +5.8 ms. The median `--debug timings` callback total was 0.128 ms over 14 calls when enabled and zero when disabled.

The sibling's globs picked up a new browser test and support file automatically. The check produced four findings: two expected raw commands and two false positives for a disposable context and a plain command-name string. It accepted document-scoped CSS and real touch dispatch and missed the assembled command. A portable check still needs a verified isolated-setup boundary and a second consumer. The runtime cost of additional browser contexts remains unmeasured.

## Exceptions

Allow target-level emulation in a dedicated context when actual browser-reported capabilities are the contract under test. Dispose of the context before reuse of the worker.

## Bypass

Include support code in scope so moving a command behind a wrapper still reports its literal. A literal rule can miss dynamically assembled commands. Keep a behavior fixture that samples pointer and hover media before and after a touch fixture, and retain the existing gesture or computed-style assertions.
