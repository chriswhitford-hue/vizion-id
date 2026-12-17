import manifest from "../../../../rules/manifest.json";
import jurisdictions from "../../../../rules/jurisdictions.json";
import versionWindows from "../../../../rules/aamva-version-windows.json";
import signatures from "../../../../rules/counterfeit-signatures.json";
import { assembleRulesPack, type RulesPack } from "./load.js";

const assembled = assembleRulesPack({ manifest, jurisdictions, versionWindows, signatures });
if (!assembled.pack) {
  throw new Error(`Shipped VIZION ID rules pack is invalid: ${assembled.errors.join("; ")}`);
}

const cached: RulesPack = assembled.pack;

export function getDefaultRules(): RulesPack {
  return cached;
}
