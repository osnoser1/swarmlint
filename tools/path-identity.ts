import assert from "node:assert/strict";
import { realpathSync } from "node:fs";

import { isInside } from "../packages/swarmready-tools/src/shared/path-identity.ts";

export function assertInside(child: string, parent: string): void {
  if (!isInside(child, parent))
    assert.fail(
      `${child} (${realpathSync(child)}) is not inside ${parent} (${realpathSync(parent)}).`,
    );
}
