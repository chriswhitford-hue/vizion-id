import { finishIdentity, parseHeightInches, parseSex } from "../descriptors.js";
import { parseFlexibleDate } from "../dates.js";
import type { BackIdentity } from "../types.js";

export interface SpecialParse {
  family: "military" | "ine";
  documentType: string;
  documentTypeLabel: string;
  fields: BackIdentity;
  elements: Record<string, string>;
}

function linesOf(payload: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of payload.split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Z][A-Z0-9_]{1,20})\s*[:=]\s*(.*)$/);
    if (match) fields[match[1]] = match[2].trim();
  }
  return fields;
}

function identity(parts: Partial<BackIdentity>): BackIdentity {
  return finishIdentity({
    firstName: "",
    middleName: "",
    lastName: "",
    fullName: "",
    dateOfBirth: null,
    expirationDate: null,
    issueDate: null,
    documentNumber: "",
    jurisdiction: null,
    country: null,
    street: "",
    city: "",
    postal: "",
    addressLine: "",
    sex: null,
    heightInches: null,
    heightRaw: null,
    eyeColor: null,
    eyeRaw: null,
    ...parts,
  });
}

const DOD_EPOCH = Date.UTC(1000, 0, 1);
const PDT = new Set(["S", "N", "P", "D", "F", "T", "I"]);
const BRANCH: Record<string, string> = { A: "USA", C: "USCG", D: "DOD", F: "USAF", H: "USPHS", M: "USMC", N: "USN", O: "NOAA" };

function militaryText(payload: string): string {
  return payload.replace(/^\uFEFF/, "").trim();
}

function base32Int(chunk: string): number | null {
  if (!/^[0-9A-V]+$/i.test(chunk)) return null;
  const value = Number.parseInt(chunk, 32);
  return Number.isFinite(value) ? value : null;
}

function base32Days(iso: string, width: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const days = Math.round((Date.UTC(year, month - 1, day) - DOD_EPOCH) / 86400000);
  return days.toString(32).toUpperCase().padStart(width, "0");
}

function base32Number(value: number, width: number): string {
  return value.toString(32).toUpperCase().padStart(width, "0");
}

function padField(value: string, width: number): string {
  return `${value.toUpperCase()}${" ".repeat(width)}`.slice(0, width);
}

function dodDate(chunk: string): string | null {
  const days = base32Int(chunk);
  if (days == null || days < 0) return null;
  const iso = new Date(DOD_EPOCH + days * 86400000).toISOString().slice(0, 10);
  const year = Number(iso.slice(0, 4));
  if (year < 1920 || year > 2100) return null;
  return iso;
}

interface DodPdf {
  kind: "pdf417";
  version: "1" | "N";
  edipi: string;
  firstName: string;
  lastName: string;
  middleInitial: string;
  dateOfBirth: string;
  issueDate: string;
  expirationDate: string;
  branch: string;
  rank: string;
}

interface DodCode39 {
  kind: "code39";
  edipi: string;
  branch: string;
}

function parseDodPdf417(text: string): DodPdf | null {
  if ((text.length !== 88 && text.length !== 89) || (text[0] !== "1" && text[0] !== "N")) return null;
  if (text[0] === "N" && text.length !== 89) return null;
  if (text[0] === "1" && text.length !== 88) return null;
  if (base32Int(text.slice(1, 7)) == null || base32Int(text.slice(8, 15)) == null) return null;
  if (!PDT.has(text[7] ?? "") || !BRANCH[text[66] ?? ""]) return null;
  const dateOfBirth = dodDate(text.slice(61, 65));
  const issueDate = dodDate(text.slice(79, 83));
  const expirationDate = dodDate(text.slice(83, 87));
  if (!dateOfBirth || !issueDate || !expirationDate) return null;
  const edipiValue = base32Int(text.slice(8, 15));
  if (edipiValue == null) return null;
  return {
    kind: "pdf417",
    version: text[0],
    edipi: String(edipiValue).padStart(10, "0"),
    firstName: text.slice(15, 35).trim(),
    lastName: text.slice(35, 61).trim(),
    middleInitial: text.length === 89 ? text.slice(88, 89).trim() : "",
    dateOfBirth,
    issueDate,
    expirationDate,
    branch: BRANCH[text[66]] ?? text[66],
    rank: text.slice(69, 75).trim(),
  };
}

function parseDodCode39(text: string): DodCode39 | null {
  if (text.length !== 18 || text[0] !== "1") return null;
  if (base32Int(text.slice(1, 7)) == null) return null;
  if (!PDT.has(text[7] ?? "") || !/^[A-Z0-9]$/.test(text[15] ?? "") || !BRANCH[text[16] ?? ""]) return null;
  const edipiValue = base32Int(text.slice(8, 15));
  if (edipiValue == null) return null;
  return { kind: "code39", edipi: String(edipiValue).padStart(10, "0"), branch: BRANCH[text[16]] ?? text[16] };
}

export function buildDodPdf417(input: {
  version?: "1" | "N";
  edipi: string;
  firstName: string;
  lastName: string;
  middleInitial?: string;
  dateOfBirth: string;
  expirationDate: string;
  issueDate: string;
  branch?: string;
  rank?: string;
  pdt?: string;
}): string {
  const version = input.version ?? "N";
  const branch = input.branch && input.branch.length === 1 ? input.branch : "N";
  let body = `${version}${base32Number(1, 6)}${input.pdt ?? "S"}${base32Number(Number(input.edipi), 7)}`;
  body += padField(input.firstName, 20);
  body += padField(input.lastName, 26);
  body += dodDateCode(input.dateOfBirth);
  body += `A${branch}01`;
  body += padField(input.rank ?? "PO2", 6);
  body += "GG05";
  body += dodDateCode(input.issueDate);
  body += dodDateCode(input.expirationDate);
  body += "1";
  if (version === "N") body += (input.middleInitial ?? "Q").slice(0, 1).toUpperCase() || "Q";
  return body;
}

function dodDateCode(iso: string): string {
  return base32Days(iso, 4);
}

export function buildDodCode39(input: { edipi: string; branch?: string; pdt?: string }): string {
  const branch = input.branch && input.branch.length === 1 ? input.branch : "N";
  return `1${base32Number(1, 6)}${input.pdt ?? "S"}${base32Number(Number(input.edipi), 7)}A${branch}1`;
}

export function isMilitaryPayload(payload: string): boolean {
  const text = militaryText(payload);
  return text.startsWith("USMIL") || text.startsWith("MIL^") || parseDodPdf417(text) != null || parseDodCode39(text) != null;
}

export function buildMilitaryBarcode(input: {
  edipi: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  dateOfBirth: string;
  expirationDate: string;
  issueDate?: string;
  branch?: string;
  rank?: string;
}): string {
  return [
    "USMIL",
    `EDIPI:${input.edipi}`,
    `LAST:${input.lastName}`,
    `FIRST:${input.firstName}`,
    `MIDDLE:${input.middleName ?? ""}`,
    `DOB:${input.dateOfBirth}`,
    `EXP:${input.expirationDate}`,
    `ISS:${input.issueDate ?? ""}`,
    `BRANCH:${input.branch ?? "NAVY"}`,
    `RANK:${input.rank ?? "PO2"}`,
  ].join("\n");
}

export function parseMilitary(payload: string): SpecialParse | null {
  const text = militaryText(payload);
  const pdf417 = parseDodPdf417(text);
  if (pdf417) {
    return {
      family: "military",
      documentType: "US_MILITARY",
      documentTypeLabel: "U.S. military ID",
      elements: { EDIPI: pdf417.edipi, BRANCH: pdf417.branch, RANK: pdf417.rank, VERSION: pdf417.version },
      fields: identity({
        firstName: pdf417.firstName,
        middleName: pdf417.middleInitial,
        lastName: pdf417.lastName,
        documentNumber: pdf417.edipi,
        dateOfBirth: pdf417.dateOfBirth,
        expirationDate: pdf417.expirationDate,
        issueDate: pdf417.issueDate,
        jurisdiction: "US-MIL",
        country: "USA",
      }),
    };
  }
  const code39 = parseDodCode39(text);
  if (code39) {
    return {
      family: "military",
      documentType: "US_MILITARY_CODE39",
      documentTypeLabel: "U.S. military ID",
      elements: { EDIPI: code39.edipi, BRANCH: code39.branch },
      fields: identity({
        documentNumber: code39.edipi,
        jurisdiction: "US-MIL",
        country: "USA",
      }),
    };
  }
  let edipi = "";
  let last = "";
  let first = "";
  let middle = "";
  let dob = "";
  let exp = "";
  let issue = "";
  let branch = "";
  if (text.startsWith("MIL^")) {
    const parts = text.split("^");
    last = parts[1] ?? "";
    first = parts[2] ?? "";
    middle = parts[3] ?? "";
    dob = parts[4] ?? "";
    exp = parts[5] ?? "";
    edipi = parts[6] ?? "";
    branch = parts[7] ?? "";
  } else if (text.startsWith("USMIL")) {
    const fields = linesOf(text);
    edipi = fields.EDIPI ?? "";
    last = fields.LAST ?? "";
    first = fields.FIRST ?? "";
    middle = fields.MIDDLE ?? "";
    dob = fields.DOB ?? "";
    exp = fields.EXP ?? "";
    issue = fields.ISS ?? "";
    branch = fields.BRANCH ?? "";
  } else return null;
  return {
    family: "military",
    documentType: "US_MILITARY",
    documentTypeLabel: "U.S. military ID",
    elements: { EDIPI: edipi, BRANCH: branch },
    fields: identity({
      firstName: first,
      middleName: middle,
      lastName: last,
      documentNumber: edipi,
      dateOfBirth: parseFlexibleDate(dob).iso,
      expirationDate: parseFlexibleDate(exp).iso,
      issueDate: parseFlexibleDate(issue).iso,
      jurisdiction: "US-MIL",
      country: "USA",
    }),
  };
}

export function isInePayload(payload: string): boolean {
  return payload.trim().startsWith("MEXINE");
}

export function buildIneBarcode(input: {
  cic: string;
  ocr?: string;
  curp?: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  dateOfBirth: string;
  expirationDate: string;
  issueDate?: string;
  sex?: "H" | "M";
  address?: string;
}): string {
  return [
    "MEXINE",
    `CIC:${input.cic}`,
    `OCR:${input.ocr ?? ""}`,
    `CURP:${input.curp ?? ""}`,
    `LAST:${input.lastName}`,
    `FIRST:${input.firstName}`,
    `MIDDLE:${input.middleName ?? ""}`,
    `DOB:${input.dateOfBirth}`,
    `EXP:${input.expirationDate}`,
    `ISS:${input.issueDate ?? ""}`,
    `SEX:${input.sex ?? "H"}`,
    `ADDRESS:${input.address ?? ""}`,
  ].join("\n");
}

export function parseIne(payload: string): SpecialParse | null {
  if (!isInePayload(payload)) return null;
  const fields = linesOf(payload);
  const sexRaw = (fields.SEX ?? "").toUpperCase();
  const sex = sexRaw === "H" || sexRaw === "HOMBRE" ? "M" : sexRaw === "M" || sexRaw === "MUJER" ? "F" : parseSex(sexRaw);
  const documentNumber = fields.CIC || fields.OCR || fields.CURP || "";
  return {
    family: "ine",
    documentType: "MX_INE",
    documentTypeLabel: "Mexico INE / IFE",
    elements: { CIC: fields.CIC ?? "", OCR: fields.OCR ?? "", CURP: fields.CURP ?? "" },
    fields: identity({
      firstName: fields.FIRST ?? "",
      middleName: fields.MIDDLE ?? "",
      lastName: fields.LAST ?? "",
      documentNumber,
      dateOfBirth: parseFlexibleDate(fields.DOB).iso,
      expirationDate: parseFlexibleDate(fields.EXP).iso,
      issueDate: parseFlexibleDate(fields.ISS).iso,
      jurisdiction: "MX-INE",
      country: "MEX",
      street: fields.ADDRESS ?? "",
      sex,
      addressLine: fields.ADDRESS ?? "",
    }),
  };
}

export function parseHeightField(value: string | undefined): number | null {
  return parseHeightInches(value);
}
