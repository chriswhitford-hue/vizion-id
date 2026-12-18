import { canonicalEye, parseHeightInches, parseSex } from "../descriptors.js";
import { parseFlexibleDate } from "../dates.js";
import { canonicalJurisdiction, type RulesPack } from "../rules/load.js";
import type { BackIdentity, Check, FrontFields } from "../types.js";

const CONFUSABLE = [new Set(["0", "O", "Q"]), new Set(["1", "I", "L"]), new Set(["5", "S"]), new Set(["8", "B"]), new Set(["2", "Z"]), new Set(["6", "G"])];

const STREET: Record<string, string> = {
  STREET: "ST", AVENUE: "AVE", BOULEVARD: "BLVD", ROAD: "RD", DRIVE: "DR", LANE: "LN",
  COURT: "CT", PLACE: "PL", TERRACE: "TER", HIGHWAY: "HWY", PARKWAY: "PKWY", CIRCLE: "CIR",
  TRAIL: "TRL", SQUARE: "SQ", APARTMENT: "APT", SUITE: "STE",
};

export function classifyDiff(left: string, right: string): "equal" | "ocr" | "mismatch" {
  if (left === right) return "equal";
  if (left.length !== right.length) return "mismatch";
  let ambiguous = false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] === right[index]) continue;
    const group = CONFUSABLE.find((item) => item.has(left[index]));
    if (!group || !group.has(right[index])) return "mismatch";
    ambiguous = true;
  }
  return ambiguous ? "ocr" : "equal";
}

export function normalizePersonName(value: string): string {
  return value
    .toUpperCase()
    .replace(/0/g, "O")
    .replace(/1/g, "I")
    .replace(/5/g, "S")
    .replace(/8/g, "B")
    .replace(/2/g, "Z")
    .replace(/6/g, "G")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[.'’,]/g, " ")
    .replace(/\b(JR|SR|II|III|IV|V)\b/g, " ")
    .replace(/[^A-Z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function addressTokens(value: string): string[] {
  return value
    .toUpperCase()
    .replace(/[.,#]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((token) => STREET[token] ?? token)
    .map((token) => (/^\d{9,}$/.test(token) ? token.slice(0, 5) : token))
    .filter((token) => token && token !== "USA");
}

function check(partial: Check): Check {
  return partial;
}

function levenshtein(left: string, right: string): number {
  if (left === right) return 0;
  const gap = Math.abs(left.length - right.length);
  if (gap > 2) return gap;
  const rows = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = rows[0] ?? 0;
    rows[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const current = rows[j] ?? 0;
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      rows[j] = Math.min((rows[j] ?? 0) + 1, (rows[j - 1] ?? 0) + 1, previous + cost);
      previous = current;
    }
  }
  return rows[right.length] ?? gap;
}

export interface NameTruncation {
  lastName?: string | null;
  firstName?: string | null;
  middleName?: string | null;
}

function truncatedPrefix(left: string, right: string, flag: string | null | undefined): boolean {
  if ((flag ?? "").trim().toUpperCase() !== "T") return false;
  const a = normalizePersonName(left);
  const b = normalizePersonName(right);
  if (a.length < 2 || b.length < 2) return false;
  return a.startsWith(b) || b.startsWith(a);
}

export function comparePersonName(left: string, right: string, allowInitial = false, truncated = false): "equal" | "ocr" | "edit" | "mismatch" {
  const a = normalizePersonName(left);
  const b = normalizePersonName(right);
  if (a === b) return "equal";
  if (truncated && (a.startsWith(b) || b.startsWith(a)) && a.length >= 2 && b.length >= 2) return "equal";
  if (allowInitial && a && b && (a.length === 1 || b.length === 1) && a[0] === b[0]) return "equal";
  const classified = classifyDiff(a, b);
  if (classified !== "mismatch") return classified;
  if (a.length >= 5 && b.length >= 5 && levenshtein(a, b) === 1) return "edit";
  return "mismatch";
}

export function matchFrontToBack(back: BackIdentity, front: FrontFields, rules: RulesPack, truncation?: NameTruncation): Check[] {
  const checks: Check[] = [];
  const add = (id: string, title: string, status: Check["status"], severity: Check["severity"], detail: string, critical = false) => {
    checks.push(check({
      id,
      title,
      status,
      severity,
      kind: "front",
      certainty: status === "warn" ? "ambiguous" : "certain",
      detail,
    }));
    void critical;
  };

  if (front.firstName) {
    const outcome = comparePersonName(back.firstName, front.firstName, false, truncatedPrefix(back.firstName, front.firstName, truncation?.firstName));
    if (outcome === "equal") add("front-first-name", "Front first name", "pass", "info", "First name matches the barcode after case and punctuation normalization.");
    else if (outcome === "ocr") add("front-first-name", "Front first name", "pass", "info", "First name matches the barcode after reading characters OCR often confuses.");
    else if (outcome === "edit") add("front-first-name", "Front first name", "warn", "minor", "First name matches aside from one character that OCR often drops or confuses. Compare the printed name.");
    else add("front-first-name", "Front first name", "warn", "major", "First name on the front does not match the barcode. Compare the card visually.");
  }

  if (front.middleName && back.middleName) {
    const outcome = comparePersonName(back.middleName, front.middleName, true, truncatedPrefix(back.middleName, front.middleName, truncation?.middleName));
    if (outcome === "equal" || outcome === "ocr") add("front-middle-name", "Front middle name", "pass", "info", "Middle name or initial matches the barcode.");
    else if (outcome === "edit") add("front-middle-name", "Front middle name", "warn", "minor", "Middle name matches aside from one character that OCR often drops. Compare the printed name.");
    else add("front-middle-name", "Front middle name", "warn", "minor", "Middle name on the front does not match the barcode.");
  }

  if (front.lastName) {
    const outcome = comparePersonName(back.lastName, front.lastName, false, truncatedPrefix(back.lastName, front.lastName, truncation?.lastName));
    if (outcome === "equal") add("front-last-name", "Front last name", "pass", "info", "Last name matches the barcode.");
    else if (outcome === "ocr") add("front-last-name", "Front last name", "pass", "info", "Last name matches the barcode after reading characters OCR often confuses.");
    else if (outcome === "edit") add("front-last-name", "Front last name", "warn", "minor", "Last name differs by one character, which is consistent with an OCR drop or look-alike. Compare the printed name.");
    else if (normalizePersonName(back.lastName).length >= 5 && normalizePersonName(front.lastName).length >= 5) add("front-last-name", "Front last name", "warn", "major", "Last name on the front does not match the barcode. Compare both sides visually before accepting the card.");
    else add("front-last-name", "Front last name", "fail", "critical", "Last name on the front does not match the barcode. Hold the sale for a manager and compare both sides. This is a review flag, not an accusation.");
  }

  const compareDate = (id: string, title: string, backIso: string | null, frontRaw: string | undefined, critical: boolean) => {
    if (!frontRaw?.trim()) return;
    const parsed = parseFlexibleDate(frontRaw);
    if (!backIso || !parsed.iso) {
      add(id, title, "warn", "major", `${title} could not be read as a calendar date on one side. Compare the printed date.`, critical);
      return;
    }
    if (parsed.iso === backIso) {
      const detail = parsed.ocrAdjusted
        ? `${title} matches the barcode after reading characters OCR often confuses.`
        : `${title} matches the barcode.`;
      add(id, title, "pass", "info", detail);
      return;
    }
    const detail = critical
      ? `${title} on the front does not match the barcode. Use the barcode date for the age decision and hold the card for a manager. This is a review flag, not an accusation.`
      : `${title} on the front does not match the barcode. Confirm which date is printed on the card.`;
    add(id, title, critical ? "fail" : "warn", critical ? "critical" : "major", detail, critical);
  };

  compareDate("front-dob", "Front date of birth", back.dateOfBirth, front.dateOfBirth, true);
  compareDate("front-expiration", "Front expiration date", back.expirationDate, front.expirationDate, true);
  compareDate("front-issue", "Front issue date", back.issueDate, front.issueDate, false);

  if (front.documentNumber) {
    const left = back.documentNumber.toUpperCase().replace(/[\s-]/g, "");
    const right = front.documentNumber.toUpperCase().replace(/[\s-]/g, "");
    const outcome = classifyDiff(left, right);
    if (outcome === "equal") add("front-document-number", "Front document number", "pass", "info", "Document number matches the barcode.");
    else if (outcome === "ocr") add("front-document-number", "Front document number", "warn", "major", "Document number matches aside from OCR look-alike characters such as 0/O or 1/I. Compare the printed number.");
    else add("front-document-number", "Front document number", "fail", "critical", "Document number on the front does not match the barcode. Hold the sale for a manager. This is a review flag, not an accusation.");
  }

  if (front.jurisdiction) {
    const countryAlias = (value: string | null | undefined) => {
      const compact = (value ?? "").toUpperCase().replace(/[^A-Z]/g, "");
      if (["USA", "US", "UNITEDSTATES"].includes(compact)) return "USA";
      if (["CAN", "CANADA"].includes(compact)) return "CAN";
      if (["MEX", "MEXICO"].includes(compact)) return "MEX";
      return null;
    };
    const backCountry = countryAlias(back.country) ?? countryAlias(back.jurisdiction);
    const frontCountry = countryAlias(front.jurisdiction);
    const backCode = canonicalJurisdiction(rules, back.jurisdiction);
    const frontCode = canonicalJurisdiction(rules, front.jurisdiction);
    if (backCountry && frontCountry && backCountry === frontCountry) add("front-jurisdiction", "Front jurisdiction", "pass", "info", "Jurisdiction matches the barcode.");
    else if (backCode && frontCode && backCode === frontCode) add("front-jurisdiction", "Front jurisdiction", "pass", "info", "Jurisdiction matches the barcode.");
    else if (backCode && frontCode) add("front-jurisdiction", "Front jurisdiction", "fail", "critical", `Front jurisdiction ${frontCode} does not match barcode jurisdiction ${backCode}. Hold the card for a manager.`);
    else add("front-jurisdiction", "Front jurisdiction", "warn", "major", "Jurisdiction could not be normalized on both sides. Compare the issuing state on the card.");
  }

  if (front.address && back.addressLine) {
    const left = addressTokens(back.addressLine);
    const right = addressTokens(front.address);
    const same = left.join(" ") === right.join(" ");
    const house = (tokens: string[]) => tokens.find((token) => /^\d{1,6}$/.test(token));
    const overlap = right.filter((token) => left.includes(token)).length / Math.max(left.length, right.length, 1);
    if (same || overlap >= 0.8) add("front-address", "Front address", "pass", "info", "Address matches the barcode after abbreviation and case normalization.");
    else if (house(left) && house(right) && house(left) !== house(right)) add("front-address", "Front address", "warn", "minor", "Street number on the front does not match the barcode. This is a formatting review, not a critical identity failure.");
    else add("front-address", "Front address", "warn", "minor", "Address on the front differs from the barcode. Differences in formatting stay a review item.");
  }

  if (front.sex && back.sex) {
    const frontSex = parseSex(front.sex);
    if (frontSex && frontSex === back.sex) add("front-sex", "Front sex", "pass", "info", "Sex marker matches the barcode.");
    else if (frontSex) add("front-sex", "Front sex", "warn", "major", "Sex marker on the front does not match the barcode. Compare the card visually.");
    else add("front-sex", "Front sex", "warn", "minor", "Front sex marker was not a recognized value.");
  }

  if (front.height && back.heightInches != null) {
    const frontHeight = parseHeightInches(front.height);
    if (frontHeight == null) add("front-height", "Front height", "warn", "minor", "Front height could not be read. Compare it to the barcode.");
    else if (Math.abs(frontHeight - back.heightInches) <= 1) add("front-height", "Front height", "pass", "info", "Height matches the barcode within one inch.");
    else add("front-height", "Front height", "warn", "minor", `Front height is ${frontHeight} inches and the barcode is ${back.heightInches} inches.`);
  }

  if (front.eyeColor && back.eyeColor) {
    const frontEye = canonicalEye(front.eyeColor);
    if (frontEye && frontEye === back.eyeColor) add("front-eye-color", "Front eye color", "pass", "info", "Eye color matches the barcode.");
    else add("front-eye-color", "Front eye color", "warn", "minor", "Eye color on the front does not match the barcode.");
  }

  return checks;
}
