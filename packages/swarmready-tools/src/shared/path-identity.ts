import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";

// A prospective child can have missing components. Resolve its nearest
// existing ancestor, then compare directories by device and inode.
export function isInside(child: string, parent: string): boolean {
  const target = statSync(parent, { bigint: true });
  if (!target.isDirectory()) return false;
  let ancestor = child;
  while (lstatSync(ancestor, { throwIfNoEntry: false }) === undefined) {
    const up = dirname(ancestor);
    if (up === ancestor) return false;
    ancestor = up;
  }
  let current = realpathSync(ancestor);
  if (ancestor === child) {
    const up = dirname(current);
    if (up === current) return false;
    current = up;
  }
  for (;;) {
    const info = statSync(current, { bigint: true });
    if (info.dev === target.dev && info.ino === target.ino) return true;
    const up = dirname(current);
    if (up === current) return false;
    current = up;
  }
}
