import type { FrontFields } from "../types.js";

function labelKey(label: string): string {
  const raw = label.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/[A-Z]/.test(raw)) return raw;
  return raw.replace(/0/g, "O").replace(/1/g, "I").replace(/5/g, "S").replace(/8/g, "B").replace(/2/g, "Z").replace(/6/g, "G");
}

function assign(fields: FrontFields, label: string, value: string): void {
  const key = labelKey(label);
  const text = value.trim();
  if (!text) return;
  const given = () => {
    const parts = text.split(/\s+/);
    fields.firstName = fields.firstName || parts[0];
    if (parts.length > 1) fields.middleName = fields.middleName || parts.slice(1).join(" ");
  };
  if (["LN", "LAST", "LASTNAME", "FAMILY", "SURNAME", "NOM", "1"].includes(key)) fields.lastName = text;
  else if (["FN", "FIRST", "FIRSTNAME", "GIVEN", "GIVENNAMES", "PRENOM", "PRENOMS"].includes(key)) given();
  else if (key === "2") given();
  else if (["MN", "MIDDLE", "MIDDLENAME"].includes(key)) fields.middleName = text;
  else if (["DOB", "BIRTH", "BIRTHDATE", "DATEOFBIRTH", "DDN", "DATEDENAISSANCE", "NAISSANCE", "3"].includes(key)) fields.dateOfBirth = text;
  else if (["EXP", "EXPIRES", "EXPIRATION", "EXPIRY", "4B"].includes(key)) fields.expirationDate = text;
  else if (["ISS", "ISSUED", "ISSUEDATE", "4A"].includes(key)) fields.issueDate = text;
  else if (["DL", "DLN", "LIC", "LICENSE", "ID", "IDNO", "CUSTOMERID", "DOCUMENT", "DOCNO", "4D"].includes(key)) fields.documentNumber = text;
  else if (["STATE", "JURISDICTION", "ISSUER"].includes(key)) fields.jurisdiction = text;
  else if (["ADDR", "ADDRESS", "STREET"].includes(key)) fields.address = text;
  else if (["SEX", "GENDER", "15"].includes(key)) fields.sex = text;
  else if (["HGT", "HEIGHT", "HT"].includes(key)) fields.height = text;
  else if (["EYES", "EYE", "EYECOLOR"].includes(key)) fields.eyeColor = text;
  else if (key === "NAME") fields.fullName = text;
}

export function parseFrontText(text: string): FrontFields {
  const fields: FrontFields = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const labeled = trimmed.match(/^([A-Za-z0-9][A-Za-z0-9 ./-]{0,24}?)\s*[:=]\s*(.+)$/);
    const numbered = trimmed.match(/^(4[abdABD]|\d{1,2})\s+(.+)$/);
    if (labeled) assign(fields, labeled[1], labeled[2]);
    else if (numbered) assign(fields, numbered[1], numbered[2]);
  }
  return fields;
}

export function mergeFront(fields?: FrontFields, text?: string): FrontFields {
  const merged: FrontFields = { ...(text ? parseFrontText(text) : {}) };
  if (fields) {
    for (const [key, value] of Object.entries(fields) as [keyof FrontFields, string | undefined][]) {
      if (typeof value === "string" && value.trim()) merged[key] = value.trim();
    }
  }
  if (merged.fullName && (!merged.lastName || !merged.firstName)) {
    const source = merged.fullName.trim();
    if (source.includes(",")) {
      const [last, rest = ""] = source.split(",", 2);
      const given = rest.trim().split(/\s+/).filter(Boolean);
      merged.lastName = merged.lastName || last.trim();
      merged.firstName = merged.firstName || given[0];
      merged.middleName = merged.middleName || given.slice(1).join(" ");
    } else {
      const parts = source.split(/\s+/).filter(Boolean);
      if (parts.length === 1) merged.lastName = merged.lastName || parts[0];
      else if (parts.length === 2) {
        merged.firstName = merged.firstName || parts[0];
        merged.lastName = merged.lastName || parts[1];
      } else {
        merged.firstName = merged.firstName || parts[0];
        merged.lastName = merged.lastName || parts[parts.length - 1];
        merged.middleName = merged.middleName || parts.slice(1, -1).join(" ");
      }
    }
  }
  return merged;
}

export function frontHasData(fields: FrontFields): boolean {
  return Object.values(fields).some((value) => typeof value === "string" && value.trim().length > 0);
}
