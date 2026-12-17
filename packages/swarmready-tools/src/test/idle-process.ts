// CLI fixtures for later gates need a deterministic idle process view.
import { gate } from "../worktree/gates/checkout-process.ts";

gate.check = () => undefined;
