import { parseFlexibleDate } from "../dates.js";
import { findJurisdictionByCode, type RulesPack } from "../rules/load.js";
import type { BackIdentity, Check } from "../types.js";
import { classifyDiff, comparePersonName, normalizePersonName, type NameTruncation } from "./match.js";

const MONTH = "JANUARY|FEBRUARY|MARCH|APRIL|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER|SEPT|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC";
const DIGIT = "[0-9OQILSBZ|]";
const SEPARATOR = "[\\/\\-.|]";
const DATE_PATTERN = new RegExp(
  [
    `${DIGIT}{1,2}${SEPARATOR}${DIGIT}{1,2}${SEPARATOR}${DIGIT}{4}`,
    `${DIGIT}{4}${SEPARATOR}${DIGIT}{1,2}${SEPARATOR}${DIGIT}{1,2}`,
    `${DIGIT}{1,2}\\s+${DIGIT}{1,2}\\s+${DIGIT}{4}`,
    `${DIGIT}{4}\\s+${DIGIT}{1,2}\\s+${DIGIT}{1,2}`,
    `(?:${MONTH})\\s+${DIGIT}{1,2},?\\s+${DIGIT}{4}`,
    `${DIGIT}{1,2}\\s+(?:${MONTH})\\s+${DIGIT}{4}`,
    `\\b[0-9OQILSBZ]{8}\\b`,
  ].join("|"),
  "gi",
);

const STOP = new Set(
  `NORTH SOUTH EAST WEST LICENSE DRIVER DRIVERS DRIVING IDENTIFICATION CARD REAL ORGAN DONOR CUSTOMER
ADDRESS STREET AVENUE BOULEVARD ROAD DRIVE LANE COURT PLACE HEIGHT WEIGHT EYES EYE HAIR SEX CLASS
RESTRICTIONS RESTRICTION ENDORSEMENTS ENDORSEMENT ISSUED ISSUANCE EXPIRES EXPIRATION EXPIRY BIRTH DATE
UNDER UNTIL VETERAN NONE UNITED STATES AMERICA NOT FOR FEDERAL OFFICIAL DUPLICATE COMMERCIAL MOTORCYCLE
PERMIT TEMPORARY LIMITED MALE FEMALE THE AND THIS WITH FROM YOUR HAVE BEEN THAT WAS ARE FOR YOU THANK
SHOPPING RECEIPT GROCERY STORE PLEASE WELCOME CUSTOMER COPY ONLY SIGNATURE SIGNED VOID SAMPLE
ALABAMA ALASKA ARIZONA ARKANSAS CALIFORNIA COLORADO CONNECTICUT DELAWARE FLORIDA GEORGIA HAWAII IDAHO
ILLINOIS INDIANA IOWA KANSAS KENTUCKY LOUISIANA MAINE MARYLAND MASSACHUSETTS MICHIGAN MINNESOTA
MISSISSIPPI MISSOURI MONTANA NEBRASKA NEVADA HAMPSHIRE JERSEY MEXICO YORK CAROLINA DAKOTA OHIO OKLAHOMA
OREGON PENNSYLVANIA RHODE ISLAND TENNESSEE TEXAS UTAH VERMONT VIRGINIA WASHINGTON WISCONSIN WYOMING
COLUMBIA DISTRICT PUERTO RICO GUAM CANADA PROVINCE ONTARIO QUEBEC ALBERTA MANITOBA SASKATCHEWAN BRITISH
NOVA SCOTIA BRUNSWICK NEWFOUNDLAND LABRADOR EDWARD PRINCE YUKON NUNAVUT
JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER
JAN FEB MAR APR JUN JUL AUG SEP SEPT OCT NOV DEC`.split(/\s+/).filter(Boolean),
);

type NameHit = "equal" | "ocr" | "edit" | "miss";

function check(partial: Check): Check {
  return partial;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function leftoverDigits(value: string): boolean {
  const folded = value.toUpperCase().replace(/0/g, "O").replace(/1/g, "I").replace(/5/g, "S").replace(/8/g, "B").replace(/2/g, "Z").replace(/6/g, "G");
  return /\d/.test(folded);
}

function positiveTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const word of text.toUpperCase().split(/[^A-Z0-9']+/)) {
    if (!word || leftoverDigits(word)) continue;
    const name = normalizePersonName(word);
    if (name.length >= 2) tokens.push(name);
  }
  return tokens;
}

function normalizeDateToken(raw: string): { text: string; changed: boolean } {
  const pieces = raw.toUpperCase().replace(/,/g, "").split(/[\s/.\-|]+/).filter(Boolean);
  let changed = false;
  const normalized = pieces.map((piece) => {
    if (/^[A-Z]{3,}$/.test(piece)) return piece;
    const next = piece.replace(/[OQ]/g, "0").replace(/[IL|]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2").replace(/G/g, "6");
    if (next !== piece) changed = true;
    return next;
  });
  if (normalized.some((piece) => /^[A-Z]{3,}$/.test(piece))) return { text: normalized.join(" "), changed };
  if (normalized.length === 1) return { text: normalized[0] ?? "", changed };
  return { text: normalized.join("/"), changed };
}

function foundDates(text: string): { iso: string; ocr: boolean }[] {
  const seen = new Set<string>();
  const dates: { iso: string; ocr: boolean }[] = [];
  DATE_PATTERN.lastIndex = 0;
  for (const match of text.toUpperCase().matchAll(DATE_PATTERN)) {
    const raw = match[0] ?? "";
    if ((raw.match(/\d/g) ?? []).length < 4) continue;
    const token = normalizeDateToken(raw);
    const parsed = parseFlexibleDate(token.text);
    if (!parsed.iso || seen.has(parsed.iso)) continue;
    seen.add(parsed.iso);
    dates.push({ iso: parsed.iso, ocr: token.changed || parsed.ocrAdjusted });
  }
  return dates;
}

function dateForms(iso: string): string[] {
  const [year, month, day] = iso.split("-");
  return [`${month}${day}${year}`, `${year}${month}${day}`];
}

function documentCandidates(text: string, expected: string, dates: Set<string>): string[] {
  const expectedCompact = expected.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (expectedCompact.length < 4) return [];
  const found = new Set<string>();
  const add = (value: string) => {
    const compact = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (compact.length !== expectedCompact.length || !/\d/.test(compact)) return;
    if (/JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC/.test(compact)) return;
    if (dates.has(compact)) return;
    found.add(compact);
  };
  const upper = text.toUpperCase();
  for (const match of upper.match(/[A-Z0-9]{4,}/g) ?? []) add(match);
  for (const match of upper.match(/\b(?:[A-Z0-9]{2,4}[- ]){1,4}[A-Z0-9]{2,6}\b/g) ?? []) add(match);
  return [...found];
}

function nameHit(tokens: readonly string[], target: string, flag?: string | null): NameHit {
  if (!target.trim()) return "miss";
  let best: NameHit = "miss";
  const rank: Record<NameHit, number> = { miss: 0, edit: 1, ocr: 2, equal: 3 };
  for (const token of tokens) {
    const outcome = comparePersonName(token, target);
    if (outcome !== "mismatch" && rank[outcome] > rank[best]) best = outcome;
    if ((flag ?? "").trim().toUpperCase() === "T") {
      const left = normalizePersonName(token);
      const right = normalizePersonName(target);
      if (left.length >= 2 && right.length >= 2 && (left.startsWith(right) || right.startsWith(left)) && rank.equal > rank[best]) best = "equal";
    }
  }
  return best;
}

function readableList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function corroborateFrontText(back: BackIdentity, text: string, rules: RulesPack, truncation?: NameTruncation): Check[] {
  const raw = text.trim();
  const summary = (status: Check["status"], title: string, detail: string, severity: Check["severity"]): Check => check({
    id: "front-corroboration",
    title,
    status,
    severity,
    kind: "front",
    certainty: status === "warn" ? "ambiguous" : "certain",
    detail,
  });
  if (!raw) {
    return [summary("warn", "Front needs review", "The front scan is blank, so the barcode identity cannot be confirmed. Compare the card visually before accepting it.", "major")];
  }
  if (!/[A-Za-z0-9]/.test(raw)) {
    return [summary("warn", "Front needs review", "The front scan is unreadable, so the barcode identity cannot be confirmed. Compare the card visually before accepting it.", "major")];
  }

  const tokens = positiveTokens(raw);
  const last = nameHit(tokens, back.lastName, truncation?.lastName);
  const first = nameHit(tokens, back.firstName, truncation?.firstName);
  const middle = nameHit(tokens, back.middleName, truncation?.middleName);
  const lastHit = last !== "miss";
  const firstHit = first !== "miss";
  const known = new Set([normalizePersonName(back.lastName), normalizePersonName(back.firstName), normalizePersonName(back.middleName)].filter((token) => token.length >= 2));
  const jurisdiction = findJurisdictionByCode(rules, back.jurisdiction);
  const place = new Set<string>();
  for (const part of [back.city, back.street, back.addressLine, jurisdiction?.name, back.jurisdiction]) {
    for (const token of normalizePersonName(part ?? "").split(" ")) {
      if (token.length >= 2) place.add(token);
    }
  }
  const matchesKnown = (token: string) => [...known].some((name) => comparePersonName(token, name) !== "mismatch");
  const conflictNames: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (leftoverDigits(line)) continue;
    const lineTokens = positiveTokens(line).filter((token) => token.length >= 3 && !STOP.has(token) && !place.has(token));
    if (!lineTokens.length || lineTokens.length > 3 || !lineTokens.some((token) => token.length >= 4)) continue;
    if (lineTokens.some((token) => matchesKnown(token))) continue;
    conflictNames.push(lineTokens.join(" "));
  }
  const nameConflict = !lastHit && !firstHit && conflictNames.length > 0;

  const dates = foundDates(raw);
  const dateDigits = new Set(dates.flatMap((item) => dateForms(item.iso)));
  const dob = dates.find((item) => item.iso === back.dateOfBirth);
  const expiration = dates.find((item) => item.iso === back.expirationDate);
  const knownIso = new Set([back.dateOfBirth, back.expirationDate, back.issueDate].filter((iso): iso is string => !!iso));
  const otherDate = dates.find((item) => !knownIso.has(item.iso));
  const dobConflict = !dob && !!otherDate;

  const candidates = documentCandidates(raw, back.documentNumber, dateDigits);
  let documentHit: "equal" | "ocr" | "miss" = "miss";
  let documentConflict: string | null = null;
  const expectedId = back.documentNumber.toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const candidate of candidates) {
    const outcome = classifyDiff(expectedId, candidate);
    if (outcome === "equal") documentHit = "equal";
    else if (outcome === "ocr" && documentHit !== "equal") documentHit = "ocr";
    else if (outcome === "mismatch" && documentHit === "miss") documentConflict = candidate;
  }
  if (documentHit !== "miss") documentConflict = null;

  const nameOk = lastHit && firstHit;
  const dobOk = !!dob;
  const docOk = documentHit !== "miss";
  const expOk = !!expiration;
  const matchedCount = [lastHit, firstHit, dobOk, docOk, expOk].filter(Boolean).length;
  const conflict = nameConflict || dobConflict || !!documentConflict;
  const pass = !conflict && (nameOk && (dobOk || docOk || expOk) || matchedCount >= 3);
  const relaxed = [last, first, middle, documentHit].includes("ocr") || [last, first].includes("edit") || !!dob?.ocr || !!expiration?.ocr;

  const checks: Check[] = [];
  const add = (id: string, title: string, status: Check["status"], severity: Check["severity"], detail: string) => {
    checks.push(check({ id, title, status, severity, kind: "front", certainty: status === "warn" ? "ambiguous" : "certain", detail }));
  };
  if (lastHit) add("front-last-name", "Front last name", "pass", "info", last === "equal" ? "Last name matches the barcode." : "Last name matches the barcode after reading characters OCR often confuses or drops.");
  if (firstHit) add("front-first-name", "Front first name", "pass", "info", first === "equal" ? "First name matches the barcode." : "First name matches the barcode after reading characters OCR often confuses or drops.");
  if (dobOk) add("front-dob", "Front date of birth", "pass", "info", dob?.ocr ? "Front date of birth matches the barcode after reading characters OCR often confuses." : "Front date of birth matches the barcode.");
  if (expOk) add("front-expiration", "Front expiration date", "pass", "info", expiration?.ocr ? "Front expiration date matches the barcode after reading characters OCR often confuses." : "Front expiration date matches the barcode.");
  if (docOk) add("front-document-number", "Front document number", "pass", "info", documentHit === "equal" ? "Document number matches the barcode." : "Document number matches the barcode after reading characters OCR often confuses.");

  const person = [firstHit ? back.firstName : "", lastHit ? back.lastName : ""].filter(Boolean).join(" ");
  const upper = raw.toUpperCase();
  const support: string[] = [];
  const stateCode = (jurisdiction?.code ?? back.jurisdiction ?? "").toUpperCase();
  const stateName = jurisdiction?.name ?? "";
  if ((stateCode.length >= 2 && new RegExp(`\\b${escapeRegExp(stateCode)}\\b`).test(upper)) || (stateName && upper.includes(stateName.toUpperCase()))) support.push(stateName || stateCode);
  const city = back.city.trim().toUpperCase();
  if (city.length >= 4 && new RegExp(`\\b${escapeRegExp(city)}\\b`).test(upper)) support.push(back.city);
  const zip = back.postal.replace(/\D/g, "").slice(0, 5);
  if (zip.length === 5 && new RegExp(`\\b${zip}\\b`).test(upper)) support.push(`ZIP ${zip}`);
  if (back.sex === "M" && /\bMALE\b/.test(upper)) support.push("sex M");
  if (back.sex === "F" && /\bFEMALE\b/.test(upper)) support.push("sex F");
  const supportSentence = support.length ? ` The front also shows ${readableList(support)}.` : "";

  if (conflict) {
    const problems: string[] = [];
    if (nameConflict) {
      add("front-name", "Front name", "fail", "critical", `Front name ${conflictNames[0]} conflicts with barcode name ${[back.firstName, back.lastName].filter(Boolean).join(" ")}.`);
      problems.push(`the name ${conflictNames[0]}`);
    }
    if (dobConflict && otherDate) {
      add("front-dob", "Front date of birth", "fail", "critical", `Front date of birth ${otherDate.iso} conflicts with barcode date of birth ${back.dateOfBirth}.`);
      problems.push(`date of birth ${otherDate.iso}`);
    }
    if (documentConflict) {
      add("front-document-number", "Front document number", "fail", "critical", `Front document number ${documentConflict} conflicts with barcode document number ${expectedId}.`);
      problems.push(`document number ${documentConflict}`);
    }
    const barcodeBits = [person || [back.firstName, back.lastName].filter(Boolean).join(" "), back.dateOfBirth ?? "", expectedId].filter(Boolean);
    checks.push(summary(
      "fail",
      "Front conflicts with barcode",
      `The front shows ${readableList(problems)}. The barcode identity is ${readableList(barcodeBits)}. Hold the sale for a manager. This is a review flag, not an accusation.`,
      "critical",
    ));
    return checks;
  }

  if (pass) {
    const bits = [
      person,
      dobOk && back.dateOfBirth ? `date of birth ${back.dateOfBirth}` : "",
      docOk ? `document number ${expectedId}` : "",
      expOk && back.expirationDate ? `expiration ${back.expirationDate}` : "",
    ].filter(Boolean);
    const lead = relaxed
      ? `Front text matches the barcode for ${readableList(bits)} after reading characters OCR often confuses or drops.`
      : `Front text matches the barcode for ${readableList(bits)}.`;
    checks.push(summary("pass", "Front matches barcode", `${lead}${supportSentence}`, "info"));
    return checks;
  }

  const foundBits = [
    person ? `the name ${person}` : "",
    dobOk && back.dateOfBirth ? `date of birth ${back.dateOfBirth}` : "",
    docOk ? `document number ${expectedId}` : "",
  ].filter(Boolean);
  const missing = [
    nameOk ? "" : "name",
    dobOk ? "" : "date of birth",
    docOk ? "" : "document number",
  ].filter(Boolean);
  const detail = foundBits.length
    ? `The front shows ${readableList(foundBits)}. The barcode ${readableList(missing)} ${missing.length === 1 ? "is" : "are"} still unconfirmed. Compare the card visually before accepting it.`
    : "The front text does not corroborate this person's name, date of birth, or document number from the barcode. Compare the card visually before accepting it.";
  checks.push(summary("warn", "Front needs review", detail, "major"));
  return checks;
}
