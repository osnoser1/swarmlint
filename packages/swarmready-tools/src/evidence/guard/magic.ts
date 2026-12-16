import type { ContentRule } from "./policy.ts";

function magic(id: string, signatures: readonly string[], position = 0): ContentRule {
  return {
    id,
    matches: (text, offset) =>
      offset <= position &&
      signatures.some((signature) => text.startsWith(signature, position - offset)),
  };
}

// Public-key and symmetric session-key packets start binary OpenPGP messages.
// Check the version byte after the packet length to distinguish other binary data.
function openPgpPacket(text: string): boolean {
  const tag = text.charCodeAt(0);
  const newHeader = tag === 0xc1 || tag === 0xc3;
  const oldHeader = (tag >= 0x84 && tag <= 0x87) || (tag >= 0x8c && tag <= 0x8f);
  if (!newHeader && !oldHeader) return false;

  const length = text.charCodeAt(1);
  const oldLengthBytes = [1, 2, 4, 0];
  const lengthBytes = newHeader
    ? length === 255
      ? 5
      : length >= 192 && length < 224
        ? 2
        : 1
    : (oldLengthBytes[tag % 4] ?? 0);
  const version = text.charCodeAt(1 + lengthBytes);
  return tag === 0xc1 || tag < 0x88 ? version === 3 || version === 6 : version >= 4 && version <= 6;
}

export const magicRules: readonly ContentRule[] = [
  magic("content.postgres-binary", ["PGDMP"]),
  magic("content.sqlite", ["SQLite format 3\0"]),
  magic("content.archive.zip", ["PK\x03\x04", "PK\x05\x06", "PK\x07\x08"]),
  magic("content.archive.tar", ["ustar\0", "ustar "], 257),
  magic("content.archive.gzip", ["\x1f\x8b\x08"]),
  {
    id: "content.archive.bzip2",
    matches: (text, offset) => offset === 0 && /^BZh[1-9]/u.test(text),
  },
  magic("content.archive.xz", ["\xfd7zXZ\0"]),
  {
    id: "content.archive.zstd",
    matches: (text, offset) =>
      offset === 0 &&
      (text.startsWith("\x28\xb5\x2f\xfd") ||
        (text.charCodeAt(0) >= 0x50 &&
          text.charCodeAt(0) <= 0x5f &&
          text.startsWith("\x2a\x4d\x18", 1))),
  },
  magic("content.archive.7zip", ["7z\xbc\xaf\x27\x1c"]),
  magic("content.archive.rar", ["Rar!\x1a\x07\x00", "Rar!\x1a\x07\x01\x00"]),
  magic("content.archive.age", ["age-encryption.org/v1\n", "-----BEGIN AGE ENCRYPTED FILE-----"]),
  {
    id: "content.archive.openpgp",
    matches: (text, offset) =>
      offset === 0 && (text.startsWith("-----BEGIN PGP MESSAGE-----") || openPgpPacket(text)),
  },
];
