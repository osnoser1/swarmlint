# AGENTS.md

Replace the placeholders with this repository's commands and document links.

## Checks

- Run `<check command>` before committing.
- Run `<lint command>`, `<test command>`, and `<format check command>` for code changes.
- Keep checks silent on success and report each failure on one line with a fix.

## Rules

- Apply the configured swarmready presets; consult the [rule catalog](https://github.com/swarm-ax/swarmready/tree/main/rules) for guidance and exceptions.
- Store independently edited rules, baselines, and exceptions in separate files; discover them by convention and generate indexes.

## Task references

| Task              | Read                                    |
| ----------------- | --------------------------------------- |
| `<task category>` | `<link to the owning document section>` |

Keep repository-wide invariants here and task-specific procedures in their owning documents.

## Skills

- When editing agent-facing text, use [writing-for-agents](https://github.com/mattpocock/skills); install it with `npx skills add mattpocock/skills --skill writing-for-agents`.
- For delegation, review, and landing, use [agent-orchestration](https://github.com/swarm-ax/agent-orchestration); install it with `npx skills add swarm-ax/agent-orchestration --skill agent-orchestration`.
