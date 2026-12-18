export { ageBracket, ageOn, formatAamvaDate, isNonExpiringExpiration, parseAamvaDate, parseFlexibleDate, shiftIso, todayIso } from "./dates.js";
export { encodingAlignedNumber, simplifiedSoundex } from "./aamva/dlEncoding.js";
export { buildAamvaBarcode, buildStandardLicense, withBrokenSubfileLength, withImpossibleSubfileOffset, withMalformedCompliance } from "./aamva/build.js";
export type { StandardLicenseInput } from "./aamva/build.js";
export { parseAamva } from "./aamva/parse.js";
export { buildDodCode39, buildDodPdf417, buildIneBarcode, buildMilitaryBarcode, isMilitaryPayload, parseIne, parseMilitary } from "./docs/special.js";
export { extractFrontFromImage, getLocalOcr, registerLocalOcr } from "./front/ocr.js";
export { corroborateFrontText } from "./front/corroborate.js";
export { matchFrontToBack } from "./front/match.js";
export { frontHasData, mergeFront, parseFrontText } from "./front/parseText.js";
export { buildTd1, buildTd2, buildTd3, checkDigit, parseMrz } from "./mrz/mrz.js";
export { getDefaultRules } from "./rules/defaults.js";
export {
  assembleRulesPack,
  findJurisdictionByCode,
  findJurisdictionByIin,
  listActiveChecks,
  validateRulesPack,
} from "./rules/load.js";
export type {
  CounterfeitSignature,
  JurisdictionRule,
  RulesManifest,
  RulesPack,
  VersionWindow,
} from "./rules/load.js";
export type {
  BackIdentity,
  Check,
  DocumentHint,
  EyeEvent,
  FrontFields,
  VerifyResult,
  Verdict,
} from "./types.js";
export { verifyDocument } from "./verify.js";
export type { VerifyInput } from "./verify.js";
