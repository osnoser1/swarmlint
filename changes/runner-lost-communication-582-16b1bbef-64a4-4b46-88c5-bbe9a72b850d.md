---
package: swarmready
bump: patch
section: Fixed
---

- Recognize the named runner form of the lost-communication message, such as `The hosted runner: <name> lost communication with the server.`, as an infrastructure failure in CI recovery.
