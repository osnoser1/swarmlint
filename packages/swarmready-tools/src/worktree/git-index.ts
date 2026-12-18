import { createHash } from "node:crypto";

export interface GitIndexEntry {
  readonly ctimeSec: number;
  readonly ctimeNsec: number;
  readonly mtimeSec: number;
  readonly mtimeNsec: number;
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: number;
  readonly oid: string;
  readonly stage: number;
  readonly assumeValid: boolean;
  readonly skipWorktree: boolean;
  readonly intentToAdd: boolean;
  readonly path: string;
}

export type ParseGitIndexResult =
  | {
      readonly ok: true;
      readonly version: 2 | 3 | 4;
      readonly hashAlgorithm: "sha1" | "sha256";
      readonly entries: readonly GitIndexEntry[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Pure-Node read-only Git index binary parser (v2/v3/v4, SHA-1 and SHA-256).
// Fails closed on unsupported versions, corrupt checksums, or split-index (`link`).
export function parseGitIndex(data: Buffer, oidByteLength: 20 | 32): ParseGitIndexResult {
  const hashAlgorithm = oidByteLength === 32 ? "sha256" : "sha1";
  if (data.length < 12 + oidByteLength)
    return { ok: false, reason: "index truncated before header and checksum" };
  if (data[0] !== 0x44 || data[1] !== 0x49 || data[2] !== 0x52 || data[3] !== 0x43)
    return { ok: false, reason: "invalid index magic" };

  const version = data.readUInt32BE(4);
  if (version !== 2 && version !== 3 && version !== 4)
    return { ok: false, reason: "unsupported index version " + String(version) };

  const bodyEnd = data.length - oidByteLength;
  const expectedChecksum = data.subarray(bodyEnd);
  const actualChecksum = createHash(hashAlgorithm).update(data.subarray(0, bodyEnd)).digest();
  if (!actualChecksum.equals(expectedChecksum))
    return { ok: false, reason: "index checksum mismatch" };

  const entryCount = data.readUInt32BE(8);
  const entries: GitIndexEntry[] = [];
  let offset = 12;
  let prevPath = "";

  for (let i = 0; i < entryCount; i++) {
    const entryStart = offset;
    const fixedSize = 40 + oidByteLength + 2;
    if (offset + fixedSize > bodyEnd) return { ok: false, reason: "truncated index entry header" };

    const ctimeSec = data.readUInt32BE(offset);
    const ctimeNsec = data.readUInt32BE(offset + 4);
    const mtimeSec = data.readUInt32BE(offset + 8);
    const mtimeNsec = data.readUInt32BE(offset + 12);
    const dev = data.readUInt32BE(offset + 16);
    const ino = data.readUInt32BE(offset + 20);
    const mode = data.readUInt32BE(offset + 24);
    const uid = data.readUInt32BE(offset + 28);
    const gid = data.readUInt32BE(offset + 32);
    const size = data.readUInt32BE(offset + 36);
    const oid = data.subarray(offset + 40, offset + 40 + oidByteLength).toString("hex");
    const flags = data.readUInt16BE(offset + 40 + oidByteLength);
    offset += fixedSize;

    const assumeValid = (flags & 0x8000) !== 0;
    const extended = (flags & 0x4000) !== 0;
    const stage = (flags >> 12) & 0x3;
    const nameLen = flags & 0x0fff;
    let skipWorktree = false;
    let intentToAdd = false;

    if (extended) {
      if (version < 3 || offset + 2 > bodyEnd)
        return { ok: false, reason: "invalid extended flags in index" };
      const extFlags = data.readUInt16BE(offset);
      offset += 2;
      intentToAdd = (extFlags & 0x2000) !== 0;
      skipWorktree = (extFlags & 0x4000) !== 0;
    }

    let path: string;
    if (version === 4) {
      // Git offset varint encoding for number of bytes stripped from previous path.
      // Use BigInt and cap byte count so strip counts >= 2^31 cannot wrap in int32.
      if (offset >= bodyEnd) return { ok: false, reason: "truncated v4 varint" };
      let byte = data[offset++] ?? 0;
      let stripCount = BigInt(byte & 0x7f);
      let varintBytes = 1;
      while ((byte & 0x80) !== 0) {
        if (varintBytes >= 10) return { ok: false, reason: "over-long v4 varint" };
        if (offset >= bodyEnd) return { ok: false, reason: "truncated v4 varint continuation" };
        byte = data[offset++] ?? 0;
        varintBytes += 1;
        stripCount = ((stripCount + 1n) << 7n) | BigInt(byte & 0x7f);
      }
      const nul = data.indexOf(0, offset);
      if (nul < 0 || nul >= bodyEnd) return { ok: false, reason: "unterminated v4 path" };
      const suffixBytes = data.subarray(offset, nul);
      offset = nul + 1;
      const prevBytes = Buffer.from(prevPath, "utf8");
      if (stripCount > BigInt(prevBytes.length))
        return { ok: false, reason: "invalid v4 strip count" };
      const strip = Number(stripCount);
      const combined = Buffer.concat([
        prevBytes.subarray(0, prevBytes.length - strip),
        suffixBytes,
      ]);
      try {
        path = utf8.decode(combined);
      } catch {
        return { ok: false, reason: "non-UTF-8 v4 index path" };
      }
    } else {
      const nul = data.indexOf(0, offset);
      if (nul < 0 || nul >= bodyEnd) return { ok: false, reason: "unterminated index path" };
      const pathBytes = data.subarray(offset, nul);
      if (nameLen < 0x0fff && pathBytes.length !== nameLen)
        return { ok: false, reason: "index path length mismatch" };
      try {
        path = utf8.decode(pathBytes);
      } catch {
        return { ok: false, reason: "non-UTF-8 index path" };
      }
      offset = nul + 1;
      // Entries in v2/v3 are NUL-padded to an 8-byte boundary from entryStart.
      const consumed = offset - entryStart;
      const pad = (8 - (consumed % 8)) % 8;
      if (offset + pad > bodyEnd) return { ok: false, reason: "truncated index entry padding" };
      offset += pad;
    }

    prevPath = path;
    entries.push({
      ctimeSec,
      ctimeNsec,
      mtimeSec,
      mtimeNsec,
      dev,
      ino,
      mode,
      uid,
      gid,
      size,
      oid,
      stage,
      assumeValid,
      skipWorktree,
      intentToAdd,
      path,
    });
  }

  // Parse trailing extensions and fail closed on split-index (`link`).
  while (offset < bodyEnd) {
    if (offset + 8 > bodyEnd) return { ok: false, reason: "truncated index extension header" };
    const sig = data.subarray(offset, offset + 4).toString("latin1");
    const extLen = data.readUInt32BE(offset + 4);
    offset += 8;
    if (sig === "link") return { ok: false, reason: "split-index" };
    if (offset + extLen > bodyEnd) return { ok: false, reason: "truncated index extension body" };
    offset += extLen;
  }

  return { ok: true, version, hashAlgorithm, entries };
}

export function gitBlobHash(content: Buffer, hashAlgorithm: "sha1" | "sha256"): string {
  const header = Buffer.from("blob " + String(content.length) + "\0", "utf8");
  return createHash(hashAlgorithm).update(header).update(content).digest("hex");
}
