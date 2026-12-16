import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-shared-target-emulation");
const fix = "Use a per-test browser context";
rule.invalid(
  "flags a fresh test",
  `await cdp.send('Emulation.setTouchEmulationEnabled', {});`,
  fix,
);
ruleHarness("no-shared-target-emulation", undefined, false, {
  path: "tests/support/touch.ts",
}).invalid(
  "flags a support module",
  `session.send('Emulation.setEmitTouchEventsForMouse', {});`,
  fix,
);
rule.invalid(
  "flags an inline CDP session",
  `(await page.context().newCDPSession(page)).send('Emulation.clearDeviceMetricsOverride');`,
  fix,
);
rule.invalid(
  "resolves local constants",
  `const method = 'Emulation.setTouchEmulationEnabled'; session.send(method);`,
  fix,
);
rule.valid(
  "allows a disposable context",
  `test("touch", async () => { const context = await browser.newContext({ hasTouch: true }); try { const page = await context.newPage(); const session = await context.newCDPSession(page); await session.send('Emulation.setTouchEmulationEnabled'); } finally { await context.close(); } });`,
);
rule.valid(
  "allows actual touch input",
  `await page.touchscreen.tap(1, 2); await page.dispatchEvent('body', 'touchstart');`,
);
rule.valid("allows unknown methods", `session.send(method);`);
ruleHarness("no-shared-target-emulation", { allowedFunctions: ["restoreMetrics"] }).valid(
  "allows an owned helper",
  `function restoreMetrics() { session.send('Emulation.clearDeviceMetricsOverride'); }`,
);
ruleHarness("no-shared-target-emulation", { allowedFiles: ["tests/support/restore.ts"] }, false, {
  path: "tests/support/restore.ts",
}).valid("allows an owned file", `session.send('Emulation.clearDeviceMetricsOverride');`);
const custom = ruleHarness("no-shared-target-emulation", { methods: ["Emulation.custom"] });
custom.invalid("flags a custom method", `session.send('Emulation.custom');`, fix);
custom.valid("replaces default methods", `session.send('Emulation.setTouchEmulationEnabled');`);
rule.invalid(
  "flags a context without disposal",
  `test('touch', async () => { const context = await browser.newContext(); const session = await context.newCDPSession(page); await session.send('Emulation.setTouchEmulationEnabled'); });`,
  fix,
);
rule.invalid(
  "flags a context shared outside the test",
  `const context = await browser.newContext(); test('touch', async () => { const session = await context.newCDPSession(page); try { await session.send('Emulation.setTouchEmulationEnabled'); } finally { await context.close(); } });`,
  fix,
);
rule.invalid(
  "does not accept a close mentioned in a comment",
  `test('touch', async () => { const context = await browser.newContext(); const session = await context.newCDPSession(page); try { await session.send('Emulation.setTouchEmulationEnabled'); } finally { /* context.close() */ } });`,
  fix,
);

rule.invalid(
  "flags an unawaited context close",
  `test('touch', async () => { const context = await browser.newContext(); const session = await context.newCDPSession(page); try { await session.send('Emulation.setTouchEmulationEnabled'); } finally { context.close(); } });`,
  fix,
);

rule.invalid(
  "flags a static template literal",
  "session.send(`Emulation.setTouchEmulationEnabled`);",
  fix,
);
rule.invalid("flags optional send", `session?.send('Emulation.setTouchEmulationEnabled');`, fix);
ruleHarness("no-shared-target-emulation", { allowedFiles: ["tests/support/restore.ts"] }, false, {
  path: "xtests/support/restore.ts",
}).invalid(
  "requires a directory boundary for allowed files",
  `session.send('Emulation.clearDeviceMetricsOverride');`,
  fix,
);
ruleHarness("no-shared-target-emulation", { allowedFunctions: ["restoreMetrics"] }).valid(
  "allows a configured arrow function",
  `const restoreMetrics = () => session.send('Emulation.clearDeviceMetricsOverride');`,
);
ruleHarness("no-shared-target-emulation", { methods: [] }).valid(
  "allows an empty method list",
  `session.send('Emulation.setTouchEmulationEnabled');`,
);
rule.invalid(
  "flags a stored CDP session",
  `const session = await page.context().newCDPSession(page); session.send('Emulation.setTouchEmulationEnabled');`,
  fix,
);
