import { DECRYPT } from "./alternatives.ts";
import type { ContentRule } from "./policy.ts";

// Track the statement head and quoted identifiers with one pass over tokens.
// A header longer than the 4 KiB core overlap can escape a cross-window match.
function bulkStatement(text: string, tokens: RegExp, head: string): boolean {
  let started = false;
  let quote = "";
  for (let match = tokens.exec(text); match !== null; match = tokens.exec(text)) {
    const token = match[0].toLowerCase();
    if (quote !== "") {
      if (token === quote) quote = "";
    } else if (token === '"' || token === "`" || token === "'") {
      if (started) quote = token;
    } else if (token === ";") {
      started = false;
    } else if (token.startsWith(head)) {
      const target = match.index + token.length;
      started =
        head !== "copy" ||
        !(text.startsWith("...", target) || text.startsWith("\xe2\x80\xa6", target));
    } else if (started && /\s/u.test(text.charAt(match.index - 1))) {
      return true;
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
      /-- (MySQL|MariaDB) dump[^a-z0-9_]/iu.test(text) ||
      (final && /-- (MySQL|MariaDB) dump$/iu.test(text)),
  },
  {
    id: "content.sql-copy",
    matches: (text) => bulkStatement(text, /[;"'`]|\bCOPY\s+|\bFROM\s+stdin\s*;/giu, "copy"),
  },
  {
    id: "content.sql-insert",
    matches: (text) =>
      bulkStatement(
        text,
        /[;"'`]|\bINSERT\s+INTO\s|\bVALUES\s*\(\s*(?![$?:@]|%\(|%s)([^\s%,)]|%[^\s])/giu,
        "insert",
      ),
  },
  {
    id: "content.database-uri",
    alternative: "Redact the database credentials and submit the sanitized file.",
    matches: (text) =>
      /\b(postgres(ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver|cockroachdb|couchbases?)(\+[a-z0-9_]+)?:\/\/[^:\s/@?#]*:[^\s/@?#]+@/iu.test(
        text,
      ) ||
      /\b(postgres(ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver|cockroachdb|couchbases?)(\+[a-z0-9_]+)?:\/\/[^\s?#"'<>]{0,512}\?([^\s#"'<>]{0,512}&)?password=[^\s&#"'<>]+/iu.test(
        text,
      ),
  },
  {
    id: "content.pem-private-key",
    matches: (text) => /-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY( BLOCK)?-----/u.test(text),
  },
  {
    id: "content.archive.age",
    alternative: DECRYPT,
    matches: (text) =>
      text.includes("age-encryption.org/v1\n") ||
      text.includes("-----BEGIN AGE ENCRYPTED FILE-----"),
  },
  {
    id: "content.archive.openpgp",
    alternative: DECRYPT,
    matches: (text) => text.includes("-----BEGIN PGP MESSAGE-----"),
  },
];
