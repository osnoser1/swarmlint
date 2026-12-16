import type { ContentRule } from "./policy.ts";

// Track the statement head and quoted identifiers with a single pass over
// tokens. A repeated unmatched COPY or INSERT does not rescan the rest of
// the window for each candidate.
function bulkStatement(text: string, tokens: RegExp, head: string): boolean {
  let started = false;
  let quoted = false;
  for (let match = tokens.exec(text); match !== null; match = tokens.exec(text)) {
    const token = match[0].toLowerCase();
    if (token === '"') {
      if (started) quoted = !quoted;
    } else if (!quoted) {
      if (token === ";") started = false;
      else if (token.startsWith(head)) started = true;
      else if (started && /\s/u.test(text.charAt(match.index - 1))) return true;
    }
  }
  return false;
}

export const textRules: readonly ContentRule[] = [
  {
    id: "content.postgres-dump",
    matches: (text, _offset, final) =>
      /-- PostgreSQL database (cluster )?dump[^a-z0-9_]/iu.test(text) ||
      (final && /-- PostgreSQL database (cluster )?dump$/iu.test(text)),
  },
  {
    id: "content.mysql-dump",
    matches: (text, _offset, final) =>
      /-- MySQL dump[^a-z0-9_]/iu.test(text) || (final && /-- MySQL dump$/iu.test(text)),
  },
  {
    id: "content.sql-copy",
    matches: (text) => bulkStatement(text, /[;"]|\bCOPY\s|\bFROM\s+stdin\s*;/giu, "copy"),
  },
  {
    id: "content.sql-insert",
    matches: (text) => bulkStatement(text, /[;"]|\bINSERT\s+INTO\s|\bVALUES\s*\(/giu, "insert"),
  },
  {
    id: "content.database-uri",
    matches: (text) =>
      /\b(postgres(ql)?|mysql|mariadb|mongodb(\+srv)?|rediss?|mssql|sqlserver|cockroachdb|couchbases?):\/\/[^:\s/@?#]*:[^\s/@?#]+@[^\s/?#@]/iu.test(
        text,
      ),
  },
  {
    id: "content.pem-private-key",
    matches: (text) => /-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----/u.test(text),
  },
];
