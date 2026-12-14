---
id: process/read-only-heartbeat-observers
kind: check
verdict: discourage
status: planned
applies-to: [typescript, sqlite, tests, project-specific]
blocking: false
---

## Agent failure it prevents

A test resets the heartbeat field in a live SQLite row so it can detect the worker's next write. The reset competes for the same write lock and can itself delay the worker or fail with `SQLITE_BUSY`.

## Configuration

Open the observer's connection read-only. Await a committed heartbeat advance as readiness, retain that committed value, then block the calling test thread and require a later committed value from the production worker within the original deadline. Prepare and execute each sample inside the same contention handler. Retry unavailable samples within the existing bound and propagate other errors.

Scope a local guard to live heartbeat test observers and their helpers via repository globs. Exercise the old literal reset, a read-only comparison, a fixture seed before startup, and a scenario that intentionally tests write contention. Add a probe in a new observer file so a renamed helper inherits coverage.

## Message contract

Name the write to the live heartbeat row and point to the consumer's read-only observation helper. Await readiness and compare the next committed sample within the existing deadline.

## Evidence

A sibling repo's PR #1770 (issues #1735 and #1742) changed two heartbeat tests to use committed samples. On Bun 1.4.3, each affected case failed in 1 of 5 fresh runs before the fix and 0 of 5 after. Four guard tests passed, including the real Oxlint scope probe. [Swarmready #7](https://github.com/swarm-ax/swarmready/issues/7) tracks the portable heartbeat check. [Issue #205](https://github.com/swarm-ax/swarmready/issues/205) tracks cross-consumer fixtures and cost.

## Cost

The incident fix kept the original blocked deadline and used the same tests for the before and after measurements. The guard's wall time and false positives outside the sibling repo's schema and globs remain unmeasured. Keep the portable check advisory pending that measurement.

## Exceptions

Allow fixture seeding before the worker starts and deliberate writes in tests asserting writer contention. Keep both outside live observation helpers.

### Bypass

A read-only SQLite handle rejects writes even when SQL is assembled dynamically. Keep a behavior fixture that fails when the production worker is disabled and passes only when it records a later committed value while the caller is blocked. A literal lint rule alone can miss indirect writes or a weakened assertion.
