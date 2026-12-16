import { DECRYPT, UNPACK } from "./alternatives.ts";
import type { PathRule } from "./policy.ts";

export const pathRules: readonly PathRule[] = [
  { id: "path.env", matches: (path) => path.split("/").some((part) => part.startsWith(".env")) },
  { id: "path.secrets", matches: (path) => path.split("/").includes(".secrets") },
  {
    id: "path.private-key",
    matches: (path) => /\.(key|pem|p12|pfx|jks|keystore|ppk)$/u.test(path),
  },
  {
    id: "path.database",
    matches: (path) =>
      /(^|\/)(pg_version|wiredtiger|mongod\.lock)$/u.test(path) ||
      /(^|\/)pg_(wal|xlog)(\/|$)/u.test(path) ||
      // SQLite sidecars keep the database name, which can lack an extension.
      /-(journal|wal|shm)$/u.test(path) ||
      /\.(sqlite\d*|dump|bak|sql|bson|rdb|wt)$/u.test(path),
  },
  {
    id: "path.opaque",
    alternative: DECRYPT,
    matches: (path) => /\.(age|gpg|pgp)$/u.test(path),
  },
  {
    id: "path.opaque",
    alternative: UNPACK,
    matches: (path) =>
      /\.(zip|tar|gz|bz2|xz|zst|7z|rar|lz4|lzma|z|lz|br)$/u.test(path) ||
      /\.(docx|docm|dotx|dotm|xlsx|xlsm|xlsb|xltx|xltm|xlam|pptx|pptm|potx|potm|ppsx|ppsm|ppam)$/u.test(
        path,
      ),
  },
];
