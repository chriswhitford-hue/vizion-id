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

export function isMilitaryPayload(payload: string): boolean {
  const text = payload.trim();
  return text.startsWith("USMIL") || text.startsWith("MIL^");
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
  const text = payload.trim();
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
