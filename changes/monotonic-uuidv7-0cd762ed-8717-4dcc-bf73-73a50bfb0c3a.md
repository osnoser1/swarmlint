---
package: swarmready-tools
bump: patch
section: Fixed
---

- Generate UUIDv7 IDs that increase monotonically within the process, so run and pin IDs created in the same millisecond, or after the clock goes back, keep their creation order.
