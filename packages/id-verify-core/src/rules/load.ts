export type DlEncodingRule = "IL_SOUNDEX_DOB" | "WI_SOUNDEX_DOB" | "FL_LEGACY_PRE_2024_07_31" | "MD_MI_SOUNDEX_SOFT";

export interface JurisdictionRule {
  code: string;
  name: string;
  country: string;
  kind: string;
  iins: string[];
  aliases: string[];
  aamvaAbbr: string;
  maxValidityYears: number;
  frontPhotoAllowed: boolean;
  jurisdictionSubfilePrefix?: string;
  dlEncodingRule?: DlEncodingRule;
  documentNumber: {
    description: string;
    patterns: string[];
    examples: { valid: string[]; invalid: string[] };
  };
  notes: string;
}

export interface VersionWindow {
  version: number;
  minIssueYear: number;
  maxIssueYear: number;
}

export interface CounterfeitSignature {
  id: string;
  title: string;
  detail: string;
  severity: "fail" | "warn";
  target: string;
  pattern: string;
}

export interface RulesManifest {
  packId: string;
  version: string;
  published: string;
  publisher: string;
  description: string;
  sources: string[];
  ageThreshold: number;
  versionWindowSlackYears: number;
  maxDocumentValidityYears: number;
  toggles: Record<string, boolean>;
}

export interface RulesPack {
  manifest: RulesManifest;
  jurisdictions: JurisdictionRule[];
  versionWindows: VersionWindow[];
  signatures: CounterfeitSignature[];
}

export interface ActiveCheck {
  id: string;
  source: "engine" | "signature";
  summary: string;
}

const TOGGLE_KEYS = [
  "headerCompliance",
  "subfileIntegrity",
  "iinRegistry",
  "iinJurisdictionMatch",
  "versionDateWindow",
  "dateSanity",
  "requiredElements",
  "documentNumberFormat",
  "countryConsistency",
  "physicalRange",
  "nameSanity",
  "mrzCheckDigits",
  "frontCrossReference",
  "counterfeitSignatures",
] as const;

const ENGINE_CHECKS: [string, (typeof TOGGLE_KEYS)[number], string][] = [
  ["header-compliance", "headerCompliance", "AAMVA compliance bytes @ LF RS CR"],
  ["subfile-integrity", "subfileIntegrity", "Subfile offset and length integrity"],
  ["iin-registry", "iinRegistry", "Issuer identification number is assigned"],
  ["iin-jurisdiction", "iinJurisdictionMatch", "IIN jurisdiction matches the printed state"],
  ["aamva-version", "versionDateWindow", "AAMVA version is plausible for the issue date"],
  ["required-elements", "requiredElements", "Required barcode elements are present"],
  ["date-sanity", "dateSanity", "Issue, birth, and expiration dates are possible"],
  ["document-number-format", "documentNumberFormat", "Document number matches the jurisdiction pattern"],
  ["country-consistency", "countryConsistency", "Country code matches the issuer"],
  ["name-sanity", "nameSanity", "Name fields do not contain digits"],
  ["physical-descriptors", "physicalRange", "Height and eye color are in a possible range"],
  ["age-threshold", "dateSanity", "Calculated age meets the configured threshold"],
  ["expiration", "dateSanity", "Document is unexpired"],
  ["mrz-check-digits", "mrzCheckDigits", "ICAO 9303 check digits"],
  ["front-cross-reference", "frontCrossReference", "Front-of-card fields agree with the barcode"],
];

export function toggleEnabled(rules: RulesPack, key: string): boolean {
  return rules.manifest.toggles[key] !== false;
}

export function listActiveChecks(rules: RulesPack): ActiveCheck[] {
  const checks: ActiveCheck[] = ENGINE_CHECKS.filter(([, toggle]) => toggleEnabled(rules, toggle)).map(([id, , summary]) => ({
    id,
    source: "engine" as const,
    summary,
  }));
  if (toggleEnabled(rules, "counterfeitSignatures")) {
    for (const signature of rules.signatures) {
      checks.push({ id: signature.id, source: "signature", summary: signature.title });
    }
  }
  return checks;
}

function asString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function compilePattern(pattern: string, label: string, errors: string[]): RegExp | null {
  if (pattern.length > 200) {
    errors.push(`${label} pattern is longer than 200 characters`);
    return null;
  }
  if (/\\[2-9]/.test(pattern) || /\(\?R\)/.test(pattern) || /\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) {
    errors.push(`${label} pattern is not an allowed regular expression`);
    return null;
  }
  try {
    return new RegExp(pattern);
  } catch {
    errors.push(`${label} pattern does not compile`);
    return null;
  }
}

function sanitizeJurisdiction(raw: unknown, errors: string[], index: number): JurisdictionRule | null {
  if (!raw || typeof raw !== "object") {
    errors.push(`Jurisdiction ${index} is not an object`);
    return null;
  }
  const row = raw as Record<string, unknown>;
  const code = asString(row.code, 16);
  const name = asString(row.name, 80);
  const country = asString(row.country, 8);
  const kind = asString(row.kind, 32);
  if (!code || !name || !country || !kind) {
    errors.push(`Jurisdiction ${index} is missing code, name, country, or kind`);
    return null;
  }
  const iins = Array.isArray(row.iins) ? row.iins.filter((iin): iin is string => typeof iin === "string") : [];
  if (iins.some((iin) => !/^\d{6}$/.test(iin))) {
    errors.push(`${code} has an IIN that is not 6 digits`);
    return null;
  }
  const document = row.documentNumber as { description?: unknown; patterns?: unknown; examples?: { valid?: unknown; invalid?: unknown } } | undefined;
  const patterns = Array.isArray(document?.patterns) ? document.patterns.filter((pattern): pattern is string => typeof pattern === "string") : [];
  if (!patterns.length) {
    errors.push(`${code} needs at least one document-number pattern`);
    return null;
  }
  const compiled = patterns.map((pattern, patternIndex) => compilePattern(pattern, `${code} pattern ${patternIndex + 1}`, errors));
  if (compiled.some((pattern) => !pattern)) return null;
  const valid = Array.isArray(document?.examples?.valid) ? document.examples.valid.filter((item): item is string => typeof item === "string") : [];
  const invalid = Array.isArray(document?.examples?.invalid) ? document.examples.invalid.filter((item): item is string => typeof item === "string") : [];
  for (const sample of valid) {
    if (!compiled.some((pattern) => pattern?.test(sample))) errors.push(`${code} valid example ${sample} does not match its pattern`);
  }
  for (const sample of invalid) {
    if (sample && compiled.some((pattern) => pattern?.test(sample))) errors.push(`${code} invalid example ${sample} matches its pattern`);
  }
  return {
    code,
    name,
    country,
    kind,
    iins,
    aliases: Array.isArray(row.aliases) ? row.aliases.filter((alias): alias is string => typeof alias === "string").slice(0, 8) : [],
    aamvaAbbr: asString(row.aamvaAbbr, 16) ?? code,
    maxValidityYears: typeof row.maxValidityYears === "number" ? row.maxValidityYears : 8,
    frontPhotoAllowed: row.frontPhotoAllowed !== false,
    documentNumber: {
      description: asString(document?.description, 240) ?? "Document number pattern",
      patterns,
      examples: { valid, invalid },
    },
    notes: typeof row.notes === "string" ? row.notes.slice(0, 2000) : "",
    ...optionalJurisdictionFields(row, code, errors),
  };
}

const ENCODING_RULES = new Set(["IL_SOUNDEX_DOB", "WI_SOUNDEX_DOB", "FL_LEGACY_PRE_2024_07_31", "MD_MI_SOUNDEX_SOFT"]);

function optionalJurisdictionFields(row: Record<string, unknown>, code: string, errors: string[]): Pick<JurisdictionRule, "jurisdictionSubfilePrefix" | "dlEncodingRule"> {
  const extra: Pick<JurisdictionRule, "jurisdictionSubfilePrefix" | "dlEncodingRule"> = {};
  if (row.jurisdictionSubfilePrefix != null && row.jurisdictionSubfilePrefix !== "") {
    const prefix = asString(row.jurisdictionSubfilePrefix, 2);
    if (!prefix || !/^Z[A-Z]$/.test(prefix)) errors.push(`${code} jurisdictionSubfilePrefix must look like ZN`);
    else extra.jurisdictionSubfilePrefix = prefix;
  }
  if (row.dlEncodingRule != null && row.dlEncodingRule !== "") {
    const rule = asString(row.dlEncodingRule, 40);
    if (!rule || !ENCODING_RULES.has(rule)) errors.push(`${code} has an unknown dlEncodingRule`);
    else extra.dlEncodingRule = rule as JurisdictionRule["dlEncodingRule"];
  }
  return extra;
}

export function assembleRulesPack(input: {
  manifest: unknown;
  jurisdictions: unknown;
  versionWindows: unknown;
  signatures: unknown;
}): { pack: RulesPack | null; errors: string[] } {
  const errors: string[] = [];
  const manifestRaw = input.manifest as Record<string, unknown> | null;
  if (!manifestRaw || typeof manifestRaw !== "object") {
    return { pack: null, errors: ["Manifest is missing"] };
  }
  const version = asString(manifestRaw.version, 40);
  const packId = asString(manifestRaw.packId, 80);
  if (!version || !packId) errors.push("Manifest needs packId and version");
  const toggles: Record<string, boolean> = {};
  const rawToggles = manifestRaw.toggles;
  if (rawToggles && typeof rawToggles === "object") {
    for (const key of TOGGLE_KEYS) {
      const value = (rawToggles as Record<string, unknown>)[key];
      if (typeof value === "boolean") toggles[key] = value;
    }
  }
  const jurisdictions = Array.isArray(input.jurisdictions)
    ? input.jurisdictions.map((row, index) => sanitizeJurisdiction(row, errors, index)).filter((row): row is JurisdictionRule => !!row)
    : [];
  if (!Array.isArray(input.jurisdictions)) errors.push("Jurisdictions must be an array");
  if (jurisdictions.filter((row) => row.kind === "us-state").length < 50) errors.push("Rules pack must include all 50 U.S. states");
  const seenCodes = new Set<string>();
  const seenIins = new Set<string>();
  for (const row of jurisdictions) {
    if (seenCodes.has(row.code)) errors.push(`Duplicate jurisdiction code ${row.code}`);
    seenCodes.add(row.code);
    for (const iin of row.iins) {
      if (seenIins.has(iin)) errors.push(`Duplicate IIN ${iin}`);
      seenIins.add(iin);
    }
  }
  const versionWindows: VersionWindow[] = [];
  if (!Array.isArray(input.versionWindows)) errors.push("Version windows must be an array");
  else {
    for (const raw of input.versionWindows) {
      const row = raw as Partial<VersionWindow>;
      if (typeof row.version !== "number" || typeof row.minIssueYear !== "number" || typeof row.maxIssueYear !== "number") {
        errors.push("A version window is incomplete");
        continue;
      }
      versionWindows.push({ version: row.version, minIssueYear: row.minIssueYear, maxIssueYear: row.maxIssueYear });
    }
  }
  for (let versionNumber = 0; versionNumber <= 12; versionNumber += 1) {
    if (!versionWindows.some((window) => window.version === versionNumber)) errors.push(`Missing AAMVA version window ${versionNumber}`);
  }
  const signatures: CounterfeitSignature[] = [];
  if (!Array.isArray(input.signatures)) errors.push("Signatures must be an array");
  else {
    input.signatures.slice(0, 200).forEach((raw, index) => {
      const row = raw as Partial<CounterfeitSignature>;
      const id = asString(row.id, 80);
      const title = asString(row.title, 160);
      const detail = asString(row.detail, 600);
      const target = asString(row.target, 80);
      const pattern = typeof row.pattern === "string" ? row.pattern : "";
      if (!id || !title || !detail || !target || (row.severity !== "fail" && row.severity !== "warn")) {
        errors.push(`Signature ${index + 1} is incomplete`);
        return;
      }
      if (!compilePattern(pattern, id, errors)) return;
      signatures.push({ id, title, detail, severity: row.severity, target, pattern });
    });
  }
  if (errors.length || !version || !packId) return { pack: null, errors };
  const manifest: RulesManifest = {
    packId,
    version,
    published: asString(manifestRaw.published, 40) ?? "",
    publisher: asString(manifestRaw.publisher, 80) ?? "CDS Group, Inc.",
    description: typeof manifestRaw.description === "string" ? manifestRaw.description.slice(0, 1000) : "",
    sources: Array.isArray(manifestRaw.sources) ? manifestRaw.sources.filter((item): item is string => typeof item === "string").slice(0, 12) : [],
    ageThreshold: typeof manifestRaw.ageThreshold === "number" ? manifestRaw.ageThreshold : 21,
    versionWindowSlackYears: typeof manifestRaw.versionWindowSlackYears === "number" ? manifestRaw.versionWindowSlackYears : 4,
    maxDocumentValidityYears: typeof manifestRaw.maxDocumentValidityYears === "number" ? manifestRaw.maxDocumentValidityYears : 8,
    toggles,
  };
  return { pack: { manifest, jurisdictions, versionWindows, signatures }, errors: [] };
}

export function validateRulesPack(pack: RulesPack): string[] {
  return assembleRulesPack(pack).errors;
}

export function findJurisdictionByIin(rules: RulesPack, iin: string | null | undefined): JurisdictionRule | undefined {
  if (!iin) return undefined;
  return rules.jurisdictions.find((row) => row.iins.includes(iin));
}

export function findJurisdictionByCode(rules: RulesPack, code: string | null | undefined): JurisdictionRule | undefined {
  if (!code) return undefined;
  const compact = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return rules.jurisdictions.find((row) => {
    const names = [row.code, row.aamvaAbbr, row.name, ...row.aliases].map((name) => name.toUpperCase().replace(/[^A-Z0-9]/g, ""));
    return names.includes(compact);
  });
}

export function sameJurisdiction(rule: JurisdictionRule, code: string): boolean {
  const compact = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!compact) return false;
  const names = [rule.code, rule.aamvaAbbr, rule.name, ...rule.aliases].map((name) => name.toUpperCase().replace(/[^A-Z0-9]/g, ""));
  if (names.includes(compact)) return true;
  return compact.length >= 6 && names.some((name) => name.length >= 6 && (name.startsWith(compact) || compact.startsWith(name)));
}

export function canonicalJurisdiction(rules: RulesPack, value: string | null | undefined): string | null {
  return findJurisdictionByCode(rules, value)?.code ?? null;
}
