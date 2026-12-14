# Survey consumer repositories

On {{DATE}}, read the local repo paths from {{CONSUMERS_FILE}}. Start with the researcher instructions in the deep-research skill. Run `research:inventory` over the cached remote default branches. Keep the list and results private and leave checkouts untouched.

Inventory parses JavaScript and TypeScript configs without executing them. Confirm explicit rule options, override file globs, JS plugin rules, compiler flags, and suppression counts with and without reasons. Check the reported fixture config paths when comparing enabled rules. Review dynamic and inherited configs that inventory could not resolve. Spot-check custom architecture checks, test controls, generated-file policies, and CI or landing guardrails. Cite the pinned paths, quantify observed outcomes where possible, and record examples of friction, rollback, and actionable diagnostics.

Compare practices across consumers. Separate reusable mechanisms from local domain constraints. Write `{{OUT_DIR}}/consumer-survey.md` and keep inventory JSON alongside it. Mask private consumer identities in any proposed public evidence.
