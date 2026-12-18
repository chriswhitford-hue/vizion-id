import type { DlEncodingRule } from "../rules/load.js";

const CODE: Record<string, string> = {};
for (const letter of "BFPV") CODE[letter] = "1";
for (const letter of "CGJKQSXZ") CODE[letter] = "2";
for (const letter of "DT") CODE[letter] = "3";
CODE.L = "4";
for (const letter of "MN") CODE[letter] = "5";
CODE.R = "6";
for (const letter of "AEIOUHWY") CODE[letter] = "0";

export function simplifiedSoundex(surname: string): string {
  const letters = surname.toUpperCase().replace(/[^A-Z]/g, "");
  if (!letters) return "0000";
  let previous = CODE[letters[0]] ?? "0";
  let digits = "";
  for (let index = 1; index < letters.length; index += 1) {
    const digit = CODE[letters[index]] ?? "0";
    if (digit === previous) continue;
    previous = digit;
    digits += digit;
  }
  return `${letters[0]}${digits.replace(/0/g, "")}000`.slice(0, 4);
}

export interface EncodingFinding {
  status: "pass" | "warn" | "fail";
  detail: string;
}

function block(month: number, day: number, factor: number, offset: number): string {
  return String((month - 1) * factor + day + offset).padStart(3, "0");
}

function dobParts(iso: string): { yy: string; month: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  return { yy: iso.slice(2, 4), month: Number(iso.slice(5, 7)), day: Number(iso.slice(8, 10)) };
}

function matchesBlock(actual: string, month: number, day: number, factor: number, sex: "M" | "F" | "X" | null, femaleOffset: number): boolean {
  const male = block(month, day, factor, 0);
  const female = block(month, day, factor, femaleOffset);
  if (sex === "F") return actual === female;
  if (sex === "M") return actual === male;
  return actual === male || actual === female;
}

export function dlEncodingFinding(input: {
  rule: DlEncodingRule | undefined;
  documentNumber: string;
  lastName: string;
  dateOfBirth: string | null;
  sex: "M" | "F" | "X" | null;
  issueDate: string | null;
}): EncodingFinding | null {
  if (!input.rule || !input.documentNumber) return null;
  const number = input.documentNumber.toUpperCase().replace(/[\s-]/g, "");
  if (input.rule === "MD_MI_SOUNDEX_SOFT") {
    if (!/^[A-Z]/.test(number) || number.length < 4 || !input.lastName) return null;
    const soundex = simplifiedSoundex(input.lastName);
    if (number.slice(0, 4) === soundex) return { status: "pass", detail: "The license number starts with the surname Soundex code." };
    return { status: "warn", detail: `The license number starts with ${number.slice(0, 4)}, not the Soundex code ${soundex} for ${input.lastName}. A surname change can cause this. Compare the number printed on the card.` };
  }
  if (input.rule === "FL_LEGACY_PRE_2024_07_31" && (!input.issueDate || input.issueDate >= "2024-07-31")) return null;
  const expectedLength = input.rule === "IL_SOUNDEX_DOB" ? 12 : input.rule === "WI_SOUNDEX_DOB" ? 14 : 13;
  if (number.length !== expectedLength || !/^[A-Z]\d+$/.test(number)) return null;
  const dob = input.dateOfBirth ? dobParts(input.dateOfBirth) : null;
  if (!dob) return null;
  const year = number.slice(7, 9);
  const dayCode = number.slice(9, 12);
  const factor = input.rule === "IL_SOUNDEX_DOB" ? 31 : 40;
  const femaleOffset = input.rule === "IL_SOUNDEX_DOB" ? 600 : 500;
  if (year !== dob.yy || !matchesBlock(dayCode, dob.month, dob.day, factor, input.sex, femaleOffset)) {
    return { status: "fail", detail: `The license number's birth year or day code does not match the date of birth${input.rule === "FL_LEGACY_PRE_2024_07_31" ? " on this pre-July 31, 2024 Florida card" : ""}.` };
  }
  if (input.lastName) {
    const soundex = simplifiedSoundex(input.lastName);
    if (number.slice(0, 4) !== soundex) {
      return { status: "warn", detail: `The birth date encoded in the license number matches, but the Soundex prefix is ${number.slice(0, 4)} rather than ${soundex}. A later surname change can leave the old prefix in place.` };
    }
  }
  return { status: "pass", detail: "The license number's birth date code matches the barcode date of birth." };
}

export function encodingAlignedNumber(
  rule: DlEncodingRule | undefined,
  surname: string,
  dob: string,
  sex: "M" | "F" | "X",
  example: string,
): string {
  if (!rule) return example;
  const soundex = simplifiedSoundex(surname);
  const parts = dobParts(dob);
  if (!parts) return example;
  const offset = sex === "F" ? 1 : 0;
  if (rule === "IL_SOUNDEX_DOB") return `${soundex}000${parts.yy}${block(parts.month, parts.day, 31, offset * 600)}`;
  if (rule === "WI_SOUNDEX_DOB") return `${soundex}000${parts.yy}${block(parts.month, parts.day, 40, offset * 500)}00`;
  if (rule === "FL_LEGACY_PRE_2024_07_31") return `${soundex}000${parts.yy}${block(parts.month, parts.day, 40, offset * 500)}0`;
  const tail = example.replace(/^[A-Za-z]/, "").replace(/\D/g, "");
  const rest = `${tail}000000000000`.slice(0, Math.max(0, example.length - 4));
  return `${soundex}${rest}`.slice(0, Math.max(example.length, soundex.length));
}
