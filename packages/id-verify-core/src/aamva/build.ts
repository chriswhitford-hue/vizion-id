import { formatAamvaDate } from "../dates.js";

export interface AamvaSubfile {
  type: string;
  elements: [string, string][];
}

export interface AamvaBuildInput {
  iin: string;
  version?: number;
  jurisdictionVersion?: number;
  fileType?: string;
  elements?: [string, string][];
  jurisdictionSubfileType?: string;
  jurisdictionElements?: [string, string][];
  subfiles?: AamvaSubfile[];
}

export interface StandardLicenseInput {
  iin: string;
  jurisdiction: string;
  country?: string;
  version?: number;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  dateOfBirth: string;
  issueDate: string;
  expirationDate: string;
  documentNumber: string;
  street?: string;
  city?: string;
  postal?: string;
  sex?: "M" | "F" | "X";
  heightInches?: number;
  eyeColor?: string;
  dateFormat?: "MMDDCCYY" | "CCYYMMDD";
  discriminator?: string;
  includeJurisdictionSubfile?: boolean;
  jurisdictionSubfileType?: string;
  extraElements?: [string, string][];
}

function encodeSubfile(type: string, elements: [string, string][]): string {
  const body = elements.map(([key, value]) => `${key}${value}`).join("\n");
  return `${type}${body}${body ? "\n" : ""}\r`;
}

export function buildAamvaBarcode(input: AamvaBuildInput): string {
  const version = String(input.version ?? 10).padStart(2, "0");
  const jurisdictionVersion = String(input.jurisdictionVersion ?? 1).padStart(2, "0");
  const fileType = input.fileType ?? "ANSI ";
  const subfiles: AamvaSubfile[] = input.subfiles ? [...input.subfiles] : [{ type: "DL", elements: input.elements ?? [] }];
  if (!input.subfiles && input.jurisdictionElements?.length) {
    subfiles.push({ type: input.jurisdictionSubfileType ?? "ZN", elements: input.jurisdictionElements });
  }
  const encoded = subfiles.map((subfile) => ({ type: subfile.type.slice(0, 2).toUpperCase(), record: encodeSubfile(subfile.type.slice(0, 2).toUpperCase(), subfile.elements) }));
  const count = String(encoded.length).padStart(2, "0");
  const header = `@\n\x1e\r${fileType}${input.iin}${version}${jurisdictionVersion}${count}`;
  let cursor = header.length + encoded.length * 10;
  let directory = "";
  let data = "";
  for (const subfile of encoded) {
    directory += `${subfile.type}${String(cursor).padStart(4, "0")}${String(subfile.record.length).padStart(4, "0")}`;
    data += subfile.record;
    cursor += subfile.record.length;
  }
  return header + directory + data;
}

export function buildStandardLicense(input: StandardLicenseInput): string {
  const version = input.version ?? 10;
  const sex = input.sex === "F" ? "2" : input.sex === "X" ? "9" : "1";
  const height = `${String(input.heightInches ?? 70).padStart(3, "0")} IN`;
  const format = input.dateFormat ?? (input.country === "CAN" ? "CCYYMMDD" : "MMDDCCYY");
  const elements: [string, string][] = [];
  const first = input.firstName ?? "JORDAN";
  const middle = input.middleName ?? "QUINN";
  const last = input.lastName ?? "FELLWORTH";
  if (version <= 1) elements.push(["DAA", `${last},${first},${middle}`]);
  else {
    elements.push(["DCS", last], ["DAC", first]);
    if (middle) elements.push(["DAD", middle]);
  }
  elements.push(
    ["DAQ", input.documentNumber],
    ["DBB", formatAamvaDate(input.dateOfBirth, format)],
    ["DBA", formatAamvaDate(input.expirationDate, format)],
    ["DBD", formatAamvaDate(input.issueDate, format)],
    ["DBC", sex],
    ["DAU", height],
    ["DAY", input.eyeColor ?? "BRO"],
    ["DAG", input.street ?? "418 OAK ST"],
    ["DAI", input.city ?? "RALEIGH"],
    ["DAJ", input.jurisdiction],
    ["DAK", input.postal ?? "27601"],
    ["DCG", input.country ?? "USA"],
    ["DCF", input.discriminator ?? `CF${input.documentNumber}`.replace(/[^A-Z0-9]/g, "").slice(0, 20)],
  );
  if (version >= 4) elements.push(["DDE", "N"], ["DDF", "N"], ["DDG", "N"], ["DCA", "C"], ["DCB", "NONE"], ["DCD", "NONE"]);
  for (const [key, value] of input.extraElements ?? []) {
    const index = elements.findIndex(([id]) => id === key);
    if (index >= 0) elements[index] = [key, value];
    else elements.push([key, value]);
  }
  const initial = input.jurisdiction.replace(/[^A-Z]/gi, "").slice(0, 1).toUpperCase() || "N";
  return buildAamvaBarcode({
    iin: input.iin,
    version,
    elements,
    jurisdictionSubfileType: input.jurisdictionSubfileType ?? `Z${initial}`,
    jurisdictionElements: input.includeJurisdictionSubfile === false ? undefined : [["ZZA", "CDS"]],
  });
}

export function withImpossibleSubfileOffset(payload: string): string {
  const typeIndex = payload.startsWith("@") ? 4 : 0;
  const typeLen = payload.startsWith("ANSI", typeIndex) && /\d/.test(payload[typeIndex + 4] ?? "") ? 4 : 5;
  const offsetAt = typeIndex + typeLen + 14;
  if (!/^\d{4}$/.test(payload.slice(offsetAt, offsetAt + 4))) throw new Error("Could not locate the first subfile offset");
  return `${payload.slice(0, offsetAt)}9999${payload.slice(offsetAt + 4)}`;
}

export function withBrokenSubfileLength(payload: string): string {
  const typeIndex = payload.startsWith("@") ? 4 : 0;
  const typeLen = payload.startsWith("ANSI", typeIndex) && /\d/.test(payload[typeIndex + 4] ?? "") ? 4 : 5;
  const lengthAt = typeIndex + typeLen + 18;
  if (!/^\d{4}$/.test(payload.slice(lengthAt, lengthAt + 4))) throw new Error("Could not locate the first subfile length");
  return `${payload.slice(0, lengthAt)}0001${payload.slice(lengthAt + 4)}`;
}

export function withMalformedCompliance(payload: string): string {
  if (!payload.startsWith("@\n\x1e\r")) throw new Error("Expected an AAMVA compliance header");
  return `@\n\x1f\r${payload.slice(4)}`;
}
