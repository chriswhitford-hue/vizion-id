import {
  ageOn,
  findJurisdictionByCode,
  findJurisdictionByIin,
  getDefaultRules,
  parseAamva,
  parseIne,
  parseMilitary,
  parseMrz,
  todayIso,
  verifyDocument,
  type BackIdentity,
} from "@cds/id-verify-core";
import { digestEqual } from "./auth.js";

export const INTELLICHECK_KEY_ENV = "VIZION_ID_INTELLICHECK_API_KEYS";
export const SOAP_ACTION = "http://icmobil.com/IDCheckWS/ProcessData";
const XML_TYPE = "text/xml; charset=utf-8";
const POUNDS_TO_KG = 0.45359237;
const INCHES_TO_CM = 2.54;
const AAMVA_TEST_IINS = new Set(["000000", "999999"]);

export interface IntellicheckInput {
  raw: string;
  contentType: string;
  soapAction: string;
  env: NodeJS.ProcessEnv;
  asOf?: string;
}

export interface IntellicheckOutput {
  status: number;
  contentType: string;
  body: string;
}

export function isIntellicheckPath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return path === "/idcheckws/idcheckws.asmx" || path === "/idcheckws.asmx";
}

export function readIntellicheckKeys(env: NodeJS.ProcessEnv): string[] {
  return (env[INTELLICHECK_KEY_ENV] ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
}

export function apiKeyAccepted(presented: string, allowed: readonly string[]): boolean {
  const candidate = presented.trim();
  if (allowed.length === 0) {
    digestEqual(candidate, " ");
    return false;
  }
  let matched = false;
  for (const key of allowed) {
    if (digestEqual(candidate, key)) matched = true;
  }
  return matched;
}

export function soapActionMatches(header: string): boolean {
  let value = header.trim();
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value === SOAP_ACTION;
}

export function xmlContentType(header: string): boolean {
  const media = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return media === "text/xml" || media === "application/soap+xml";
}

function xmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, digits: string) => String.fromCodePoint(Number.parseInt(digits, 16)))
    .replace(/&amp;/g, "&");
}

function elementText(xml: string, localName: string): string | null {
  const pattern = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${localName}(?=[\\s>/])[^>]*>([\\s\\S]*?)</(?:[A-Za-z_][\\w.-]*:)?${localName}>`);
  const match = pattern.exec(xml);
  return match ? xmlText(match[1] ?? "") : null;
}

function hasProcessData(xml: string): boolean {
  return /<(?:[A-Za-z_][\w.-]*:)?ProcessData(?=[\s>])/.test(xml);
}

export function decodeBase64Utf8(value: string): string | null {
  const compact = value.replace(/[\r\n\t ]/g, "");
  if (!compact) return null;
  if (compact.length % 4 === 1) return null;
  const padded = compact.length % 4 === 0 ? compact : `${compact}${"=".repeat(4 - (compact.length % 4))}`;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) return null;
  const buffer = Buffer.from(padded, "base64");
  const roundTrip = buffer.toString("base64").replace(/=+$/, "");
  if (roundTrip !== padded.replace(/=+$/, "")) return null;
  return buffer.toString("utf8");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function tag(name: string, value: string): string {
  return `        <${name}>${escapeXml(value)}</${name}>`;
}

function envelope(fields: [string, string][]): string {
  const body = fields.map(([name, value]) => tag(name, value)).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <soap:Body>
    <ProcessDataResponse xmlns="http://icmobil.com/IDCheckWS">
      <ProcessDataResult>
${body}
      </ProcessDataResult>
    </ProcessDataResponse>
  </soap:Body>
</soap:Envelope>
`;
}

function unauthorized(): IntellicheckOutput {
  return {
    status: 401,
    contentType: XML_TYPE,
    body: `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <soap:Fault>
      <faultcode>soap:Client</faultcode>
      <faultstring>Unauthorized</faultstring>
    </soap:Fault>
  </soap:Body>
</soap:Envelope>
`,
  };
}

function plain(status: number, body: string): IntellicheckOutput {
  return { status, contentType: "text/plain; charset=utf-8", body };
}

function shortResult(processResult: "DocumentProcessBadRead" | "DocumentProcessUnknown", extended = ""): IntellicheckOutput {
  return {
    status: 200,
    contentType: XML_TYPE,
    body: envelope([
      ["ProcessResult", processResult],
      ["ExtendedResultCode", extended],
      ["Age", "0"],
      ["UniqueID", "0"],
      ["TestCard", "false"],
      ["Expired", ""],
    ]),
  };
}

function monthDayYear(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
}

function feetInches(totalInches: number): string {
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches - feet * 12;
  return `${feet}'-${String(inches).padStart(2, "0")}"`;
}

function measureHeight(raw: string | undefined): { centimeters: string; feet: string } {
  if (!raw?.trim()) return { centimeters: "", feet: "" };
  const match = raw.trim().toUpperCase().match(/(\d{2,3})\s*(IN|CM)\b/);
  if (!match) return { centimeters: "", feet: "" };
  const amount = Number(match[1]);
  if (match[2] === "CM") {
    return { centimeters: String(amount), feet: feetInches(Math.round(amount / INCHES_TO_CM)) };
  }
  return { centimeters: String(Math.round(amount * INCHES_TO_CM)), feet: feetInches(amount) };
}

function leadingInt(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const match = raw.trim().match(/\d{1,3}/);
  return match ? Number(match[0]) : null;
}

function measureWeight(poundsRaw: string | undefined, kilogramsRaw: string | undefined): { pounds: string; kilograms: string } {
  const pounds = leadingInt(poundsRaw);
  const kilograms = leadingInt(kilogramsRaw);
  if (pounds == null && kilograms == null) return { pounds: "", kilograms: "" };
  if (pounds != null && kilograms != null) return { pounds: String(pounds), kilograms: String(kilograms) };
  if (pounds != null) return { pounds: String(pounds), kilograms: String(Math.round(pounds * POUNDS_TO_KG)) };
  return { pounds: String(Math.round((kilograms ?? 0) / POUNDS_TO_KG)), kilograms: String(kilograms) };
}

function formatPostal(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const collapsed = trimmed.replace(/\s+/g, "");
  if (/^\d{9}$/.test(collapsed)) return `${collapsed.slice(0, 5)}-${collapsed.slice(5)}`;
  if (/^\d{5}(?:-\d{4})?$/.test(collapsed)) return collapsed;
  if (/^[A-Za-z]\d[A-Za-z]\d[A-Za-z]\d$/.test(collapsed)) {
    const upper = collapsed.toUpperCase();
    return `${upper.slice(0, 3)} ${upper.slice(3)}`;
  }
  return trimmed;
}

function gender(raw: string | undefined): string {
  if (raw?.trim() === "1") return "M";
  if (raw?.trim() === "2") return "F";
  if (raw?.trim() === "9") return "X";
  return "";
}

function organDonor(raw: string | undefined): string {
  if (raw?.trim() === "1") return "Yes";
  if (raw?.trim() === "0") return "No";
  return "";
}

function explicitTestCard(groups: Record<string, string>[]): boolean {
  return groups.some((group) => Object.values(group).some((value) => /^TEST\s*CARD$/i.test(value.trim())));
}

function jurisdictionName(code: string | undefined, iin: string | null, country: string | null): { name: string; abbr: string } {
  const rules = getDefaultRules();
  const rule = findJurisdictionByCode(rules, code) ?? findJurisdictionByIin(rules, iin);
  if (rule) return { name: rule.name, abbr: rule.aamvaAbbr || rule.code };
  const nation = (country ?? "").trim().toUpperCase();
  if (nation === "USA" || nation === "US") return { name: "United States", abbr: "US" };
  if (nation === "CAN" || nation === "CA") return { name: "Canada", abbr: "CA" };
  if (nation === "MEX" || nation === "MX") return { name: "Mexico", abbr: "MX" };
  return { name: "", abbr: (code ?? "").trim().toUpperCase() };
}

function wholeAge(dob: string | null, asOf: string): string {
  if (!dob) return "0";
  const age = ageOn(dob, asOf);
  return String(age >= 0 ? age : 0);
}

function expiredFlag(expiration: string | null, asOf: string): "Yes" | "No" {
  if (!expiration) return "No";
  return expiration < asOf ? "Yes" : "No";
}

interface OkDocument {
  mediaType: "Barcode" | "MRZ";
  testCard: boolean;
  identity: BackIdentity;
  elements: Record<string, string>;
  iin: string | null;
  address1: string;
  address2: string;
  classCode: string;
  restrictions: string;
  endorsements: string;
  donor: string;
  hair: string;
  eye: string;
  heightRaw: string | null;
  poundsRaw: string | undefined;
  kilogramsRaw: string | undefined;
  postalRaw: string;
  genderRaw: string | undefined;
  ssn: string;
  extended?: string;
}

function okResponse(document: OkDocument, asOf: string): IntellicheckOutput {
  const place = jurisdictionName(document.identity.jurisdiction ?? undefined, document.iin, document.identity.country);
  const height = measureHeight(document.heightRaw ?? undefined);
  const weight = measureWeight(document.poundsRaw, document.kilogramsRaw);
  const number = document.identity.documentNumber;
  return {
    status: 200,
    contentType: XML_TYPE,
    body: envelope([
      ["ProcessResult", "DocumentProcessOK"],
      ["ExtendedResultCode", document.extended ?? ""],
      ["Age", wholeAge(document.identity.dateOfBirth, asOf)],
      ["UniqueID", "0"],
      ["TestCard", document.testCard ? "true" : "false"],
      ["Expired", expiredFlag(document.identity.expirationDate, asOf)],
      ["FirstName", document.identity.firstName],
      ["MiddleName", document.identity.middleName],
      ["LastName", document.identity.lastName],
      ["Address1", document.address1],
      ["Address2", document.address2],
      ["City", document.identity.city],
      ["State", place.abbr],
      ["PostalCode", formatPostal(document.postalRaw)],
      ["DateOfBirth", monthDayYear(document.identity.dateOfBirth)],
      ["HeightCentimeters", height.centimeters],
      ["HeightFeetInches", height.feet],
      ["WeightKilograms", weight.kilograms],
      ["WeightPounds", weight.pounds],
      ["EyeColor", document.eye],
      ["HairColor", document.hair],
      ["Gender", gender(document.genderRaw)],
      ["SocialSecurity", document.ssn],
      ["MediaType", document.mediaType],
      ["DLIDNumberRaw", number],
      ["DLIDNumberFormatted", number],
      ["Restrictions", document.restrictions],
      ["Endorsements", document.endorsements],
      ["DriverClass", document.classCode],
      ["OrganDonor", document.donor],
      ["ExpirationDate", monthDayYear(document.identity.expirationDate)],
      ["IssueDate", monthDayYear(document.identity.issueDate)],
      ["IssuingJurisdictionCvt", place.name],
      ["IssuingJurisdictionAbbrv", place.abbr],
    ]),
  };
}

function fromIdentity(identity: BackIdentity, mediaType: "Barcode" | "MRZ", asOf: string, extras?: Partial<OkDocument>): IntellicheckOutput {
  return okResponse({
    mediaType,
    testCard: false,
    identity,
    elements: {},
    iin: null,
    address1: identity.street,
    address2: "",
    classCode: "",
    restrictions: "",
    endorsements: "",
    donor: "",
    hair: "",
    eye: identity.eyeRaw ?? "",
    heightRaw: identity.heightRaw,
    poundsRaw: undefined,
    kilogramsRaw: undefined,
    postalRaw: identity.postal,
    genderRaw: identity.sex === "M" ? "1" : identity.sex === "F" ? "2" : identity.sex === "X" ? "9" : undefined,
    ssn: "",
    ...extras,
  }, asOf);
}

function mostlyPrintable(value: string): boolean {
  if (!value) return false;
  let printable = 0;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) printable += 1;
  }
  return printable / value.length >= 0.9;
}

function fraudSignal(payload: string, asOf: string): { hard: string | null; soft: string; testIdentity: boolean } {
  const result = verifyDocument({ payload, asOf });
  const failed = (id: string) => result.checks.some((item) => item.id === id && item.status === "fail");
  const warned = (id: string) => result.checks.some((item) => item.id === id && item.status === "warn");
  const testIdentity = failed("signature:placeholder-last-name") || failed("signature:placeholder-first-name");
  const underage = result.checks.find((item) => item.id === "underage-until" && item.status === "fail");
  if (underage) {
    const detail = underage.detail;
    const code = detail.includes("DDH") ? "COUNTERFEIT_DDH_MISMATCH" : detail.includes("DDI") && !detail.includes("DDJ") ? "COUNTERFEIT_DDI_MISMATCH" : "COUNTERFEIT_DDJ_MISMATCH";
    return { hard: code, soft: "", testIdentity };
  }
  if (failed("duplicate-critical")) return { hard: "COUNTERFEIT_DUPLICATE_ELEMENT", soft: "", testIdentity };
  if (failed("card-revision")) return { hard: "COUNTERFEIT_REVISION_DATE", soft: "", testIdentity };
  if (failed("dl-encoding")) return { hard: "COUNTERFEIT_DL_ENCODING", soft: "", testIdentity };
  if (failed("subfile-integrity")) return { hard: "COUNTERFEIT_SUBFILE_INTEGRITY", soft: "", testIdentity };
  if (failed("counterfeit-escalation")) return { hard: "COUNTERFEIT_MULTIPLE", soft: "", testIdentity };
  const soft = warned("iin-jurisdiction") ? "WARN_IIN_DAJ_DIFFER"
    : warned("subfile-prefix") ? "WARN_SUBFILE_PREFIX"
    : warned("mandatory-aamva") ? "WARN_MISSING_ELEMENT"
    : warned("dl-encoding") ? "WARN_SOUNDEX"
    : warned("date-order") ? "WARN_DATE_ORDER"
    : failed("date-order") ? "DATE_ORDER_CONTRADICTION"
    : warned("card-revision") ? "WARN_CARD_REVISION"
    : "";
  return { hard: null, soft, testIdentity };
}

function documentFromScan(payload: string, asOf: string): IntellicheckOutput {
  if (!payload.trim()) return shortResult("DocumentProcessBadRead");
  const aamva = parseAamva(payload);
  if (aamva) {
    const identified = Boolean(aamva.fields.lastName || aamva.fields.firstName || aamva.fields.documentNumber || aamva.fields.dateOfBirth);
    if (!identified || aamva.structuralIssues.includes("header-truncated")) return shortResult("DocumentProcessBadRead");
    const groups = [aamva.elements, ...Object.values(aamva.jurisdictionSubfiles)];
    const signal = fraudSignal(payload, asOf);
    const testCard = (aamva.iin != null && AAMVA_TEST_IINS.has(aamva.iin)) || explicitTestCard(groups) || signal.testIdentity;
    if (signal.hard && !testCard) return shortResult("DocumentProcessUnknown", signal.hard);
    return okResponse({
      mediaType: "Barcode",
      testCard,
      extended: testCard ? "" : signal.soft,
      identity: aamva.fields,
      elements: aamva.elements,
      iin: aamva.iin,
      address1: aamva.elements.DAG ?? "",
      address2: aamva.elements.DAH ?? "",
      classCode: aamva.elements.DCA ?? "",
      restrictions: aamva.elements.DCB ?? "",
      endorsements: aamva.elements.DCD ?? "",
      donor: organDonor(aamva.elements.DDK),
      hair: aamva.elements.DAZ ?? "",
      eye: aamva.elements.DAY ?? "",
      heightRaw: aamva.elements.DAU ?? aamva.fields.heightRaw,
      poundsRaw: aamva.elements.DAW,
      kilogramsRaw: aamva.elements.DAX,
      postalRaw: aamva.elements.DAK ?? aamva.fields.postal,
      genderRaw: aamva.elements.DBC,
      ssn: aamva.elements.DBK ?? "",
    }, asOf);
  }
  const mrz = parseMrz(payload, asOf);
  if (mrz && (mrz.fields.lastName || mrz.fields.documentNumber)) {
    return fromIdentity({ ...mrz.fields, jurisdiction: mrz.issuingState || mrz.fields.jurisdiction }, "MRZ", asOf);
  }
  const military = parseMilitary(payload);
  if (military && (military.fields.lastName || military.fields.documentNumber)) {
    return fromIdentity(military.fields, "Barcode", asOf);
  }
  const ine = parseIne(payload);
  if (ine && (ine.fields.lastName || ine.fields.documentNumber)) {
    return fromIdentity(ine.fields, "Barcode", asOf);
  }
  if (/ANSI|AAMVA/.test(payload) || payload.startsWith("@")) return shortResult("DocumentProcessBadRead");
  if (mostlyPrintable(payload)) return shortResult("DocumentProcessUnknown");
  return shortResult("DocumentProcessBadRead");
}

export function handleIntellicheck(input: IntellicheckInput): IntellicheckOutput {
  try {
    if (!xmlContentType(input.contentType)) return plain(415, "Unsupported media type");
    if (!soapActionMatches(input.soapAction)) return plain(400, "Unsupported SOAP action");
    if (/<!DOCTYPE/i.test(input.raw) || /<!ENTITY/i.test(input.raw)) return plain(400, "The request was refused");
    if (!hasProcessData(input.raw)) return plain(400, "ProcessData is required");
    const apiKey = elementText(input.raw, "apiKey") ?? "";
    const allowed = readIntellicheckKeys(input.env);
    if (!apiKeyAccepted(apiKey, allowed)) return unauthorized();
    const encoded = elementText(input.raw, "base64Data");
    const payload = encoded == null ? null : decodeBase64Utf8(encoded);
    if (payload == null) return shortResult("DocumentProcessBadRead");
    return documentFromScan(payload, input.asOf ?? todayIso());
  } catch {
    return plain(500, "Request failed");
  }
}
