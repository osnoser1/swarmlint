import { magicRules } from "./magic.ts";
import { pathRules } from "./paths.ts";
import { createSensitivityPolicy, type SensitivityPolicy } from "./policy.ts";
import { textRules } from "./text.ts";

export {
  composePolicies,
  createSensitivityPolicy,
  EVIDENCE_SENSITIVE_REFUSED,
  type ContentRule,
  type HeaderRule,
  type PathRule,
  type RestrictedEvidence,
  type SensitivityInspector,
  type SensitivityPolicy,
  type SensitivityResult,
  type SensitivityRules,
} from "./policy.ts";

export function createCoreSensitivityPolicy(): SensitivityPolicy {
  return createSensitivityPolicy({
    pathRules: pathRules.map((rule) => ({
      ...rule,
      matches: (relpath) => rule.matches(relpath.toLowerCase()),
    })),
    headerRules: magicRules,
    contentRules: textRules,
  });
}
