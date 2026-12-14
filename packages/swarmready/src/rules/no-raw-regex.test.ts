import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-raw-regex");
const fix = "Use the project's compatibility wrapper for pattern matching";
const literalFix = "Use a named string constant";

rule.invalid("flags a regex literal", "value.match(/pattern/u);", fix);
rule.invalid("flags constructor calls", "new RegExp('a'); RegExp('b');", fix);
rule.invalid("flags globalThis property access", "new globalThis['RegExp']('a');", fix);
rule.invalid("flags the Node global constructor", "global.RegExp('a');", fix);
rule.invalid("flags a browser global constructor", "new window.RegExp('a');", fix);
rule.invalid("flags a worker global constructor", "self['RegExp']('a');", fix);
rule.invalid("flags constructor aliases at acquisition", "const R = RegExp; new R('a');", fix);
rule.invalid("flags destructuring aliases", "const { RegExp: R } = globalThis;", fix);
rule.invalid("flags destructuring from a browser global", "const { RegExp: R } = window;", fix);
rule.invalid("guards match with a string", "text.match('pattern');", fix);
rule.invalid("guards search with a string", "text.search('pattern');", fix);
rule.invalid("guards matchAll with a template", "text.matchAll(`pattern`);", fix);
rule.invalid("names the literal separator repair", "text.split('pattern');", literalFix);
rule.invalid("names the literal search repair", "text['replace']('pattern', 'b');", literalFix);
rule.invalid("names the literal replaceAll repair", "text.replaceAll('pattern', 'b');", literalFix);
rule.invalid("handles CRLF between calls", "text.indexOf('a');\r\nRegExp('b');", fix);

rule.valid("allows the compatibility wrapper", "compatPattern('a').search(text);");
rule.valid("allows a wrapper pattern operand", "text.match(compatPattern('a'));");
rule.valid(
  "allows intentional literal constants",
  "const separator = 'a'; text.split(separator); text.replace(separator, 'b');",
);
rule.valid(
  "allows RegExp instance checks",
  "v instanceof RegExp; v instanceof globalThis.RegExp; v instanceof (self.RegExp as RegExpConstructor);",
);
rule.valid(
  "allows strings outside pattern positions",
  "text.indexOf('a'); matcher.replace(value, 'a');",
);
rule.valid("allows an omitted or undefined pattern", "text.split(); text.split(undefined);");
rule.valid(
  "allows shadowed constructors and objects",
  "function f(RegExp, globalThis, global, window, self) { new RegExp('a'); globalThis.RegExp('b'); global.RegExp('b'); window.RegExp('b'); self.RegExp('b'); }",
);

const configured = ruleHarness("no-raw-regex", {
  alternative: "compatPattern from './patterns.ts'",
});
configured.invalid(
  "names a configured alternative",
  "RegExp('a');",
  "Use compatPattern from './patterns.ts' for pattern matching",
);
configured.invalid(
  "preserves the separate literal-string repair",
  "text.replace('a', 'b');",
  literalFix,
);
rule.valid(
  "allows unrelated property names and type positions",
  "const x = { RegExp: custom }; x.RegExp('a'); let pattern: RegExp;",
);

rule.invalid("unwraps a worker global receiver", "(self as any).RegExp;", fix);
rule.invalid("unwraps a globalThis receiver", "(globalThis as any).RegExp('x');", fix);
rule.invalid("unwraps a cast string pattern", "text.match('x' as string);", fix);
rule.invalid(
  "flags a string concatenation building a regex pattern",
  "text.match('x' + pat);",
  fix,
);
rule.valid("allows a wrapped shadowed receiver", "function f(self) { (self as any).RegExp; }");
rule.valid("allows a computed literal-text replacement", "text.replace('x' + suffix, 'new');");
