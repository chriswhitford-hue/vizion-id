import { dlEncodingFinding } from "./aamva/dlEncoding.js";
import { parseAamva } from "./aamva/parse.js";
import { hairColorStatus, isSentinel, weightPounds } from "./descriptors.js";
import { addYearsIso, ageBracket, ageOn, daysBetween, isNonExpiringExpiration, parseAamvaDateDetailed, todayIso, yearsBetween, type AamvaDateOrder } from "./dates.js";
import { isInePayload, isMilitaryPayload, parseIne, parseMilitary } from "./docs/special.js";
import { corroborateFrontText } from "./front/corroborate.js";
import { frontHasData, mergeFront } from "./front/parseText.js";
import { matchFrontToBack } from "./front/match.js";
import { countryStatus } from "./iso3166.js";
import { parseMrz, splitMrz } from "./mrz/mrz.js";
import { getDefaultRules } from "./rules/defaults.js";
import {
  findJurisdictionByCode,
  findJurisdictionByIin,
  sameJurisdiction,
  toggleEnabled,
  type JurisdictionRule,
  type RulesPack,
} from "./rules/load.js";
import type { BackIdentity, Check, DocumentHint, EyeEvent, ExpirationStatus, VerifyResult } from "./types.js";

export interface VerifyInput {
  payload: string;
  asOf?: string;
  ageThreshold?: number;
  front?: import("./types.js").FrontFields;
  frontText?: string;
  scanScope?: "full" | "back";
  documentHint?: DocumentHint;
  rules?: RulesPack;
  frontImageSupplied?: boolean;
  timeZone?: string;
}

interface Parsed {
  family: "aamva" | "mrz" | "military" | "ine";
  documentType: string;
  documentTypeLabel: string;
  iin: string | null;
  aamvaVersion: number | null;
  fields: BackIdentity;
  elements: Record<string, string>;
  flags: Record<string, string>;
  jurisdictionSubfileTypes: string[];
  compliance: "exact" | "malformed" | "absent" | "not-applicable";
  offsetsChecked: boolean;
  structuralIssues: string[];
  mrzFailures: { id: string; detail: string }[];
  mrzChecks: number;
  mrzOcrRepaired: boolean;
  invalidDates: string[];
  issuerCode: string | null;
}

function makeCheck(partial: Omit<Check, "certainty" | "severity" | "kind"> & Partial<Pick<Check, "certainty" | "severity" | "kind">>): Check {
  const status = partial.status;
  return {
    certainty: partial.certainty ?? (status === "warn" ? "ambiguous" : "certain"),
    severity: partial.severity ?? (status === "fail" ? "critical" : status === "warn" ? "minor" : "info"),
    kind: partial.kind ?? "structure",
    ...partial,
  };
}

function normalizedNumber(value: string, family: Parsed["family"]): string {
  const upper = value.toUpperCase().trim();
  if (!upper) return "";
  if (family === "mrz") return upper.replace(/<+$/g, "").replace(/</g, "") || upper;
  return upper.replace(/[\s-]/g, "");
}

function parseDocument(payload: string, hint: DocumentHint, asOf: string): Parsed | null {
  // Keep the trailing carriage return. AAMVA subfile lengths include it, and String.trim() would delete it.
  const text = payload.replace(/^\uFEFF/, "").replace(/^\s+/, "").replace(/\n+$/, "");
  if (!text) return null;
  if (hint === "military" || (hint === "auto" && isMilitaryPayload(text))) {
    const military = parseMilitary(text);
    if (!military) return null;
    return {
      family: "military",
      documentType: military.documentType,
      documentTypeLabel: military.documentTypeLabel,
      iin: null,
      aamvaVersion: null,
      fields: military.fields,
      elements: military.elements,
      flags: {},
      jurisdictionSubfileTypes: [],
      compliance: "not-applicable",
      offsetsChecked: false,
      structuralIssues: [],
      mrzFailures: [],
      mrzChecks: 0,
      mrzOcrRepaired: false,
      invalidDates: [],
      issuerCode: "US-MIL",
    };
  }
  if ((hint === "mexico" || hint === "auto") && isInePayload(text)) {
    const ine = parseIne(text);
    if (!ine) return null;
    return baseSpecial("ine", ine.documentType, ine.documentTypeLabel, ine.fields, ine.elements, "MX-INE");
  }
  if (hint === "mrz" || hint === "auto" || (hint === "mexico" && splitMrz(text))) {
    const mrz = parseMrz(text, asOf);
    if (mrz && (hint !== "mexico" || mrz.issuingState === "MEX")) {
      return {
        family: "mrz",
        documentType: mrz.documentType,
        documentTypeLabel: mrz.documentTypeLabel,
        iin: null,
        aamvaVersion: null,
        fields: mrz.fields,
        elements: {},
        flags: {},
        jurisdictionSubfileTypes: [],
        compliance: "not-applicable",
        offsetsChecked: false,
        structuralIssues: [],
        mrzFailures: mrz.checkFailures,
        mrzChecks: mrz.checksRun,
        mrzOcrRepaired: mrz.ocrRepaired === true,
        invalidDates: [
          mrz.fields.dateOfBirth ? "" : "Date of birth is not a real calendar date.",
          mrz.fields.expirationDate ? "" : "Expiration date is not a real calendar date.",
        ].filter(Boolean),
        issuerCode: mrz.issuingState,
      };
    }
    if (hint === "mrz") return null;
  }
  if (hint === "aamva" || hint === "auto" || hint === "mexico") {
    const aamva = parseAamva(text);
    if (!aamva) return null;
    return {
      family: "aamva",
      documentType: aamva.subfileTypes.includes("DL") || !aamva.subfileTypes.includes("ID") ? "DL" : "ID",
      documentTypeLabel: aamva.subfileTypes.includes("ID") && !aamva.subfileTypes.includes("DL") ? "Identification card" : "Driver license",
      iin: aamva.iin,
      aamvaVersion: aamva.version,
      fields: aamva.fields,
      elements: aamva.elements,
      flags: aamva.flags,
      jurisdictionSubfileTypes: Object.keys(aamva.jurisdictionSubfiles),
      compliance: aamva.compliance,
      offsetsChecked: aamva.offsetsChecked,
      structuralIssues: aamva.structuralIssues,
      mrzFailures: [],
      mrzChecks: 0,
      mrzOcrRepaired: false,
      invalidDates: [
        aamva.elements.DBB && !aamva.fields.dateOfBirth ? "Date of birth is not a real calendar date." : "",
        aamva.elements.DBA && !aamva.fields.expirationDate && !isNonExpiringExpiration(aamva.elements.DBA) ? "Expiration date is not a real calendar date." : "",
        aamva.elements.DBD && !aamva.fields.issueDate ? "Issue date is not a real calendar date." : "",
      ].filter(Boolean),
      issuerCode: aamva.iin,
    };
  }
  return null;
}

function baseSpecial(
  family: "ine",
  documentType: string,
  documentTypeLabel: string,
  fields: BackIdentity,
  elements: Record<string, string>,
  issuerCode: string,
): Parsed {
  return {
    family,
    documentType,
    documentTypeLabel,
    iin: null,
    aamvaVersion: null,
    fields,
    elements,
    flags: {},
    jurisdictionSubfileTypes: [],
    compliance: "not-applicable",
    offsetsChecked: false,
    structuralIssues: [],
    mrzFailures: [],
    mrzChecks: 0,
    mrzOcrRepaired: false,
    invalidDates: [],
    issuerCode,
  };
}

function formatRule(parsed: Parsed, rules: RulesPack): JurisdictionRule | undefined {
  if (parsed.family === "aamva") return findJurisdictionByIin(rules, parsed.iin);
  if (parsed.family === "military") return findJurisdictionByCode(rules, "US-MIL");
  if (parsed.family === "ine") return findJurisdictionByCode(rules, "MX-INE");
  if (parsed.documentType === "MX_MATRICULA") return findJurisdictionByCode(rules, "MX-MAT");
  if (parsed.family === "mrz") return findJurisdictionByCode(rules, "ICAO");
  return undefined;
}

function signatureValue(target: string, parsed: Parsed): string | null {
  if (target === "documentNumber") return normalizedNumber(parsed.fields.documentNumber, parsed.family) || null;
  if (target === "firstName") return parsed.fields.firstName || null;
  if (target === "lastName") return parsed.fields.lastName || null;
  if (target === "iin") return parsed.iin;
  if (target.startsWith("element.")) return parsed.elements[target.slice("element.".length)] ?? null;
  if (target.startsWith("flags.")) return parsed.flags[target.slice("flags.".length)] ?? "";
  return null;
}

function messageFor(verdict: VerifyResult["verdict"], checks: Check[], threshold: number): string {
  const failed = new Set(checks.filter((item) => item.status === "fail").map((item) => item.id));
  const frontFail = [...failed].some((id) => id.startsWith("front-"));
  if (failed.has("age-threshold") && frontFail) {
    return `UNDER ${threshold} — the barcode date of birth does not meet ${threshold}+, and it does not match the front of the card. Do not use the printed front date. Hold for a manager.`;
  }
  if (failed.has("age-threshold")) return `UNDER ${threshold} — do not complete an age-restricted sale.`;
  if (failed.has("expiration")) return "EXPIRED DOCUMENT — do not accept it for age verification.";
  if (frontFail) {
    const specific = checks.find((item) => item.id === "front-corroboration" && item.status === "fail")
      ?? checks.find((item) => item.status === "fail" && item.id.startsWith("front-"));
    const base = "FAIL — the front of the card does not match the barcode. Hold the sale for a manager. This is a review flag, not an accusation.";
    return specific ? `${base} ${specific.detail}` : base;
  }
  if (checks.some((item) => item.id === "document-recognized" && item.status !== "pass")) return "REVIEW — this scan was not recognized. Rescan the barcode or MRZ.";
  if (verdict === "FAIL") return "FAIL — the scan is not consistent with a genuine document. Ask for another ID or a manager. This flags the document for review; it does not accuse the customer.";
  const code39 = checks.find((item) => item.id === "military-code39" && item.status === "warn");
  if (verdict === "REVIEW" && code39) return code39.detail;
  if (verdict === "REVIEW") {
    const front = checks.find((item) => item.id === "front-corroboration" && item.status === "warn");
    const tip = checks.find((item) => item.id === "nc-polycarbonate");
    const base = "REVIEW — compare the card visually before accepting it.";
    if (front) return `${base} ${front.detail}`;
    return tip ? `${base} ${tip.detail}` : base;
  }
  const matched = checks.find((item) => item.id === "front-corroboration" && item.status === "pass");
  const backOnly = checks.find((item) => item.id === "back-only" && item.status === "pass");
  const base = `${threshold}+ PASS — engine checks cleared. Match the person to the photo on the card.`;
  const withFront = matched ? `${base} ${matched.detail}` : base;
  return backOnly ? `${withFront} ${backOnly.detail}` : withFront;
}

function emptyResult(rules: RulesPack, threshold: number, asOf: string, checks: Check[], extras?: Partial<VerifyResult>): VerifyResult {
  const verdict = checks.some((item) => item.status === "fail") ? "FAIL" : checks.some((item) => item.status === "warn") ? "REVIEW" : "PASS";
  let confidence = 100;
  for (const item of checks) {
    if (item.status === "pass") continue;
    if (item.status === "warn") confidence -= item.certainty === "ambiguous" ? 22 : item.severity === "minor" ? 6 : 10;
    else confidence -= item.certainty === "ambiguous" ? 22 : 3;
  }
  confidence = Math.max(8, Math.min(100, confidence));
  const age = extras?.age ?? null;
  const issuer = extras?.jurisdiction?.code ?? "unknown";
  const eyeEvent: EyeEvent = {
    spec: "vizion-eye.v1",
    type: verdict === "PASS" ? "id.scan.completed" : verdict === "REVIEW" ? "id.scan.review" : "id.scan.fail",
    emittedAt: new Date().toISOString(),
    data: {
      verdict,
      documentType: extras?.documentType ?? "unknown",
      issuer,
      ageBracket: ageBracket(age),
      confidence,
      flagIds: checks.filter((item) => item.status !== "pass").map((item) => item.id),
    },
  };
  return {
    verdict,
    confidence,
    cashierMessage: messageFor(verdict, checks, threshold),
    age,
    ageBracket: ageBracket(age),
    ageThreshold: threshold,
    meetsAgeRequirement: age == null ? null : age >= threshold,
    expiration: extras?.expiration ?? "unknown",
    documentType: extras?.documentType ?? "unknown",
    documentTypeLabel: extras?.documentTypeLabel ?? "Unrecognized",
    jurisdiction: extras?.jurisdiction ?? null,
    iin: extras?.iin ?? null,
    aamvaVersion: extras?.aamvaVersion ?? null,
    summary: extras?.summary ?? {
      name: "",
      firstName: "",
      middleName: "",
      lastName: "",
      dateOfBirth: null,
      expirationDate: null,
      issueDate: null,
      documentNumber: "",
      address: "",
      sex: null,
      height: null,
      eyeColor: null,
    },
    checks,
    eyeEvent,
    rulesVersion: rules.manifest.version,
    imageRetention: "none",
    imageDiscarded: extras?.imageDiscarded ?? false,
    frontCaptureBlocked: extras?.frontCaptureBlocked ?? false,
    jurisdictionSubfileTypes: extras?.jurisdictionSubfileTypes ?? [],
    recognized: extras?.recognized ?? false,
  };
}

function filled(raw: string | undefined): boolean {
  return !!raw && raw.trim().length > 0;
}

function dated(raw: string | undefined): string | null {
  if (!filled(raw) || isSentinel(raw)) return null;
  return raw?.trim() ?? null;
}

function aamvaForensics(parsed: Parsed, rule: JurisdictionRule | undefined, asOf: string): Check[] {
  const checks: Check[] = [];
  const version = parsed.aamvaVersion ?? 0;
  const elements = parsed.elements;
  const order: AamvaDateOrder | undefined = elements.DCG === "USA" ? "MMDDCCYY" : elements.DCG === "CAN" ? "CCYYMMDD" : undefined;
  if (version >= 4 && version <= 12) {
    const missing: string[] = [];
    if (!filled(elements.DCF)) missing.push("DCF");
    if (!filled(elements.DCG)) missing.push("DCG");
    checks.push(missing.length
      ? makeCheck({ id: "mandatory-aamva", status: "warn", severity: "minor", kind: "counterfeit", title: "Mandatory AAMVA elements", detail: `AAMVA version ${version} is missing ${missing.join(", ")}.` })
      : makeCheck({ id: "mandatory-aamva", status: "pass", title: "Mandatory AAMVA elements", detail: "Document discriminator and country are present." }));
  }
  const enumProblems: string[] = [];
  for (const code of ["DDE", "DDF", "DDG"]) {
    const value = dated(elements[code]);
    if (value && value !== "T" && value !== "N" && value !== "U") enumProblems.push(`${code} ${value} is not T, N, or U`);
  }
  if (enumProblems.length) checks.push(makeCheck({ id: "field-enums", status: "warn", severity: "minor", title: "AAMVA field codes", detail: `${enumProblems.join(". ")}.` }));
  if (order && version >= 2 && version <= 12) {
    let mismatches = 0;
    let checked = 0;
    for (const code of ["DBB", "DBA", "DBD", "DDB", "DDH", "DDI", "DDJ"]) {
      const raw = dated(elements[code]);
      if (!raw || !/^\d{8}$/.test(raw) || isNonExpiringExpiration(raw)) continue;
      checked += 1;
      if (parseAamvaDateDetailed(raw, order).formatMismatch) mismatches += 1;
    }
    if (checked > 0 && mismatches === checked) {
      checks.push(makeCheck({ id: "date-order", status: "pass", title: "Date order", detail: `Every date uses the other ${elements.DCG === "USA" ? "CCYYMMDD" : "MMDDCCYY"} order. Older cards and some issuers encode the whole set that way.` }));
    } else if (mismatches === 1) checks.push(makeCheck({ id: "date-order", status: "warn", severity: "minor", kind: "counterfeit", title: "Date order", detail: `${elements.DCG} dates must use ${order}. One date only parses in the other country's order.` }));
    else if (mismatches > 1) checks.push(makeCheck({ id: "date-order", status: "fail", kind: "counterfeit", title: "Date order", detail: `${elements.DCG} dates must use ${order}. ${mismatches} dates only parse in the other country's order.` }));
    else checks.push(makeCheck({ id: "date-order", status: "pass", title: "Date order", detail: `Dates use the ${order} order required for ${elements.DCG}.` }));
  }
  if (parsed.fields.dateOfBirth) {
    const missed: string[] = [];
    for (const [code, years] of [["DDH", 18], ["DDI", 19], ["DDJ", 21]] as const) {
      const raw = dated(elements[code]);
      if (!raw) continue;
      const parsedDate = parseAamvaDateDetailed(raw, order).iso ?? parseAamvaDateDetailed(raw).iso;
      if (!parsedDate) continue;
      if (Math.abs(daysBetween(parsedDate, addYearsIso(parsed.fields.dateOfBirth, years))) > 1) missed.push(code);
    }
    if (missed.length) {
      checks.push(makeCheck({
        id: "underage-until",
        status: "fail",
        kind: "counterfeit",
        title: "Underage-until date",
        detail: `${missed.join(" ")} does not match the date of birth plus 18, 19, or 21 years.`,
      }));
    }
  }
  const revisionRaw = dated(elements.DDB);
  const revision = revisionRaw ? parseAamvaDateDetailed(revisionRaw, order).iso ?? parseAamvaDateDetailed(revisionRaw).iso : null;
  if (revision) {
    if (daysBetween(asOf, revision) > 0) checks.push(makeCheck({ id: "card-revision", status: "fail", kind: "counterfeit", title: "Card revision date", detail: "DDB, the card design revision date, is in the future." }));
    else if (parsed.fields.issueDate && daysBetween(parsed.fields.issueDate, revision) > 0) {
      checks.push(makeCheck({ id: "card-revision", status: "pass", kind: "info", title: "Card revision date", detail: "Replacement cards printed on newer stock can carry a newer revision date than the original issue date." }));
    } else if (parsed.fields.issueDate) {
      checks.push(makeCheck({ id: "card-revision", status: "pass", title: "Card revision date", detail: "The issue date is on or after the card design revision date." }));
    }
  }
  const expectedPrefix = rule?.jurisdictionSubfilePrefix;
  if (expectedPrefix) {
    const zTypes = parsed.jurisdictionSubfileTypes.filter((type) => /^Z[A-Z]$/.test(type));
    const mismatched = zTypes.filter((type) => type !== expectedPrefix);
    if (zTypes.length === 0 || zTypes.includes(expectedPrefix)) {
      checks.push(makeCheck({
        id: "subfile-prefix",
        status: "pass",
        title: "Jurisdiction subfile",
        detail: zTypes.includes(expectedPrefix)
          ? `Jurisdiction subfile ${expectedPrefix} matches the issuer.`
          : `${rule?.name ?? "This issuer"} may omit jurisdiction subfile ${expectedPrefix}.`,
      }));
    } else {
      checks.push(makeCheck({ id: "subfile-prefix", status: "warn", severity: "minor", kind: "counterfeit", title: "Jurisdiction subfile", detail: `${rule?.name ?? "This issuer"} uses ${expectedPrefix}, but the barcode carries ${mismatched.join(", ")}.` }));
    }
  }
  if (parsed.flags.duplicateCriticalElement === "yes") {
    checks.push(makeCheck({ id: "duplicate-critical", status: "fail", kind: "counterfeit", title: "Duplicate critical element", detail: "DBB, DBA, DAQ, or DCS appears twice with conflicting values." }));
  }
  const encoding = dlEncodingFinding({
    rule: rule?.dlEncodingRule,
    documentNumber: parsed.fields.documentNumber,
    lastName: parsed.fields.lastName,
    dateOfBirth: parsed.fields.dateOfBirth,
    sex: parsed.fields.sex,
    issueDate: parsed.fields.issueDate,
  });
  if (encoding) {
    checks.push(makeCheck({
      id: "dl-encoding",
      status: encoding.status,
      severity: encoding.status === "fail" ? "critical" : "minor",
      kind: "counterfeit",
      title: "License number encoding",
      detail: encoding.detail,
    }));
  }
  if (rule?.code === "NC" && parsed.fields.issueDate && parsed.fields.issueDate >= "2024-05-01") {
    checks.push(makeCheck({
      id: "nc-polycarbonate",
      status: "pass",
      kind: "info",
      title: "North Carolina polycarbonate card",
      detail: "On May 2024 and later North Carolina cards, the date of birth and expiration are tactile laser-engraved, and a ghost portrait plus a transparent window appear on the polycarbonate body.",
    }));
  }
  return checks;
}

export function verifyDocument(input: VerifyInput): VerifyResult {
  const rules = input.rules ?? getDefaultRules();
  const asOf = input.asOf ?? todayIso(input.timeZone ?? "America/New_York");
  const threshold = input.ageThreshold ?? rules.manifest.ageThreshold;
  const hint = input.documentHint ?? "auto";
  const parsed = parseDocument(input.payload ?? "", hint, asOf);
  if (!parsed) {
    return emptyResult(rules, threshold, asOf, [
      makeCheck({
        id: "document-recognized",
        status: "warn",
        severity: "major",
        kind: "structure",
        certainty: "ambiguous",
        title: "Scan not recognized",
        detail: "This scan is not an AAMVA barcode, ICAO MRZ, U.S. military barcode, or Mexico INE record. Rescan the back of the card.",
      }),
    ], { imageDiscarded: !!input.frontImageSupplied });
  }

  const checks: Check[] = [];
  const rule = formatRule(parsed, rules);
  const fields = parsed.fields;

  if (parsed.family === "aamva" && toggleEnabled(rules, "headerCompliance")) {
    if (parsed.structuralIssues.includes("header-truncated")) {
      checks.push(makeCheck({ id: "header-compliance", status: "fail", kind: "structure", title: "AAMVA header", detail: "The ANSI or AAMVA header is truncated or the version digits could not be read." }));
    } else if (parsed.compliance === "absent") {
      checks.push(makeCheck({ id: "header-compliance", status: "pass", kind: "info", title: "AAMVA header", detail: "The printable AAMVA header parsed. Compliance control bytes were not in this scanner stream, which is normal for some keyboard wedges." }));
    } else {
      checks.push(makeCheck({ id: "header-compliance", status: "pass", kind: "structure", title: "AAMVA header", detail: "The ANSI header parsed. Phone decoders may normalize the compliance line endings." }));
    }
  }

  if (parsed.family === "aamva" && toggleEnabled(rules, "subfileIntegrity")) {
    const hard = parsed.structuralIssues.filter((issue) => ["subfile-count", "subfile-directory", "subfile-range", "subfile-overlap"].includes(issue));
    if (!parsed.offsetsChecked) {
      checks.push(makeCheck({ id: "subfile-integrity", status: "pass", kind: "structure", title: "Subfile integrity", detail: "Directory offsets were not checked because control separators were not in the scan. Element records were read directly." }));
    } else if (hard.length) {
      checks.push(makeCheck({ id: "subfile-integrity", status: "fail", kind: "counterfeit", title: "Subfile integrity", detail: `Subfile directory is inconsistent (${hard.join(", ")}). Rescan once, then compare the card.` }));
    } else {
      checks.push(makeCheck({ id: "subfile-integrity", status: "pass", kind: "structure", title: "Subfile integrity", detail: "Subfile offsets are in order. A phone decoder may drop a trailing return or report a length that is a few bytes off." }));
    }
  }

  if (parsed.family === "aamva" && toggleEnabled(rules, "iinRegistry")) {
    if (!parsed.iin) checks.push(makeCheck({ id: "iin-registry", status: "fail", title: "Issuer identification number", detail: "The barcode does not contain a 6-digit issuer identification number." }));
    else if (!rule) checks.push(makeCheck({ id: "iin-registry", status: "fail", kind: "counterfeit", title: "Issuer identification number", detail: `IIN ${parsed.iin} is not in the current rules pack. Update the pack or treat the card as unrecognized.` }));
    else checks.push(makeCheck({ id: "iin-registry", status: "pass", title: "Issuer identification number", detail: `IIN ${parsed.iin} is assigned to ${rule.name}.` }));
  }

  if (parsed.family === "aamva" && toggleEnabled(rules, "iinJurisdictionMatch")) {
    if (rule && fields.jurisdiction) {
      if (sameJurisdiction(rule, fields.jurisdiction)) checks.push(makeCheck({ id: "iin-jurisdiction", status: "pass", title: "IIN and jurisdiction", detail: `The issuer ${rule.name} matches jurisdiction code ${fields.jurisdiction}.` }));
      else {
        const address = findJurisdictionByCode(rules, fields.jurisdiction);
        const addressKind = address?.kind ?? "";
        const mailing = addressKind === "us-state" || addressKind === "us-dc" || addressKind === "us-territory" || addressKind === "ca-province" || addressKind === "ca-territory";
        if (mailing) {
          checks.push(makeCheck({
            id: "iin-jurisdiction",
            status: "warn",
            severity: "minor",
            title: "IIN and jurisdiction",
            detail: `IIN ${parsed.iin} belongs to ${rule.name}, and the address jurisdiction is ${fields.jurisdiction}. That is normal for military and out-of-state mailing addresses. Confirm the issuing state printed on the front of the card.`,
          }));
        } else {
          checks.push(makeCheck({ id: "iin-jurisdiction", status: "fail", kind: "counterfeit", title: "IIN and jurisdiction", detail: `IIN ${parsed.iin} belongs to ${rule.name}, but the barcode jurisdiction ${fields.jurisdiction} is not a US or Canadian jurisdiction. Compare both sides of the card.` }));
        }
      }
    } else checks.push(makeCheck({ id: "iin-jurisdiction", status: "pass", title: "IIN and jurisdiction", detail: "Jurisdiction code was not present to compare, or the IIN is not in the pack." }));
  }

  if (parsed.family === "aamva" && toggleEnabled(rules, "versionDateWindow")) {
    const window = rules.versionWindows.find((item) => item.version === parsed.aamvaVersion);
    const year = fields.issueDate ? Number(fields.issueDate.slice(0, 4)) : null;
    if (parsed.aamvaVersion == null || !window) {
      checks.push(makeCheck({ id: "aamva-version", status: "warn", severity: "major", title: "AAMVA version", detail: parsed.aamvaVersion == null ? "AAMVA version could not be read." : `Version ${parsed.aamvaVersion} has no window in the rules pack. Add one when CDS confirms that design.` }));
    } else if (year == null) {
      checks.push(makeCheck({ id: "aamva-version", status: "warn", severity: "minor", title: "AAMVA version", detail: `Version ${parsed.aamvaVersion} could not be compared because the issue date is missing.` }));
    } else {
      const slack = rules.manifest.versionWindowSlackYears;
      if (year < window.minIssueYear - slack) checks.push(makeCheck({ id: "aamva-version", status: "fail", kind: "counterfeit", title: "AAMVA version", detail: `Version ${parsed.aamvaVersion} did not exist in ${year}. That design starts in ${window.minIssueYear}.` }));
      else checks.push(makeCheck({ id: "aamva-version", status: "pass", title: "AAMVA version", detail: `Version ${parsed.aamvaVersion} is plausible for issue year ${year}. States keep issuing an older design after a newer standard is published.` }));
    }
  }

  const nonExpiring = parsed.family === "aamva" && isNonExpiringExpiration(parsed.elements.DBA);
  if (toggleEnabled(rules, "requiredElements")) {
    if (parsed.documentType === "US_MILITARY_CODE39") {
      checks.push(fields.documentNumber
        ? makeCheck({ id: "required-elements", status: "pass", title: "Required elements", detail: "The Code 39 barcode contains the DoD ID number. Date of birth and expiration are not encoded in this symbol." })
        : makeCheck({ id: "required-elements", status: "fail", title: "Required elements", detail: "The Code 39 barcode did not contain a DoD ID number." }));
      checks.push(makeCheck({
        id: "military-code39",
        status: "warn",
        severity: "major",
        kind: "policy",
        title: "Military Code 39",
        detail: "U.S. Military CAC Code 39 detected (no DOB/expiry in this barcode). Scan the PDF417 barcode or verify DOB and expiration visually — do not photograph the card.",
      }));
    } else {
      const missing: string[] = [];
      if (!fields.documentNumber) missing.push("document number");
      if (!fields.dateOfBirth) missing.push("date of birth");
      if (!fields.expirationDate && !nonExpiring) missing.push("expiration date");
      if (!fields.lastName && !fields.fullName) missing.push("name");
      checks.push(missing.length
        ? makeCheck({ id: "required-elements", status: "fail", title: "Required elements", detail: `Missing ${missing.join(", ")}.` })
        : makeCheck({ id: "required-elements", status: "pass", title: "Required elements", detail: "Document number, name, date of birth, and expiration are present." }));
    }
  }

  if (toggleEnabled(rules, "dateSanity")) {
    const problems: { level: "fail" | "warn"; text: string }[] = parsed.invalidDates.map((text) => ({ level: "fail" as const, text }));
    if (fields.dateOfBirth && fields.dateOfBirth > asOf) problems.push({ level: "fail", text: "Date of birth is in the future." });
    if (fields.dateOfBirth && ageOn(fields.dateOfBirth, asOf) > 120) problems.push({ level: "fail", text: "Date of birth is more than 120 years before the scan date." });
    if (fields.issueDate && daysBetween(asOf, fields.issueDate) > 2) problems.push({ level: "fail", text: "Issue date is more than two days in the future." });
    if (fields.issueDate && fields.dateOfBirth && fields.issueDate < fields.dateOfBirth) problems.push({ level: "fail", text: "Issue date is before the date of birth." });
    if (parsed.documentType === "DL" && fields.issueDate && fields.dateOfBirth && yearsBetween(fields.dateOfBirth, fields.issueDate) < 13) {
      problems.push({ level: "fail", text: "A driver license was issued before age 14. No US or Canadian jurisdiction issues a driver license that early." });
    }
    if (fields.expirationDate && fields.issueDate && fields.expirationDate < fields.issueDate) problems.push({ level: "fail", text: "Expiration date is before the issue date." });
    if (fields.expirationDate && fields.dateOfBirth && fields.expirationDate < fields.dateOfBirth) problems.push({ level: "fail", text: "Expiration date is before the date of birth." });
    if (fields.issueDate && fields.expirationDate) {
      const span = yearsBetween(fields.issueDate, fields.expirationDate);
      const maxYears = rule?.maxValidityYears ?? rules.manifest.maxDocumentValidityYears;
      if (span > maxYears + 5) problems.push({ level: "fail", text: `Expiration is ${span.toFixed(1)} years after issue, beyond the ${maxYears}-year jurisdiction window.` });
      else if (span > maxYears + 1) problems.push({ level: "warn", text: `Expiration is ${span.toFixed(1)} years after issue, longer than the usual ${maxYears}-year term.` });
    }
    const fail = problems.filter((item) => item.level === "fail");
    const warn = problems.filter((item) => item.level === "warn");
    if (fail.length) checks.push(makeCheck({ id: "date-sanity", status: "fail", title: "Date sanity", detail: fail.map((item) => item.text).join(" ") }));
    else if (warn.length) checks.push(makeCheck({ id: "date-sanity", status: "warn", severity: "minor", title: "Date sanity", detail: warn.map((item) => item.text).join(" ") }));
    else checks.push(makeCheck({ id: "date-sanity", status: "pass", title: "Date sanity", detail: "Birth, issue, and expiration dates are in a possible order." }));
  }

  const age = fields.dateOfBirth ? ageOn(fields.dateOfBirth, asOf) : null;
  if (fields.dateOfBirth) {
    checks.push(age != null && age >= threshold
      ? makeCheck({ id: "age-threshold", status: "pass", kind: "policy", title: "Age threshold", detail: `Calculated age is ${age}, which meets the ${threshold}+ requirement.` })
      : makeCheck({ id: "age-threshold", status: "fail", kind: "policy", title: "Age threshold", detail: `Calculated age is ${age}. This document does not meet the ${threshold}+ requirement.` }));
  }

  let expiration: ExpirationStatus = "unknown";
  if (nonExpiring) {
    expiration = "valid";
    checks.push(makeCheck({ id: "expiration", status: "pass", kind: "policy", title: "Expiration", detail: "This credential does not expire." }));
  } else if (fields.expirationDate) {
    expiration = fields.expirationDate < asOf ? "expired" : "valid";
    checks.push(expiration === "valid"
      ? makeCheck({ id: "expiration", status: "pass", kind: "policy", title: "Expiration", detail: `Document is unexpired through ${fields.expirationDate}.` })
      : makeCheck({ id: "expiration", status: "fail", kind: "policy", title: "Expiration", detail: `Document expired on ${fields.expirationDate}.` }));
  }

  if (toggleEnabled(rules, "documentNumberFormat") && rule && fields.documentNumber) {
    const number = normalizedNumber(fields.documentNumber, parsed.family);
    let matched = false;
    for (const pattern of rule.documentNumber.patterns) {
      try {
        if (new RegExp(pattern).test(number)) matched = true;
      } catch {
        matched = false;
      }
    }
    checks.push(matched
      ? makeCheck({ id: "document-number-format", status: "pass", title: "Document number format", detail: `${rule.name}: ${rule.documentNumber.description}.` })
      : makeCheck({ id: "document-number-format", status: "fail", kind: "counterfeit", title: "Document number format", detail: `Document number does not match the ${rule.name} pattern (${rule.documentNumber.description}). Compare it to the number printed on the card.` }));
  }

  if (parsed.family === "aamva" && toggleEnabled(rules, "countryConsistency")) {
    if (!fields.country) checks.push(makeCheck({ id: "country-consistency", status: "pass", title: "Country code", detail: "Country code was not encoded. Older cards often omit it." }));
    else if (rule && fields.country !== rule.country) checks.push(makeCheck({ id: "country-consistency", status: "fail", kind: "counterfeit", title: "Country code", detail: `Country ${fields.country} does not match issuer country ${rule.country}.` }));
    else checks.push(makeCheck({ id: "country-consistency", status: "pass", title: "Country code", detail: `Country code ${fields.country} matches the issuer.` }));
  }

  if (parsed.family === "aamva") {
    checks.push(...aamvaForensics(parsed, rule, asOf));
  }

  if (parsed.family === "mrz" && toggleEnabled(rules, "mrzCheckDigits")) {
    if (parsed.mrzFailures.length) {
      checks.push(makeCheck({ id: "mrz-check-digits", status: "fail", kind: "counterfeit", title: "MRZ check digits", detail: parsed.mrzFailures.map((item) => item.detail).join(" ") }));
    } else checks.push(makeCheck({ id: "mrz-check-digits", status: "pass", title: "MRZ check digits", detail: `All ${parsed.mrzChecks} ICAO 9303 check digits match.` }));
    if (parsed.mrzOcrRepaired) {
      checks.push(makeCheck({ id: "mrz-ocr-repair", status: "pass", kind: "info", title: "MRZ OCR repair", detail: "OCR digit repair was applied. All ICAO 9303 check digits matched after the repair." }));
    }
    const issuerStatus = countryStatus(parsed.issuerCode);
    if (issuerStatus === "valid") checks.push(makeCheck({ id: "mrz-issuer", status: "pass", title: "Issuing country", detail: `${parsed.issuerCode} is an ISO 3166-1 alpha-3 country code.` }));
    else if (issuerStatus === "special") checks.push(makeCheck({ id: "mrz-issuer", status: "warn", severity: "major", title: "Issuing country", detail: `${parsed.issuerCode} is a special MRZ nationality code. Review the document before accepting it.` }));
    else checks.push(makeCheck({ id: "mrz-issuer", status: "fail", title: "Issuing country", detail: `${parsed.issuerCode || "blank"} is not an ISO 3166-1 alpha-3 country code.` }));
    const nationality = countryStatus(fields.jurisdiction);
    if (fields.jurisdiction && nationality === "unknown") {
      checks.push(makeCheck({ id: "mrz-nationality", status: "warn", severity: "major", title: "Nationality", detail: `Nationality ${fields.jurisdiction} is not an ISO 3166-1 alpha-3 code.` }));
    } else if (fields.jurisdiction && nationality === "valid") {
      checks.push(makeCheck({ id: "mrz-nationality", status: "pass", title: "Nationality", detail: `Nationality ${fields.jurisdiction} is a known country code.` }));
    }
  }

  if (toggleEnabled(rules, "nameSanity")) {
    if (/\d/.test(fields.firstName) || /\d/.test(fields.lastName)) checks.push(makeCheck({ id: "name-sanity", status: "fail", kind: "counterfeit", title: "Name characters", detail: "The name contains a digit. Compare the printed name; generated barcodes sometimes do this." }));
    else checks.push(makeCheck({ id: "name-sanity", status: "pass", title: "Name characters", detail: "Name fields do not contain digits." }));
  }

  if (toggleEnabled(rules, "physicalRange")) {
    const problems: { level: "fail" | "warn"; text: string }[] = [];
    if (fields.heightInches != null && (fields.heightInches < 20 || fields.heightInches > 110)) problems.push({ level: "fail", text: `Height ${fields.heightInches} inches is outside a possible human range.` });
    else if (fields.heightInches != null && (fields.heightInches < 36 || fields.heightInches > 96)) problems.push({ level: "warn", text: `Height ${fields.heightInches} inches is unusual. Confirm it on the card.` });
    const pounds = weightPounds(parsed.elements.DAW, parsed.elements.DAX);
    if (pounds != null && (pounds < 40 || pounds > 800)) problems.push({ level: "fail", text: `Weight ${pounds} pounds is outside a possible human range.` });
    else if (pounds != null && (pounds < 60 || pounds > 550)) problems.push({ level: "warn", text: `Weight ${pounds} pounds is unusual. Confirm it on the card.` });
    const hair = hairColorStatus(parsed.elements.DAZ);
    const failed = problems.filter((item) => item.level === "fail");
    const warned = problems.filter((item) => item.level === "warn");
    if (failed.length) checks.push(makeCheck({ id: "physical-descriptors", status: "fail", title: "Physical descriptors", detail: failed.map((item) => item.text).join(" ") }));
    else if (warned.length) checks.push(makeCheck({ id: "physical-descriptors", status: "warn", severity: "minor", title: "Physical descriptors", detail: warned.map((item) => item.text).join(" ") }));
    else checks.push(makeCheck({ id: "physical-descriptors", status: "pass", title: "Physical descriptors", detail: fields.heightInches == null && !fields.eyeRaw && pounds == null && hair === "absent" ? "No height, weight, eye color, or hair color was encoded." : "Height, weight, eye color, and hair color are in a possible range." }));
  }

  if (toggleEnabled(rules, "counterfeitSignatures")) {
    const hits: string[] = [];
    for (const signature of rules.signatures) {
      const value = signatureValue(signature.target, parsed);
      if (value == null) continue;
      let matched = false;
      try {
        matched = new RegExp(signature.pattern).test(value);
      } catch {
        matched = false;
      }
      if (!matched) continue;
      hits.push(signature.id);
      checks.push(makeCheck({
        id: `signature:${signature.id}`,
        status: signature.severity === "fail" ? "fail" : "warn",
        severity: signature.severity === "fail" ? "critical" : "minor",
        kind: "counterfeit",
        title: signature.title,
        detail: signature.detail,
      }));
    }
    if (!hits.length) checks.push(makeCheck({ id: "counterfeit-signatures", status: "pass", kind: "counterfeit", title: "Counterfeit fingerprints", detail: "No configured generator fingerprint matched this scan." }));
  }

  const front = mergeFront(input.front, input.frontText);
  const military = parsed.family === "military" || hint === "military";
  let frontCaptureBlocked = false;
  if (military) {
    frontCaptureBlocked = true;
    const supplied = !!input.frontImageSupplied || frontHasData(front);
    checks.push(makeCheck({
      id: "military-front-block",
      status: supplied ? "warn" : "pass",
      severity: supplied ? "major" : "info",
      kind: "privacy",
      title: "Military ID image block",
      detail: supplied
        ? "Front data was discarded. 18 U.S.C. § 701 prohibits photographing U.S. military IDs. Age is taken from the barcode only, and the image was not stored."
        : "Front photo capture stays off for U.S. military identification under 18 U.S.C. § 701. Age is taken from the barcode only.",
    }));
  } else if (toggleEnabled(rules, "frontCrossReference")) {
    const truncation = {
      lastName: parsed.elements.DDE,
      firstName: parsed.elements.DDF,
      middleName: parsed.elements.DDG,
    };
    const labeled = frontHasData(front) ? matchFrontToBack(fields, front, rules, truncation) : [];
    checks.push(...labeled);
    if (typeof input.frontText === "string" && (input.frontText.trim() || !labeled.length)) {
      const guided = corroborateFrontText(fields, input.frontText, rules, truncation);
      const seen = new Set(checks.map((item) => item.id));
      const labeledIssue = labeled.some((item) => item.status !== "pass");
      for (const item of guided) {
        if (seen.has(item.id)) continue;
        if (labeledIssue && item.id === "front-corroboration" && item.status === "pass") continue;
        checks.push(item);
        seen.add(item.id);
      }
    }
    if (input.frontImageSupplied) {
      checks.push(makeCheck({ id: "image-discarded", status: "pass", kind: "privacy", title: "Image retention", detail: "The front image was used only in memory for field extraction and was not stored." }));
    }
  }

  if (input.scanScope === "back" && !military && !frontHasData(front) && typeof input.frontText !== "string") {
    checks.push(makeCheck({
      id: "back-only",
      status: "pass",
      kind: "info",
      title: "Back of ID only",
      detail: "Back of the ID only. Age, expiration, and barcode checks ran without a front photo, so a missing front is not a mismatch.",
    }));
  }

  const counterfeitWarnings = checks.filter((item) => item.status === "warn" && item.kind === "counterfeit");
  if (counterfeitWarnings.length >= 2) {
    checks.push(makeCheck({
      id: "counterfeit-escalation",
      status: "fail",
      kind: "counterfeit",
      title: "Multiple barcode anomalies",
      detail: "Multiple barcode anomalies detected — request alternate ID or manager review.",
    }));
  }

  const jurisdiction = rule && parsed.family === "aamva"
    ? { code: rule.code, name: rule.name, country: rule.country }
    : parsed.family === "military"
      ? { code: "US-MIL", name: "U.S. Military", country: "USA" }
      : parsed.family === "ine"
        ? { code: "MX-INE", name: "Mexico INE / IFE", country: "MEX" }
        : parsed.issuerCode
          ? { code: parsed.issuerCode, name: parsed.issuerCode === "USA" ? "United States" : parsed.issuerCode === "CAN" ? "Canada" : parsed.issuerCode === "MEX" ? "Mexico" : parsed.issuerCode, country: parsed.issuerCode }
          : null;

  return emptyResult(rules, threshold, asOf, checks, {
    age,
    expiration,
    documentType: parsed.documentType,
    documentTypeLabel: parsed.documentTypeLabel,
    jurisdiction,
    iin: parsed.iin,
    aamvaVersion: parsed.aamvaVersion,
    summary: {
      name: fields.fullName,
      firstName: fields.firstName,
      middleName: fields.middleName,
      lastName: fields.lastName,
      dateOfBirth: fields.dateOfBirth,
      expirationDate: fields.expirationDate,
      issueDate: fields.issueDate,
      documentNumber: fields.documentNumber,
      address: fields.addressLine,
      sex: fields.sex,
      height: fields.heightRaw,
      eyeColor: fields.eyeColor,
    },
    imageDiscarded: !!input.frontImageSupplied,
    frontCaptureBlocked,
    jurisdictionSubfileTypes: parsed.jurisdictionSubfileTypes,
    recognized: true,
  });
}
