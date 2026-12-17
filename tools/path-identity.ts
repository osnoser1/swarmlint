import assert from "node:assert/strict";
import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";

// Compare directories by identity, never by spelling: a path may pass through
// a symlink, end in "/." or "/", or be relative. Resolve the child, then walk
// its ancestors and match the parent's device and inode.
export function assertInside(child: string, parent: string): void {
  const target = statSync(parent, { bigint: true });
  let current = realpathSync(child);
  for (let up = dirname(current); up !== current; up = dirname(current)) {
    current = up;
    const info = statSync(current, { bigint: true });
    if (info.dev === target.dev && info.ino === target.ino) return;
  }
  assert.fail(
    `${child} (${realpathSync(child)}) is not inside ${parent} (${realpathSync(parent)}).`,
  );
}
