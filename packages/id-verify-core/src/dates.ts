export function isoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseAamvaDate(raw: string | undefined | null): string | null {
  return parseAamvaDateDetailed(raw).iso;
}

export type AamvaDateOrder = "MMDDCCYY" | "CCYYMMDD";

export function parseAamvaDateDetailed(raw: string | undefined | null, expected?: AamvaDateOrder): { iso: string | null; formatMismatch: boolean } {
  if (!raw) return { iso: null, formatMismatch: false };
  const digits = raw.trim();
  if (!/^\d{8}$/.test(digits)) return { iso: null, formatMismatch: false };
  const monthDay = isoDate(Number(digits.slice(4)), Number(digits.slice(0, 2)), Number(digits.slice(2, 4)));
  const yearMonth = isoDate(Number(digits.slice(0, 4)), Number(digits.slice(4, 6)), Number(digits.slice(6)));
  if (!expected) return { iso: monthDay ?? yearMonth, formatMismatch: false };
  const preferred = expected === "MMDDCCYY" ? monthDay : yearMonth;
  const opposite = expected === "MMDDCCYY" ? yearMonth : monthDay;
  if (preferred) return { iso: preferred, formatMismatch: false };
  if (opposite) return { iso: opposite, formatMismatch: true };
  return { iso: null, formatMismatch: false };
}

export function addYearsIso(iso: string, years: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const target = year + years;
  return isoDate(target, month, day) ?? (month === 2 && day === 29 ? isoDate(target, 2, 28) : null) ?? iso;
}

export function daysBetween(earlier: string, later: string): number {
  const ms = Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

export function formatAamvaDate(iso: string, format: "MMDDCCYY" | "CCYYMMDD" = "MMDDCCYY"): string {
  const [year, month, day] = iso.split("-");
  return format === "CCYYMMDD" ? `${year}${month}${day}` : `${month}${day}${year}`;
}

const MONTHS: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

const PERMANENT_EXPIRATION = /^(?:9{6,8}|0{6,8}|NEVER|NONE|NONEXP|NONEXPIRING|INDEF|INDEFINITE|PERMANENT|DOESNOTEXPIRE|NOEXPIRATION|NOEXPIRY|MILITARY|ACTIVEDUTY)$/;

export function isNonExpiringExpiration(raw: string | undefined | null): boolean {
  if (!raw || !raw.trim()) return false;
  return PERMANENT_EXPIRATION.test(raw.toUpperCase().replace(/[^A-Z0-9]/g, ""));
}

function monthToken(token: string): string {
  return token
    .replace(/[ÉÈÊË]/gi, "E")
    .replace(/[ÀÂÄ]/gi, "A")
    .replace(/[ÔÖ]/gi, "O")
    .replace(/[ÙÛÜ]/gi, "U")
    .replace(/[ÎÏ]/gi, "I")
    .replace(/Ç/gi, "C")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
}

function monthNumber(token: string): number | null {
  const key = monthToken(token);
  if (!key) return null;
  if (key.startsWith("JUIL")) return 7;
  if (key.startsWith("JUIN")) return 6;
  if (key.startsWith("FEV")) return 2;
  if (key.startsWith("AVR")) return 4;
  if (key.startsWith("AOU")) return 8;
  if (key.startsWith("MAI")) return 5;
  if (key.startsWith("JAN")) return 1;
  if (key.startsWith("FEB")) return 2;
  if (key.startsWith("MAR")) return 3;
  if (key.startsWith("APR")) return 4;
  if (key.startsWith("MAY")) return 5;
  if (key.startsWith("JUN")) return 6;
  if (key.startsWith("JUL")) return 7;
  if (key.startsWith("AUG")) return 8;
  if (key.startsWith("SEP")) return 9;
  if (key.startsWith("OCT")) return 10;
  if (key.startsWith("NOV")) return 11;
  if (key.startsWith("DEC")) return 12;
  return MONTHS[key.slice(0, 3)] ?? null;
}

function ocrDateDigits(value: string): string {
  return value.toUpperCase().replace(/[OQ]/g, "0").replace(/[IL|]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2").replace(/G/g, "6");
}

function tryParseFlexible(raw: string): string | null {
  const value = raw.trim().toUpperCase()
    .replace(/[ÉÈÊË]/g, "E")
    .replace(/[ÀÂÄ]/g, "A")
    .replace(/[ÔÖ]/g, "O")
    .replace(/[ÙÛÜ]/g, "U")
    .replace(/[ÎÏ]/g, "I")
    .replace(/Ç/g, "C");
  let   match = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (match) return isoDate(Number(match[3]), Number(match[1]), Number(match[2]));
  match = value.match(/^(\d{4})\s+(\d{1,2})\s+(\d{1,2})$/);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = value.match(/^(\d{1,2})\s+(\d{1,2})\s+(\d{4})$/);
  if (match) return isoDate(Number(match[3]), Number(match[1]), Number(match[2]));
  match = value.match(/^(\d{8})$/);
  if (match) return parseAamvaDate(match[1]);
  match = value.match(/^([A-Z]{3,12})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (match) {
    const month = monthNumber(match[1]);
    if (!month) return null;
    return isoDate(Number(match[3]), month, Number(match[2]));
  }
  match = value.match(/^(\d{1,2})\s+([A-Z]{3,12})\s+(\d{4})$/);
  if (match) {
    const month = monthNumber(match[2]);
    if (!month) return null;
    return isoDate(Number(match[3]), month, Number(match[1]));
  }
  return null;
}

export function parseFlexibleDate(raw: string | undefined | null): { iso: string | null; ocrAdjusted: boolean } {
  if (!raw || !raw.trim()) return { iso: null, ocrAdjusted: false };
  const direct = tryParseFlexible(raw);
  if (direct) return { iso: direct, ocrAdjusted: false };
  const adjusted = tryParseFlexible(ocrDateDigits(raw));
  if (adjusted) return { iso: adjusted, ocrAdjusted: true };
  return { iso: null, ocrAdjusted: false };
}

export function shiftIso(iso: string, delta: { years?: number; days?: number }): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (delta.years) date.setUTCFullYear(date.getUTCFullYear() + delta.years);
  if (delta.days) date.setUTCDate(date.getUTCDate() + delta.days);
  return date.toISOString().slice(0, 10);
}

export function todayIso(timeZone = "America/New_York", now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function ageOn(dob: string, asOf: string): number {
  let age = Number(asOf.slice(0, 4)) - Number(dob.slice(0, 4));
  if (asOf.slice(5) < dob.slice(5)) age -= 1;
  return age;
}

export function ageBracket(age: number | null): string {
  if (age == null) return "unknown";
  if (age < 18) return "under-18";
  if (age < 21) return "18-20";
  return "21-plus";
}

export function yearsBetween(earlier: string, later: string): number {
  const ms = Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`);
  return ms / (365.25 * 24 * 3600 * 1000);
}

export function expandMrzYear(yy: number, kind: "dob" | "expiry", asOfYear: number): number {
  const recent = 2000 + yy;
  const prior = 1900 + yy;
  if (kind === "dob") return recent > asOfYear ? prior : recent;
  if (recent >= asOfYear - 40 && recent <= asOfYear + 20) return recent;
  if (prior >= asOfYear - 40 && prior <= asOfYear + 20) return prior;
  return Math.abs(recent - asOfYear) <= Math.abs(prior - asOfYear) ? recent : prior;
}

export function parseMrzDate(yymmdd: string, kind: "dob" | "expiry", asOfYear: number): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const year = expandMrzYear(Number(yymmdd.slice(0, 2)), kind, asOfYear);
  return isoDate(year, Number(yymmdd.slice(2, 4)), Number(yymmdd.slice(4, 6)));
}

export function toMrzDate(iso: string): string {
  return `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
}
