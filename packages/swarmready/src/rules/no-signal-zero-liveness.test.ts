import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-signal-zero-liveness");
const fix = "Await the child's exit or use process inspection that rejects zombies";

for (const source of [
  "process.kill(pid, 0);",
  'globalThis["process"]["kill"](-pid, -0);',
  'import { kill as signal } from "node:process"; signal(pid, +0);',
  'import * as proc from "process"; const signal = 0 as const; proc.kill(pid, signal);',
  'import proc from "node:process"; proc.kill(pid, 0);',
  'const { kill: probe } = require("node:process"); probe(pid, 0);',
]) {
  rule.invalid(source, source, fix);
}

rule.valid("termination and default signal", 'process.kill(pid, "SIGTERM"); process.kill(pid);');
rule.valid("shadowed process", "function stop(process) { process.kill(pid, 0); }");
rule.valid("ordinary event waiting", 'await once(child, "exit");');
