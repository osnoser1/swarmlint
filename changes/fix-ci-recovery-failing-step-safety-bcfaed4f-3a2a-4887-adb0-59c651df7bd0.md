---
bump: patch
section: Fixed
---

- Retry transient CI failures only when each failed job has transient evidence in its failing steps and the workflow run is still current.
