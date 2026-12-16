import type { PathRule } from "./policy.ts";

export const pathRules: readonly PathRule[] = [
  { id: "path.env", matches: (path) => path.split("/").some((part) => part.startsWith(".env")) },
  { id: "path.secrets", matches: (path) => path.split("/").includes(".secrets") },
  { id: "path.private-key", matches: (path) => /\.(key|pem|p12|pfx|jks|keystore)$/u.test(path) },
  {
    id: "path.database",
    matches: (path) =>
      /(^|\/)(pg_version|wiredtiger|mongod\.lock)$/u.test(path) ||
      path.split("/").includes("pg_wal") ||
      /\.sqlite[^/]*$|\.(db-wal|dump|bak|sql|bson)$/u.test(path),
  },
  {
    id: "path.opaque",
    matches: (path) =>
      /\.(zip|tar|gz|bz2|xz|zst|7z|rar|age|gpg)$/u.test(path) ||
      /\.(docx|docm|dotx|dotm|xlsx|xlsm|xlsb|xltx|xltm|xlam|pptx|pptm|potx|potm|ppsx|ppsm|ppam)$/u.test(
        path,
      ),
  },
];
