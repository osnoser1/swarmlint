import { magicRules } from "./magic.ts";
import { pathRules } from "./paths.ts";
import {
  createSensitivityPolicy,
  type SensitivityContext,
  type SensitivityPolicy,
} from "./policy.ts";
import { textRules } from "./text.ts";

export {
  composePolicies,
  createSensitivityPolicy,
  RestrictedEvidenceError,
  type ContentRule,
  type PathRule,
  type RestrictedEvidence,
  type SensitivityContext,
  type SensitivityInspector,
  type SensitivityPolicy,
  type SensitivityResult,
  type SensitivityRules,
} from "./policy.ts";

export function createCoreSensitivityPolicy(context: SensitivityContext): SensitivityPolicy {
  return createSensitivityPolicy(
    {
      pathRules: pathRules.map((rule) => ({
        id: rule.id,
        matches: (relpath) => rule.matches(relpath.toLowerCase()),
      })),
      contentRules: [...magicRules, ...textRules],
    },
    context,
  );
}
