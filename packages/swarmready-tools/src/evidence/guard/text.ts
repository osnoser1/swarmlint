import { DECRYPT } from "./alternatives.ts";
import type { ContentRule } from "./policy.ts";

const QUOTE_BYTES = 256;

/**
 * Find a head token followed by its data token outside quoted identifiers,
 * with no semicolon between them. Each head starts its own candidate, so a
 * head inside a literal or identifier cannot hide a later real header.
 * Candidates in the same state behave alike, so one pass keeps one unquoted
 * candidate and one per open quote. Single quotes cannot occur between a
 * header and its data. A quote open for more than 256 bytes is not an
 * identifier, so it stops hiding tokens. A header longer than the 4 KiB
 * core overlap can escape a cross-window match.
 */
function bulkStatement(text: string, tokens: RegExp, head: string): boolean {
  let unquoted = false;
  const quotes = ['"', "`"].map((mark) => ({ mark, openedAt: -1 }));
  for (let match = tokens.exec(text); match !== null; match = tokens.exec(text)) {
    const token = match[0].toLowerCase();
    let sees = unquoted;
    unquoted = false;
    for (const quote of quotes) {
      if (quote.openedAt < 0) continue;
      if (match.index - quote.openedAt > QUOTE_BYTES) {
        sees = true;
        quote.openedAt = -1;
      } else if (token === quote.mark) {
        unquoted = true;
        quote.openedAt = -1;
      }
    }
    const opening = quotes.find((quote) => quote.mark === token);
    if (opening) {
      if (sees) opening.openedAt = match.index;
    } else if (token.startsWith(head)) {
      const target = match.index + token.length;
      unquoted =
        head !== "copy" ||
        !(text.startsWith("...", target) || text.startsWith("\xe2\x80\xa6", target));
    } else if (sees && token !== ";") {
      if (/\s/u.test(text.charAt(match.index - 1))) return true;
      unquoted = true;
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
    matches: (text) => bulkStatement(text, /[;"`]|\bCOPY\s+|\bFROM\s+stdin\s*;/giu, "copy"),
  },
  {
    id: "content.sql-insert",
    matches: (text) =>
      bulkStatement(
        text,
        /[;"`]|\bINSERT\s+INTO\s|\bVALUES\s*\(\s*(?![$?:@]|%\(|%s)([^\s%,)]|%[^\s])/giu,
        "insert",
      ),
  },
  {
    id: "content.database-uri",
    alternative: "Redact the database credentials and submit the sanitized file.",
    // The parameter check is cheap and runs first. The scheme scan backtracks
    // up to 512 bytes per scheme match.
    matches: (text) =>
      /\b(postgres(ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver|cockroachdb|couchbases?)(\+[a-z0-9_]+)?:\/\/[^:\s/@?#<>"']*:[^\s/@?#<>"']+@/iu.test(
        text,
      ) ||
      (/[?&;]password=[^\s&;#"'<>]/iu.test(text) &&
        /\b(postgres(ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver|cockroachdb|couchbases?)(\+[a-z0-9_]+)?:\/\/[^\s?;#"'<>]{0,512}[?;]([^\s#"'<>]{0,512}[&;])?password=[^\s&;#"'<>]/iu.test(
          text,
        )),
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
