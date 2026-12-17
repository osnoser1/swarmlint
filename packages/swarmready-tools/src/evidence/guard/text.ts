import { DECRYPT } from "./alternatives.ts";
import { DEFAULT_PATTERN_BYTES, type ContentRule } from "./policy.ts";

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

function isCredential(value: string, complete: boolean, canRecheck = false): boolean {
  // Defer an unfinished value that can still become exempt only while the URI
  // start survives in the overlap. Otherwise the next window cannot recheck it.
  if (!complete)
    return (
      !canRecheck || !/^(?:<(?:[^<>\s]+>?)?|\$(?:\{(?:[A-Za-z_][A-Za-z0-9_]*\}?)?)?)?$/u.test(value)
    );
  if (value.startsWith("$")) return !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/u.test(value);
  return value.length > 0 && !/^<[^<>\s]+>$/u.test(value);
}

function parameterCredential(uri: string, complete: boolean, canRecheck: boolean): boolean {
  const query = uri.indexOf("?");
  const fields = /[?&;]password=/giu;
  for (let field = fields.exec(uri); field; field = fields.exec(uri)) {
    const jdbc = field[0].startsWith(";");
    if (field[0].startsWith("&") && (query < 0 || field.index < query)) continue;
    const start = fields.lastIndex;
    const terminator = jdbc ? /[&;]/gu : /&/gu;
    terminator.lastIndex = start;
    const end = terminator.exec(uri)?.index ?? uri.length;
    if (isCredential(uri.slice(start, end), complete || end < uri.length, canRecheck)) return true;
  }
  return false;
}

function databaseCredential(text: string, _offset: number, final: boolean): boolean {
  const hasParameters = /[?&;]password=/iu.test(text);
  let at = text.indexOf("@");
  if (at < 0 && !hasParameters) return false;

  const schemes =
    /\b(postgres(ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver|cockroachdb|couchbases?)(\+[a-z0-9_]+)?:(\/\/|\\\/\\\/)/giu;
  let checkedUntil = 0;
  // Reuse the next delimiter across overlapping candidates. Use ASCII
  // whitespace for URI boundaries so Latin-1 windows preserve UTF-8 bytes.
  const stops = /[@\t\n\v\f\r ]/gu;
  let stop = -1;
  for (let scheme = schemes.exec(text); scheme; scheme = schemes.exec(text)) {
    const start = schemes.lastIndex;
    if (at >= 0) {
      if (at < start) at = text.indexOf("@", start);
      const user = /^[^:\t\n\v\f\r /@?#]*:/u.exec(text.slice(start));
      if (user && at >= start) {
        const from = start + user[0].length;
        if (stop < from) {
          stops.lastIndex = from;
          stop = stops.exec(text)?.index ?? text.length;
        }
        if (stop === at && isCredential(text.slice(from, at), true)) return true;
      }
    }

    // A run of repeated schemes shares one parameter scan.
    if (hasParameters && start >= checkedUntil) {
      const uri = /^[^\t\n\v\f\r #]*/u.exec(text.slice(start))?.[0] ?? "";
      checkedUntil = start + uri.length;
      // canRecheck assumes the core 4 KiB overlap. A smaller maxPatternBytes
      // would turn each deferral into a silent accept.
      const canRecheck = text.length - scheme.index <= DEFAULT_PATTERN_BYTES;
      if (parameterCredential(uri, final || checkedUntil < text.length, canRecheck)) return true;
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
  // Refuse a listed database URI with a nonempty password in userinfo or a
  // ?password=, &password= (query), or ;password= (JDBC) parameter. Userinfo
  // ends at @ or ASCII whitespace. Only @ completes a userinfo password.
  // Parameters end at &, #, ASCII whitespace, or EOF. Only JDBC also ends a value
  // at a semicolon. Exempt only empty values and whole <...> or ${NAME} tokens.
  // Keep every databaseUris row green when changing these delimiters.
  {
    id: "content.database-uri",
    alternative:
      "Redact database credentials before submitting the file. For URI templates, keep each database URI under 4 KiB.",
    matches: databaseCredential,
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
