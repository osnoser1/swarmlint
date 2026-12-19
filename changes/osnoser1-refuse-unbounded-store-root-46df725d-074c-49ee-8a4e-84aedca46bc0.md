---
package: swarmready-tools
bump: minor
section: Added
---

- Refuse unbounded configured or default HOME evidence store roots under test runners when AGENT_EVIDENCE_ROOT_WITHIN is unset, with an explicit AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS=1 escape hatch, and export isolateEvidenceEnv() from @swarm-ax/swarmready-tools/evidence.
