# Synthesize the research

After the three tracks finish for {{DATE}}, follow the report-writer instructions in the deep-research skill. Read the notes and source logs under {{OUT_DIR}}.

Prioritize recommendations by measured benefit, violation count, false positives, and rollout cost. For each recommendation, give the exact rule or check, supported config, failure it prevents, diagnostic next action, and evidence from the target or consumers. Include conflicting evidence, unsupported features, and open implementation work. Distinguish absolute counts from changes over the base, and compare with {{PREVIOUS_RUN_DATE}} using the notes in {{PREVIOUS_OUT_DIR}} where the inputs are comparable.

Use the owner's requested report language and retain technical identifiers verbatim. Cite final URLs and pinned local evidence, identify unverified claims, and write `{{OUT_DIR}}/report.md`.
