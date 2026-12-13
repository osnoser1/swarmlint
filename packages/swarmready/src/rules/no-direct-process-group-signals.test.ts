import { test } from "node:test";

import fc from "fast-check";

import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-direct-process-group-signals");
const fix = "Use the repository's signalGroup function";

rule.invalid("flags a negated PID", "process.kill(-pid, 'SIGTERM');", fix);
rule.invalid("flags a negative literal and computed access", "process['kill'](-42);", fix);
rule.invalid("flags globalThis process", "globalThis.process.kill(-pid, 0);", fix);
rule.invalid(
  "flags aliased Node module imports",
  "import proc from 'node:process';\r\nproc.kill(-pid);",
  fix,
);
rule.invalid(
  "flags named Node imports",
  "import { kill as send } from 'process'; send(-pid);",
  fix,
);
rule.invalid(
  "flags namespace imports",
  "import * as proc from 'node:process'; proc.kill(-pid);",
  fix,
);
rule.valid("allows the owner wrapper", "signalGroup(pid, 'SIGTERM');");
rule.valid("allows a positive PID liveness probe", "process.kill(pid, 0);");
rule.valid("checks only the PID argument", "process.kill(pid, -signal);");
rule.valid("allows unrelated shadowed bindings", "function halt(process) { process.kill(-pid); }");
rule.valid("allows lookalike imports", "import { kill } from './queue'; kill(-pid);");

void test("distinguishes negated process IDs from single-process probes", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 2_147_483_647 }), (pid) => {
      rule.expectInvalid(`process.kill(-${pid}, 0);`, fix);
      rule.expectValid(`process.kill(${pid}, 0);`);
    }),
    { seed: 13_431, numRuns: 6 },
  );
});
