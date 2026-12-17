import { DECRYPT, UNPACK } from "./alternatives.ts";
import type { HeaderRule } from "./policy.ts";

function magic(
  id: string,
  signatures: readonly string[],
  alternative?: string,
  position = 0,
): HeaderRule {
  return {
    id,
    ...(alternative === undefined ? {} : { alternative }),
    bytes: position + Math.max(...signatures.map((signature) => signature.length)),
    matches: (prefix) => signatures.some((signature) => prefix.startsWith(signature, position)),
  };
}

// OpenPGP packet framing (RFC 9580 §4.2). Check lengths and the first
// body octet to distinguish these packet types from unrelated binary data.
function openPgpPacket(prefix: string): number {
  const first = prefix.charCodeAt(0);
  if ((first & 0x80) === 0) return 0;
  const current = (first & 0x40) !== 0;
  const tag = current ? first & 0x3f : (first >> 2) & 0x0f;
  if (tag !== 1 && tag !== 3 && tag !== 5 && tag !== 8) return 0;

  const lengthType = current ? prefix.charCodeAt(1) : first & 3;
  let body = 1;
  let length = 0;
  if (current && lengthType >= 192 && lengthType < 224) {
    body = 3;
    length = (lengthType - 192) * 256 + prefix.charCodeAt(2) + 192;
  } else if (current && lengthType >= 224 && lengthType < 255) {
    if (tag !== 8 || lengthType < 233) return 0;
    body = 2;
    length = 2 ** (lengthType - 224);
  } else if (!current && lengthType === 3) {
    if (tag !== 8) return 0;
    length = Number.POSITIVE_INFINITY;
  } else {
    const lengthBytes = current ? (lengthType === 255 ? 4 : 1) : 2 ** lengthType;
    const start = current && lengthType === 255 ? 2 : 1;
    body = start + lengthBytes;
    for (let i = start; i < body; i++) length = length * 256 + prefix.charCodeAt(i);
  }

  const version = prefix.charCodeAt(body);
  if (tag === 1 && ((length >= 10 && version === 3) || (length >= 3 && version === 6))) return tag;
  if (tag === 3 && length >= 3 && version >= 4 && version <= 6) return tag;
  if (tag === 5 && length >= 8 && (version === 3 || version === 4 || version === 6)) return tag;
  if (tag === 8 && length >= 2 && version >= 0 && version <= 3) return tag;
  return 0;
}

// LZMA Alone has no fixed magic. Recognize streamed headers with a valid
// properties byte, an encoder-sized dictionary, and an unknown output size.
function streamedLzma(prefix: string): boolean {
  if (prefix.length < 13 || prefix.charCodeAt(0) >= 225 || !prefix.startsWith("\xff".repeat(8), 5))
    return false;
  const dictionary =
    prefix.charCodeAt(1) +
    prefix.charCodeAt(2) * 256 +
    prefix.charCodeAt(3) * 65536 +
    prefix.charCodeAt(4) * 16777216;
  for (let size = 4096; size <= 2 ** 31; size *= 2) {
    if (dictionary === size || dictionary === size * 1.5) return true;
  }
  return false;
}

export const magicRules: readonly HeaderRule[] = [
  magic("content.postgres-binary", ["PGDMP"]),
  magic("content.sqlite", ["SQLite format 3\0"]),
  magic("content.sqlite-wal", ["\x37\x7f\x06\x82", "\x37\x7f\x06\x83"]),
  magic("content.sqlite-journal", ["\xd9\xd5\x05\xf9\x20\xa1\x63\xd7"]),
  { id: "content.redis", bytes: 9, matches: (prefix) => /^REDIS[0-9]{4}/u.test(prefix) },
  magic("content.archive.zip", ["PK\x03\x04", "PK\x05\x06", "PK\x07\x08"], UNPACK),
  magic("content.archive.tar", ["ustar\0", "ustar "], UNPACK, 257),
  magic("content.archive.gzip", ["\x1f\x8b\x08"], UNPACK),
  {
    id: "content.archive.bzip2",
    alternative: UNPACK,
    bytes: 4,
    matches: (prefix) => /^BZh[1-9]/u.test(prefix),
  },
  magic("content.archive.xz", ["\xfd7zXZ\0"], UNPACK),
  {
    id: "content.archive.zstd",
    alternative: UNPACK,
    bytes: 4,
    matches: (prefix) =>
      prefix.startsWith("\x28\xb5\x2f\xfd") ||
      (prefix.charCodeAt(0) >= 0x50 &&
        prefix.charCodeAt(0) <= 0x5f &&
        prefix.startsWith("\x2a\x4d\x18", 1)),
  },
  magic("content.archive.7zip", ["7z\xbc\xaf\x27\x1c"], UNPACK),
  magic("content.archive.rar", ["Rar!\x1a\x07\x00", "Rar!\x1a\x07\x01\x00"], UNPACK),
  magic("content.archive.lz4", ["\x04\x22\x4d\x18", "\x02\x21\x4c\x18"], UNPACK),
  magic("content.archive.lzip", ["LZIP\x01"], UNPACK),
  {
    id: "content.archive.compress",
    alternative: UNPACK,
    bytes: 3,
    matches(prefix) {
      const flags = prefix.charCodeAt(2);
      const bits = flags % 32;
      return prefix.startsWith("\x1f\x9d") && (flags & 0x60) === 0 && bits >= 9 && bits <= 16;
    },
  },
  {
    id: "content.archive.lzma",
    alternative: UNPACK,
    bytes: 13,
    matches: streamedLzma,
  },
  {
    id: "content.openpgp-secret-key",
    bytes: 7,
    matches: (prefix) => openPgpPacket(prefix) === 5,
  },
  {
    id: "content.archive.openpgp",
    alternative: DECRYPT,
    bytes: 7,
    matches(prefix) {
      const tag = openPgpPacket(prefix);
      return tag === 1 || tag === 3 || tag === 8;
    },
  },
];
