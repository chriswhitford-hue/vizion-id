import { finishIdentity, parseSex } from "../descriptors.js";
import { parseMrzDate, toMrzDate } from "../dates.js";
import type { BackIdentity } from "../types.js";

const WEIGHTS = [7, 3, 1];

export function mrzValue(char: string): number {
  if (char === "<") return 0;
  if (char >= "0" && char <= "9") return char.charCodeAt(0) - 48;
  if (char >= "A" && char <= "Z") return char.charCodeAt(0) - 55;
  return -1;
}

export function checkDigit(input: string): string {
  let sum = 0;
  for (let index = 0; index < input.length; index += 1) {
    const value = mrzValue(input[index]);
    if (value < 0) throw new Error(`Invalid MRZ character ${input[index]}`);
    sum += value * WEIGHTS[index % 3];
  }
  return String(sum % 10);
}

function pad(value: string, length: number): string {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9<]/g, "<");
  return `${cleaned}${"<".repeat(length)}`.slice(0, length);
}

function nameField(last: string, given: string): string {
  const token = (value: string) => value.toUpperCase().trim().replace(/[^A-Z ]/g, "").replace(/ +/g, "<");
  return `${token(last)}<<${token(given)}`;
}

export interface MrzBuildInput {
  documentCode?: string;
  issuingState: string;
  nationality?: string;
  lastName: string;
  givenNames: string;
  documentNumber: string;
  dateOfBirth: string;
  expirationDate: string;
  sex?: string;
  optional?: string;
  rawMrzDates?: boolean;
}

function dates(input: MrzBuildInput): { dob: string; exp: string } {
  if (input.rawMrzDates) return { dob: input.dateOfBirth, exp: input.expirationDate };
  return { dob: toMrzDate(input.dateOfBirth), exp: toMrzDate(input.expirationDate) };
}

function sexChar(sex: string | undefined): string {
  if (sex === "F" || sex === "2") return "F";
  if (sex === "X" || sex === "9" || sex === "<") return "<";
  return "M";
}

export function buildTd3(input: MrzBuildInput): string {
  const { dob, exp } = dates(input);
  const doc = pad(input.documentNumber, 9);
  const optional = pad(input.optional ?? "", 14);
  const docCheck = checkDigit(doc);
  const dobCheck = checkDigit(dob);
  const expCheck = checkDigit(exp);
  const optionalCheck = checkDigit(optional);
  const nationality = pad(input.nationality ?? input.issuingState, 3);
  const withoutComposite = `${doc}${docCheck}${nationality}${dob}${dobCheck}${sexChar(input.sex)}${exp}${expCheck}${optional}${optionalCheck}`;
  const composite = checkDigit(`${doc}${docCheck}${dob}${dobCheck}${exp}${expCheck}${optional}${optionalCheck}`);
  const line2 = `${withoutComposite}${composite}`;
  const line1 = `${pad(input.documentCode ?? "P<", 2)}${pad(input.issuingState, 3)}${pad(nameField(input.lastName, input.givenNames), 39)}`;
  return `${line1}\n${line2}`;
}

export function buildTd2(input: MrzBuildInput): string {
  const { dob, exp } = dates(input);
  const doc = pad(input.documentNumber, 9);
  const optional = pad(input.optional ?? "", 7);
  const docCheck = checkDigit(doc);
  const dobCheck = checkDigit(dob);
  const expCheck = checkDigit(exp);
  const nationality = pad(input.nationality ?? input.issuingState, 3);
  const partial = `${doc}${docCheck}${nationality}${dob}${dobCheck}${sexChar(input.sex)}${exp}${expCheck}${optional}`;
  const composite = checkDigit(`${doc}${docCheck}${dob}${dobCheck}${exp}${expCheck}${optional}`);
  const line2 = `${partial}${composite}`;
  const line1 = `${pad(input.documentCode ?? "I<", 2)}${pad(input.issuingState, 3)}${pad(nameField(input.lastName, input.givenNames), 31)}`;
  return `${line1}\n${line2}`;
}

export function buildTd1(input: MrzBuildInput): string {
  const { dob, exp } = dates(input);
  const doc = pad(input.documentNumber, 9);
  const optional1 = pad(input.optional ?? "", 15);
  const optional2 = pad("", 11);
  const docCheck = checkDigit(doc);
  const dobCheck = checkDigit(dob);
  const expCheck = checkDigit(exp);
  const line1 = `${pad(input.documentCode ?? "I<", 2)}${pad(input.issuingState, 3)}${doc}${docCheck}${optional1}`;
  const nationality = pad(input.nationality ?? input.issuingState, 3);
  const line2Body = `${dob}${dobCheck}${sexChar(input.sex)}${exp}${expCheck}${nationality}${optional2}`;
  const composite = checkDigit(`${line1.slice(5)}${dob}${dobCheck}${exp}${expCheck}${optional2}`);
  const line2 = `${line2Body}${composite}`;
  const line3 = pad(nameField(input.lastName, input.givenNames), 30);
  return `${line1}\n${line2}\n${line3}`;
}

export function splitMrz(payload: string): string[] | null {
  const lines = payload.trim().toUpperCase().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const exact = (length: number, count: number) => lines.length === count && lines.every((line) => line.length === length && /^[A-Z0-9<]+$/.test(line));
  if (exact(44, 2) || exact(36, 2) || exact(30, 3)) return lines;
  const one = payload.trim().toUpperCase();
  if (!/^[A-Z0-9<]+$/.test(one)) return null;
  if (one.length === 88) return [one.slice(0, 44), one.slice(44)];
  if (one.length === 72) return [one.slice(0, 36), one.slice(36)];
  if (one.length === 90) return [one.slice(0, 30), one.slice(30, 60), one.slice(60)];
  return null;
}

export interface MrzParse {
  format: "TD1" | "TD2" | "TD3";
  documentCode: string;
  issuingState: string;
  nationality: string;
  fields: BackIdentity;
  checkFailures: { id: string; detail: string }[];
  checksRun: number;
  documentType: string;
  documentTypeLabel: string;
  ocrRepaired?: boolean;
}

const NUMERIC_OCR: Record<string, string> = { O: "0", I: "1", L: "1", S: "5", B: "8", Z: "2", G: "6" };
const ALPHA_OCR: Record<string, string> = { "0": "O", "1": "I", "5": "S", "8": "B", "2": "Z" };

function repairSpan(chars: string[], start: number, end: number, map: Record<string, string>): void {
  for (let index = start; index < end && index < chars.length; index += 1) {
    const next = map[chars[index] ?? ""];
    if (next) chars[index] = next;
  }
}

function repairLine(line: string, numeric: Array<[number, number]>, alpha: Array<[number, number]>): string {
  const chars = line.split("");
  for (const [start, end] of numeric) repairSpan(chars, start, end, NUMERIC_OCR);
  for (const [start, end] of alpha) repairSpan(chars, start, end, ALPHA_OCR);
  return chars.join("");
}

function repairMrzLines(lines: string[]): string | null {
  const format = lines[0]?.length === 44 ? "TD3" : lines[0]?.length === 36 ? "TD2" : "TD1";
  const repaired = lines.map((line, index) => {
    if (format === "TD3" && index === 0) return repairLine(line, [], [[2, 5], [5, 44]]);
    if (format === "TD3" && index === 1) return repairLine(line, [[9, 10], [13, 20], [21, 28], [42, 44]], [[10, 13], [20, 21]]);
    if (format === "TD2" && index === 0) return repairLine(line, [], [[2, 5], [5, 36]]);
    if (format === "TD2" && index === 1) return repairLine(line, [[9, 10], [13, 20], [21, 28], [35, 36]], [[10, 13], [20, 21]]);
    if (format === "TD1" && index === 0) return repairLine(line, [[14, 15]], [[2, 5]]);
    if (format === "TD1" && index === 1) return repairLine(line, [[0, 7], [8, 15], [29, 30]], [[7, 8], [15, 18]]);
    if (format === "TD1" && index === 2) return repairLine(line, [], [[0, 30]]);
    return line;
  });
  const next = repaired.join("\n");
  return next === lines.join("\n") ? null : next;
}

function parseName(field: string): { first: string; middle: string; last: string } {
  const trimmed = field.replace(/<+$/g, "");
  const [primary = "", secondary = ""] = trimmed.split("<<");
  const last = primary.replace(/</g, " ").replace(/\s+/g, " ").trim();
  const given = secondary.replace(/</g, " ").replace(/\s+/g, " ").trim();
  const parts = given.split(" ").filter(Boolean);
  return { last, first: parts[0] ?? "", middle: parts.slice(1).join(" ") };
}

export function parseMrz(payload: string, asOf: string): MrzParse | null {
  const first = parseMrzOnce(payload, asOf);
  if (!first || first.checkFailures.length === 0) return first;
  const lines = splitMrz(payload);
  const repaired = lines ? repairMrzLines(lines) : null;
  if (!repaired) return first;
  const second = parseMrzOnce(repaired, asOf);
  if (!second || second.checkFailures.length > 0) return first;
  return { ...second, ocrRepaired: true };
}

function parseMrzOnce(payload: string, asOf: string): MrzParse | null {
  const lines = splitMrz(payload);
  if (!lines) return null;
  const asOfYear = Number(asOf.slice(0, 4));
  const failures: { id: string; detail: string }[] = [];
  let checksRun = 0;
  const format = lines[0].length === 44 ? "TD3" : lines[0].length === 36 ? "TD2" : "TD1";
  const documentCode = lines[0].slice(0, 2);
  const issuingState = lines[0].slice(2, 5).replace(/<+$/g, "");
  let nationality = "";
  let doc = "";
  let dobRaw = "";
  let expRaw = "";
  let sex = "";
  let nameSource = "";
  if (format === "TD3") {
    const line = lines[1];
    doc = line.slice(0, 9);
    dobRaw = line.slice(13, 19);
    expRaw = line.slice(21, 27);
    sex = line[20];
    nationality = line.slice(10, 13);
    nameSource = lines[0].slice(5);
    checksRun += 4;
    if (line[9] !== checkDigit(doc)) failures.push({ id: "mrz-document-number", detail: "Document number check digit does not match." });
    if (line[19] !== checkDigit(dobRaw)) failures.push({ id: "mrz-birth", detail: "Date of birth check digit does not match." });
    if (line[27] !== checkDigit(expRaw)) failures.push({ id: "mrz-expiry", detail: "Expiration check digit does not match." });
    const optional = line.slice(28, 42);
    if (line[42] !== checkDigit(optional)) failures.push({ id: "mrz-optional", detail: "Optional data check digit does not match." });
    const compositeSource = line.slice(0, 10) + line.slice(13, 20) + line.slice(21, 43);
    checksRun += 1;
    if (line[43] !== checkDigit(compositeSource)) failures.push({ id: "mrz-composite", detail: "Composite check digit does not match." });
  } else if (format === "TD2") {
    const line = lines[1];
    doc = line.slice(0, 9);
    dobRaw = line.slice(13, 19);
    expRaw = line.slice(21, 27);
    sex = line[20];
    nationality = line.slice(10, 13);
    nameSource = lines[0].slice(5);
    const optional = line.slice(28, 35);
    checksRun += 4;
    if (line[9] !== checkDigit(doc)) failures.push({ id: "mrz-document-number", detail: "Document number check digit does not match." });
    if (line[19] !== checkDigit(dobRaw)) failures.push({ id: "mrz-birth", detail: "Date of birth check digit does not match." });
    if (line[27] !== checkDigit(expRaw)) failures.push({ id: "mrz-expiry", detail: "Expiration check digit does not match." });
    const compositeSource = line.slice(0, 10) + line.slice(13, 20) + line.slice(21, 35);
    if (line[35] !== checkDigit(compositeSource)) failures.push({ id: "mrz-composite", detail: "Composite check digit does not match." });
  } else {
    const line1 = lines[0];
    const line2 = lines[1];
    doc = line1.slice(5, 14);
    dobRaw = line2.slice(0, 6);
    expRaw = line2.slice(8, 14);
    sex = line2[7];
    nationality = line2.slice(15, 18);
    nameSource = lines[2];
    checksRun += 4;
    if (line1[14] !== checkDigit(doc)) failures.push({ id: "mrz-document-number", detail: "Document number check digit does not match." });
    if (line2[6] !== checkDigit(dobRaw)) failures.push({ id: "mrz-birth", detail: "Date of birth check digit does not match." });
    if (line2[14] !== checkDigit(expRaw)) failures.push({ id: "mrz-expiry", detail: "Expiration check digit does not match." });
    const compositeSource = `${line1.slice(5)}${line2.slice(0, 7)}${line2.slice(8, 15)}${line2.slice(18, 29)}`;
    if (line2[29] !== checkDigit(compositeSource)) failures.push({ id: "mrz-composite", detail: "Composite check digit does not match." });
  }
  const name = parseName(nameSource);
  const displayNumber = doc.replace(/<+$/g, "").replace(/</g, "") || doc;
  const issuer = issuingState.replace(/</g, "");
  const nation = nationality.replace(/</g, "");
  const passport = documentCode.startsWith("P");
  const mexicanId = !passport && issuer === "MEX";
  const documentType = passport
    ? issuer === "USA" ? "US_PASSPORT" : issuer === "CAN" ? "CA_PASSPORT" : issuer === "MEX" ? "MX_PASSPORT" : "PASSPORT"
    : mexicanId ? "MX_MATRICULA" : issuer === "USA" ? "US_PASSPORT_CARD" : format === "TD2" ? "TD2" : "ID_CARD";
  const documentTypeLabel = documentType === "MX_MATRICULA"
    ? "Matrícula consular"
    : documentType === "US_PASSPORT_CARD"
      ? "U.S. passport card"
      : documentType.endsWith("PASSPORT") || documentType === "PASSPORT"
        ? "Passport"
        : format === "TD2"
          ? "TD2 travel document"
          : "Identity card";
  const fields = finishIdentity({
    firstName: name.first,
    middleName: name.middle,
    lastName: name.last,
    fullName: "",
    dateOfBirth: parseMrzDate(dobRaw, "dob", asOfYear),
    expirationDate: parseMrzDate(expRaw, "expiry", asOfYear),
    issueDate: null,
    documentNumber: displayNumber,
    jurisdiction: nation || issuer,
    country: issuer,
    street: "",
    city: "",
    postal: "",
    addressLine: "",
    sex: parseSex(sex),
    heightInches: null,
    heightRaw: null,
    eyeColor: null,
    eyeRaw: null,
  });
  return { format, documentCode, issuingState: issuer, nationality: nation, fields, checkFailures: failures, checksRun, documentType, documentTypeLabel, ocrRepaired: false };
}
