import { diagnostic } from "../diagnostic.ts";

interface Field {
  value: string;
  line: number;
}

interface Frontmatter {
  fields: Map<string, Field>;
  body: string[];
  bodyLine: number;
}

export function parseFrontmatter(
  text: string,
  pathname: string,
  errors: string[],
): Frontmatter | null {
  const lines = text.split(/\r?\n/u);
  if (lines[0] !== "---") {
    errors.push(
      diagnostic(
        { pathname, line: 1 },
        "schema",
        "missing opening frontmatter delimiter",
        "Add a leading --- line.",
      ),
    );
    return null;
  }
  const end = lines.indexOf("---", 1);
  if (end < 0) {
    errors.push(
      diagnostic(
        { pathname, line: 1 },
        "schema",
        "missing closing frontmatter delimiter",
        "Close frontmatter with a --- line.",
      ),
    );
    return null;
  }

  const fields = new Map<string, Field>();
  for (const [index, raw] of lines.slice(1, end).entries()) {
    const line = index + 2;
    const [, key, rawValue] = /^([a-z][a-z-]*):\s*(.*?)\s*$/u.exec(raw) ?? [];
    if (key === undefined || rawValue === undefined) {
      errors.push(
        diagnostic(
          { pathname, line },
          "schema",
          "frontmatter must use flat key: value entries",
          "Use a lowercase key followed by : and one value.",
        ),
      );
    } else if (fields.has(key)) {
      errors.push(
        diagnostic(
          { pathname, line },
          "schema",
          `duplicate frontmatter key ${key}`,
          `Keep one ${key}: entry.`,
        ),
      );
    } else {
      fields.set(key, { value: rawValue.replace(/\s+#.*$/u, "").trim(), line });
    }
  }
  return { fields, body: lines.slice(end + 1), bodyLine: end + 2 };
}

const required = ["id", "kind", "verdict", "applies-to", "blocking"];
const allowed = new Set([...required, "status", "promote-when", "tracking-issue"]);
const constraints = new Map([
  [
    "kind",
    {
      valid: /^(?:lint|check|ci|template)$/u,
      problem: "kind must be lint, check, ci, or template",
      fix: "Set kind to lint, check, ci, or template.",
    },
  ],
  [
    "verdict",
    {
      valid: /^(?:adopt|strict|discourage|avoid)$/u,
      problem: "verdict must be adopt, strict, discourage, or avoid",
      fix: "Set verdict to adopt, strict, discourage, or avoid.",
    },
  ],
  [
    "applies-to",
    {
      valid: /^\[\s*[^\],\s]+(?:\s*,\s*[^\],\s]+)*\s*\]$/u,
      problem: "applies-to must be a non-empty flow list",
      fix: "Use applies-to: [language, framework] with at least one item.",
    },
  ],
  [
    "blocking",
    {
      valid: /^(?:true|false)$/u,
      problem: "blocking must be true or false",
      fix: "Set blocking: true or blocking: false.",
    },
  ],
  [
    "status",
    {
      valid: /^planned$/u,
      problem: "status only supports planned",
      fix: "Set status: planned or remove the status key.",
    },
  ],
]);

export function validateFields(
  fields: Map<string, Field>,
  pathname: string,
  expectedId: string | undefined,
): string[] {
  const errors: string[] = [];
  for (const [key, { line }] of fields) {
    if (!allowed.has(key)) {
      errors.push(
        diagnostic(
          { pathname, line },
          "schema",
          `unknown frontmatter key ${key}`,
          "Remove the key; only id, kind, verdict, applies-to, blocking, status, promote-when, and tracking-issue are supported.",
        ),
      );
    }
  }
  for (const key of required) {
    if (!fields.has(key)) {
      errors.push(
        diagnostic(
          { pathname, line: 1 },
          "schema",
          `missing required frontmatter key ${key}`,
          `Add ${key}: with a valid value to frontmatter.`,
        ),
      );
    }
  }

  if (fields.get("verdict")?.value === "strict") {
    for (const key of ["promote-when", "tracking-issue"]) {
      const field = fields.get(key);
      if (
        field?.value === undefined ||
        field.value === "" ||
        /^<.*>$/u.test(field.value) ||
        (key === "tracking-issue" &&
          !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/\d+$/u.test(field.value))
      ) {
        errors.push(
          diagnostic(
            { pathname, line: field?.line ?? 1 },
            "schema",
            `missing or invalid ${key}`,
            key === "tracking-issue"
              ? "Add tracking-issue: with a GitHub issue URL."
              : "Add promote-when: with a measurable promotion criterion.",
          ),
        );
      }
    }
  }
  const verdict = fields.get("verdict")?.value;
  if (verdict !== "strict" && verdict !== "adopt") {
    for (const key of ["promote-when", "tracking-issue"]) {
      const field = fields.get(key);
      if (field !== undefined) {
        errors.push(
          diagnostic(
            { pathname, line: field.line },
            "schema",
            `${key} only applies to strict entries`,
            `Remove ${key}: or set verdict: strict.`,
          ),
        );
      }
    }
  }
  const blocking = fields.get("blocking");
  if (
    fields.get("kind")?.value === "lint" &&
    fields.get("verdict")?.value === "adopt" &&
    blocking?.value === "false"
  ) {
    errors.push(
      diagnostic(
        { pathname, line: blocking.line },
        "schema",
        "adopt lint entries must be blocking",
        "Set blocking: true.",
      ),
    );
  }
  const id = fields.get("id");
  if (expectedId !== undefined && id?.value !== expectedId) {
    errors.push(
      diagnostic(
        { pathname, line: id?.line ?? 1 },
        "schema",
        `id must match path (${expectedId})`,
        `Set id: ${expectedId}.`,
      ),
    );
  }
  for (const [key, { valid, problem, fix }] of constraints) {
    const field = fields.get(key);
    if (field !== undefined && !valid.test(field.value)) {
      errors.push(diagnostic({ pathname, line: field.line }, "schema", problem, fix));
    }
  }
  return errors;
}
