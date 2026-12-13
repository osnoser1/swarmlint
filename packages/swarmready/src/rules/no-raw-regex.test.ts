import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-raw-regex");
const fix = "Use the compatibility wrapper";

rule.invalid("flags a regex literal", "value.match(/pattern/u);", fix);
rule.invalid("flags constructor calls", "new RegExp('a'); RegExp('b');", fix);
rule.invalid("flags globalThis property access", "new globalThis['RegExp']('a');", fix);
rule.invalid("flags constructor aliases at acquisition", "const R = RegExp; new R('a');", fix);
rule.invalid("flags destructuring aliases", "const { RegExp: R } = globalThis;", fix);
rule.invalid("guards match with a string", "text.match('pattern');", fix);
rule.invalid("guards search with a string", "text.search('pattern');", fix);
rule.invalid("guards matchAll with a template", "text.matchAll(`pattern`);", fix);
rule.invalid("guards split with a string", "text.split('pattern');", fix);
rule.invalid("guards replace with a string", "text['replace']('pattern', 'b');", fix);
rule.invalid("guards replaceAll with a string", "text.replaceAll('pattern', 'b');", fix);
rule.invalid("handles CRLF between calls", "text.indexOf('a');\r\nRegExp('b');", fix);

rule.valid("allows the compatibility wrapper", "pythonRegex('a').search(text);");
rule.valid("allows a wrapper pattern operand", "text.match(pythonRegex('a'));");
rule.valid(
  "allows strings outside pattern positions",
  "text.indexOf('a'); matcher.replace(value, 'a');",
);
rule.valid("allows an omitted or undefined pattern", "text.split(); text.split(undefined);");
rule.valid(
  "allows shadowed constructors and objects",
  "function f(RegExp, globalThis) { new RegExp('a'); globalThis.RegExp('b'); }",
);
rule.valid(
  "allows unrelated property names and type positions",
  "const x = { RegExp: custom }; x.RegExp('a'); let pattern: RegExp;",
);
