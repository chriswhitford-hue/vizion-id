const EYES: Record<string, string> = {
  BLK: "BLACK", BLACK: "BLACK",
  BLU: "BLUE", BLUE: "BLUE",
  BRO: "BROWN", BRN: "BROWN", BROWN: "BROWN",
  GRY: "GRAY", GRAY: "GRAY", GREY: "GRAY",
  GRN: "GREEN", GREEN: "GREEN",
  HAZ: "HAZEL", HAZEL: "HAZEL",
  MAR: "MAROON", MAROON: "MAROON",
  PNK: "PINK", PINK: "PINK",
  DIC: "DICHROMATIC", DICHROMATIC: "DICHROMATIC",
  UNK: "UNKNOWN", UNKNOWN: "UNKNOWN",
};

const HAIR = new Set([
  "BAL", "BLK", "BLN", "BRO", "GRY", "RED", "SDY", "WHI", "UNK",
  "BALD", "BLACK", "BLOND", "BLONDE", "BROWN", "GRAY", "GREY", "AUBURN", "SANDY", "WHITE", "UNKNOWN",
]);

export function isSentinel(raw: string | null | undefined): boolean {
  if (!raw || !raw.trim()) return true;
  return /^(?:none|unavl)$/i.test(raw.trim());
}

export function hairColorStatus(raw: string | null | undefined): "absent" | "known" | "unknown" {
  if (isSentinel(raw)) return "absent";
  const key = (raw ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  return HAIR.has(key) ? "known" : "unknown";
}

export function weightPounds(poundsRaw: string | null | undefined, kilogramsRaw: string | null | undefined): number | null {
  if (!isSentinel(poundsRaw)) {
    const match = (poundsRaw ?? "").trim().match(/\d{1,4}/);
    if (match) return Number(match[0]);
  }
  if (!isSentinel(kilogramsRaw)) {
    const match = (kilogramsRaw ?? "").trim().match(/\d{1,3}/);
    if (match) return Math.round(Number(match[0]) / 0.45359237);
  }
  return null;
}

export function canonicalEye(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const key = raw.toUpperCase().replace(/[^A-Z]/g, "");
  return EYES[key] ?? null;
}

export function parseSex(raw: string | null | undefined): "M" | "F" | "X" | null {
  if (!raw || !raw.trim()) return null;
  const value = raw.trim().toUpperCase();
  if (value === "1" || value === "M" || value === "MALE") return "M";
  if (value === "2" || value === "F" || value === "FEMALE") return "F";
  if (value === "9" || value === "X" || value === "U" || value === "<" || value === "UNSPECIFIED") return "X";
  return null;
}

export function parseHeightInches(raw: string | null | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const value = raw.trim().toUpperCase().replace(/["”]/g, "");
  let match = value.match(/(\d{2,3})\s*(IN|CM)\b/);
  if (match) {
    const amount = Number(match[1]);
    return match[2] === "CM" ? Math.round(amount / 2.54) : amount;
  }
  match = value.match(/(\d)\s*(?:'|FT|FEET)\s*-?\s*(\d{1,2})/);
  if (match) return Number(match[1]) * 12 + Number(match[2]);
  match = value.match(/^(\d)\s*[- ]\s*(\d{1,2})$/);
  if (match && Number(match[1]) >= 4 && Number(match[1]) <= 7) return Number(match[1]) * 12 + Number(match[2]);
  return null;
}

export function normalizeCountry(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const value = raw.trim().toUpperCase();
  if (value === "US" || value === "USA") return "USA";
  if (value === "CA" || value === "CAN") return "CAN";
  if (value === "MX" || value === "MEX") return "MEX";
  return value;
}

export function emptyIdentity(): import("./types.js").BackIdentity {
  return {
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
  };
}

export function finishIdentity(identity: import("./types.js").BackIdentity): import("./types.js").BackIdentity {
  const fullName = [identity.firstName, identity.middleName, identity.lastName].filter(Boolean).join(" ");
  const postal = identity.postal.replace(/\s+/g, "");
  const postal5 = postal.length >= 9 && /^\d+$/.test(postal) ? postal.slice(0, 5) : postal.slice(0, 10);
  const addressLine = [identity.street, identity.city, identity.jurisdiction, postal5].filter(Boolean).join(" ");
  return { ...identity, fullName: fullName || identity.fullName, addressLine, postal };
}
