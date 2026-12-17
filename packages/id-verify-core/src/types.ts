export type Verdict = "PASS" | "REVIEW" | "FAIL";
export type CheckStatus = "pass" | "warn" | "fail";
export type Severity = "info" | "minor" | "major" | "critical";
export type Certainty = "certain" | "ambiguous";
export type CheckKind = "structure" | "policy" | "identity" | "counterfeit" | "front" | "privacy" | "info";
export type DocumentHint = "auto" | "aamva" | "mrz" | "military" | "mexico";
export type ExpirationStatus = "valid" | "expired" | "unknown";

export interface Check {
  id: string;
  status: CheckStatus;
  severity: Severity;
  kind: CheckKind;
  certainty: Certainty;
  title: string;
  detail: string;
}

export interface FrontFields {
  fullName?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  dateOfBirth?: string;
  expirationDate?: string;
  issueDate?: string;
  documentNumber?: string;
  jurisdiction?: string;
  address?: string;
  sex?: string;
  height?: string;
  eyeColor?: string;
}

export interface BackIdentity {
  firstName: string;
  middleName: string;
  lastName: string;
  fullName: string;
  dateOfBirth: string | null;
  expirationDate: string | null;
  issueDate: string | null;
  documentNumber: string;
  jurisdiction: string | null;
  country: string | null;
  street: string;
  city: string;
  postal: string;
  addressLine: string;
  sex: "M" | "F" | "X" | null;
  heightInches: number | null;
  heightRaw: string | null;
  eyeColor: string | null;
  eyeRaw: string | null;
}

export interface EyeEvent {
  spec: "vizion-eye.v1";
  type:
    | "id.scan.completed"
    | "id.scan.review"
    | "id.scan.fail"
    | "id.scan.repeated_failure"
    | "id.override"
    | "id.scan.skipped";
  emittedAt: string;
  storeId?: string;
  registerId?: string;
  cashierId?: string;
  data: {
    verdict: string;
    documentType: string;
    issuer: string;
    ageBracket: string;
    confidence: number;
    flagIds: string[];
    count?: number;
  };
}

export interface VerifyResult {
  verdict: Verdict;
  confidence: number;
  cashierMessage: string;
  age: number | null;
  ageBracket: string;
  ageThreshold: number;
  meetsAgeRequirement: boolean | null;
  expiration: ExpirationStatus;
  documentType: string;
  documentTypeLabel: string;
  jurisdiction: { code: string; name: string; country: string } | null;
  iin: string | null;
  aamvaVersion: number | null;
  summary: {
    name: string;
    firstName: string;
    middleName: string;
    lastName: string;
    dateOfBirth: string | null;
    expirationDate: string | null;
    issueDate: string | null;
    documentNumber: string;
    address: string;
    sex: string | null;
    height: string | null;
    eyeColor: string | null;
  };
  checks: Check[];
  eyeEvent: EyeEvent;
  rulesVersion: string;
  imageRetention: "none";
  imageDiscarded: boolean;
  frontCaptureBlocked: boolean;
  jurisdictionSubfileTypes: string[];
  recognized: boolean;
}
