import { canonicalEye, finishIdentity, normalizeCountry, parseHeightInches, parseSex } from "../descriptors.js";
import { parseAamvaDate } from "../dates.js";
import type { BackIdentity } from "../types.js";

export interface AamvaParse {
  compliance: "exact" | "malformed" | "absent";
  iin: string | null;
  version: number | null;
  jurisdictionVersion: number | null;
  entryCount: number | null;
  elements: Record<string, string>;
  jurisdictionSubfiles: Record<string, Record<string, string>>;
  flags: Record<string, string>;
  offsetsChecked: boolean;
  structuralIssues: string[];
  subfileTypes: string[];
  fields: BackIdentity;
}

interface DirectoryEntry {
  type: string;
  offset: number;
  declaredLength: number;
}

function extractElements(segment: string, skipType?: string): { elements: Record<string, string>; flags: Record<string, string> } {
  const elements: Record<string, string> = {};
  const flags: Record<string, string> = {};
  let index = skipType && segment.startsWith(skipType) ? skipType.length : 0;
  while (index < segment.length) {
    const char = segment[index];
    if (char === "\n" || char === "\r") {
      index += 1;
      continue;
    }
    if (char === "\x1e") {
      flags.embeddedRecordSeparator = "yes";
      index += 1;
      continue;
    }
    const id = segment.slice(index, index + 3);
    if (!/^[A-Z]{3}$/.test(id)) {
      index += 1;
      continue;
    }
    index += 3;
    let end = index;
    while (end < segment.length && segment[end] !== "\n" && segment[end] !== "\r" && segment[end] !== "\x1e") end += 1;
    if (segment[end] === "\x1e") flags.embeddedRecordSeparator = "yes";
    const raw = segment.slice(index, end);
    if (/^\s{8,}/.test(raw) || /\s{12,}$/.test(raw)) flags.excessivePadding = "yes";
    const value = raw.trim();
    if (elements[id] && elements[id] !== value) {
      flags.duplicateElement = "yes";
      if (id === "DBB" || id === "DBA" || id === "DAQ" || id === "DCS") flags.duplicateCriticalElement = "yes";
    }
    elements[id] = value;
    index = end < segment.length ? end + 1 : end;
  }
  return { elements, flags };
}

function splitLegacyName(value: string): { first: string; middle: string; last: string } {
  if (value.includes(",")) {
    const parts = value.split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.length >= 3) return { last: parts[0], first: parts[1], middle: parts.slice(2).join(" ") };
    const given = (parts[1] ?? "").split(/\s+/).filter(Boolean);
    return { last: parts[0] ?? "", first: given[0] ?? "", middle: given.slice(1).join(" ") };
  }
  if (value.includes("$") || value.includes("@")) {
    const parts = value.split(/[$|@]/).map((part) => part.trim()).filter(Boolean);
    return { last: parts[0] ?? "", first: parts[1] ?? "", middle: parts.slice(2).join(" ") };
  }
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return { last: tokens[0] ?? "", first: "", middle: "" };
  return { first: tokens[0], middle: tokens.slice(1, -1).join(" "), last: tokens[tokens.length - 1] };
}

function identityFromElements(elements: Record<string, string>): BackIdentity {
  let first = elements.DAC ?? "";
  let middle = elements.DAD ?? "";
  let last = elements.DCS ?? "";
  if (!last && elements.DAA) {
    const legacy = splitLegacyName(elements.DAA);
    first = first || legacy.first;
    middle = middle || legacy.middle;
    last = legacy.last;
  }
  if (!first && elements.DCT) {
    const given = elements.DCT.trim().split(/\s+/).filter(Boolean);
    first = given[0] ?? "";
    middle = middle || given.slice(1).join(" ");
  }
  const heightRaw = elements.DAU ?? null;
  const eyeRaw = elements.DAY ?? null;
  return finishIdentity({
    firstName: first,
    middleName: middle,
    lastName: last,
    fullName: "",
    dateOfBirth: parseAamvaDate(elements.DBB),
    expirationDate: parseAamvaDate(elements.DBA),
    issueDate: parseAamvaDate(elements.DBD),
    documentNumber: elements.DAQ ?? "",
    jurisdiction: elements.DAJ ?? null,
    country: normalizeCountry(elements.DCG),
    street: [elements.DAG, elements.DAH].filter(Boolean).join(" "),
    city: elements.DAI ?? "",
    postal: elements.DAK ?? "",
    addressLine: "",
    sex: parseSex(elements.DBC),
    heightInches: parseHeightInches(heightRaw),
    heightRaw,
    eyeColor: canonicalEye(eyeRaw),
    eyeRaw,
  });
}

export function parseAamva(payload: string): AamvaParse | null {
  const text = payload.replace(/^\uFEFF/, "");
  if (!/ANSI|AAMVA/.test(text)) return null;
  const compliance: AamvaParse["compliance"] = text.startsWith("@\n\x1e\r") ? "exact" : text.startsWith("@") ? "malformed" : "absent";
  let typeIndex = compliance === "absent" ? text.search(/ANSI |AAMVA|ANSI/) : 4;
  if (typeIndex < 0) typeIndex = text.search(/ANSI |AAMVA/);
  if (typeIndex < 0) return null;
  const typeLen = text.startsWith("ANSI", typeIndex) && /\d/.test(text[typeIndex + 4] ?? "") ? 4 : 5;
  const numericAt = typeIndex + typeLen;
  const iinRaw = text.slice(numericAt, numericAt + 6);
  const versionRaw = text.slice(numericAt + 6, numericAt + 8);
  const jurisdictionVersionRaw = text.slice(numericAt + 8, numericAt + 10);
  const countRaw = text.slice(numericAt + 10, numericAt + 12);
  const structuralIssues: string[] = [];
  if (!/^\d{6}$/.test(iinRaw) || !/^\d{2}$/.test(versionRaw) || !/^\d{2}$/.test(countRaw)) {
    structuralIssues.push("header-truncated");
  }
  const entryCount = /^\d{2}$/.test(countRaw) ? Number(countRaw) : 0;
  const headerEnd = numericAt + 12;
  const entries: DirectoryEntry[] = [];
  if (entryCount < 1 || entryCount > 8) structuralIssues.push("subfile-count");
  else {
    for (let index = 0; index < entryCount; index += 1) {
      const chunk = text.slice(headerEnd + index * 10, headerEnd + index * 10 + 10);
      if (!/^[A-Z]{2}\d{8}$/.test(chunk)) {
        structuralIssues.push("subfile-directory");
        break;
      }
      entries.push({ type: chunk.slice(0, 2), offset: Number(chunk.slice(2, 6)), declaredLength: Number(chunk.slice(6, 10)) });
    }
  }
  const offsetsChecked = compliance !== "absent" && !structuralIssues.includes("subfile-directory") && !structuralIssues.includes("header-truncated");
  if (offsetsChecked) {
    let cursor = headerEnd + entryCount * 10;
    entries.forEach((entry, index) => {
      if (entry.offset !== cursor || entry.offset < 0 || entry.offset + entry.declaredLength > text.length) structuralIssues.push("subfile-range");
      const next = entries[index + 1];
      if (next && entry.offset + entry.declaredLength !== next.offset) structuralIssues.push("subfile-length");
      if (next && entry.offset + entry.declaredLength > next.offset) structuralIssues.push("subfile-overlap");
      cursor = entry.offset + entry.declaredLength;
    });
    if (entries.length && cursor !== text.length) structuralIssues.push("subfile-length");
  }
  const flags: Record<string, string> = {};
  const jurisdictionSubfiles: Record<string, Record<string, string>> = {};
  const buckets: { type: string; elements: Record<string, string> }[] = [];
  const usable = entries.filter((entry) => entry.offset >= 0 && entry.offset < text.length);
  const slices = usable.length
    ? usable.map((entry, index) => {
        const next = usable[index + 1];
        const end = offsetsChecked ? Math.min(text.length, entry.offset + Math.max(entry.declaredLength, 0)) : Math.min(text.length, next?.offset ?? text.length);
        return { type: entry.type, segment: text.slice(entry.offset, Math.max(end, entry.offset)) };
      })
    : [{ type: "DL", segment: text.slice(headerEnd + Math.max(entryCount, 0) * 10) }];
  for (const slice of slices) {
    if (slice.segment && !slice.segment.includes("\r")) structuralIssues.push("subfile-terminator");
    const extracted = extractElements(slice.segment, slice.type);
    Object.assign(flags, extracted.flags);
    if (slice.type.startsWith("Z")) jurisdictionSubfiles[slice.type] = extracted.elements;
    else buckets.push({ type: slice.type, elements: extracted.elements });
  }
  const elements: Record<string, string> = {};
  for (const bucket of [...buckets].sort((left, right) => Number(left.type === "DL") - Number(right.type === "DL"))) {
    Object.assign(elements, bucket.elements);
  }
  return {
    compliance,
    iin: /^\d{6}$/.test(iinRaw) ? iinRaw : null,
    version: /^\d{2}$/.test(versionRaw) ? Number(versionRaw) : null,
    jurisdictionVersion: /^\d{2}$/.test(jurisdictionVersionRaw) ? Number(jurisdictionVersionRaw) : null,
    entryCount: /^\d{2}$/.test(countRaw) ? entryCount : null,
    elements,
    jurisdictionSubfiles,
    flags,
    offsetsChecked,
    structuralIssues: [...new Set(structuralIssues)],
    subfileTypes: entries.map((entry) => entry.type),
    fields: identityFromElements(elements),
  };
}
