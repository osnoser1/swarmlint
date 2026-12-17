import { createHash } from "node:crypto";
import { basename } from "node:path";

import { sharedAdmins } from "./identity.ts";

// Split on ASCII delimiters before decoding. Invalid values are display-only.
function decode(raw: string) {
  const bytes = Buffer.from(raw, "latin1");
  const value = bytes.toString("utf8");
  const valid = Buffer.from(value).equals(bytes);
  return { valid, value: valid ? value : "bytes:" + bytes.toString("hex") };
}

// Decode the listing and inspect its checkout pointers for shared administration.
export function registrations(bytes: Buffer): Registration[] {
  const names = new Map<string, number>();
  const entries = bytes
    .toString("latin1")
    .split("\0\0")
    .filter(Boolean)
    .map((record, index) => {
      const [first = "", ...fields] = record.split("\0");
      if (!first.startsWith("worktree ")) throw new Error("Invalid Git worktree registration");
      const raw = first.slice(9);
      const path = decode(raw);
      const name = decode(basename(raw)).value;
      names.set(name, (names.get(name) ?? 0) + 1);
      const branch = decode(
        fields.find((f) => f.startsWith("branch refs/heads/"))?.slice(18) ?? "",
      );
      return {
        raw,
        name,
        path: path.value,
        branch: branch.value || null,
        head: fields.find((f) => f.startsWith("HEAD "))?.slice(5) ?? "",
        primary: index === 0,
        pathValid: path.valid,
        valid: path.valid && branch.valid,
        locked: fields.some((f) => f === "locked" || f.startsWith("locked ")),
        prunable: fields.some((f) => f === "prunable" || f.startsWith("prunable ")),
      };
    });
  const { shared, lockedTargets, unknownAt } = sharedAdmins(entries);
  // Name the checkout whose lookup left admin sharing unknown.
  const adminUnknownAt = unknownAt === undefined ? undefined : entries[unknownAt]?.path;
  const issued = new Set<string>();
  return entries.map(({ name, raw, ...entry }, index) => {
    const sharedAdmin = shared.has(index);
    const lockedTarget = lockedTargets.get(index);
    const registration = { ...entry, sharedAdmin, lockedTarget, adminUnknownAt };
    if (names.get(name) === 1) return { ...registration, id: name };
    const suffix =
      "~" + createHash("sha256").update(Buffer.from(raw, "latin1")).digest("hex").slice(0, 12);
    const base = name + suffix;
    let id = base;
    // A repeated path produces the same hash. Use its position in this listing
    // to distinguish display IDs while reserving all unmodified names.
    for (let ordinal = index + 1; names.has(id) || issued.has(id); ordinal++)
      id = base + "~" + ordinal;
    issued.add(id);
    return { ...registration, id };
  });
}
export interface Registration {
  id: string;
  path: string;
  branch: string | null;
  head: string;
  primary: boolean;
  pathValid: boolean;
  valid: boolean;
  locked: boolean;
  prunable: boolean;
  sharedAdmin: boolean;
  lockedTarget?: string | undefined;
  adminUnknownAt?: string | undefined;
}
