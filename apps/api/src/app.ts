import fs from "node:fs";
import path from "node:path";
import {
  assembleRulesPack,
  getDefaultRules,
  verifyDocument,
  type DocumentHint,
  type EyeEvent,
  type FrontFields,
  type RulesPack,
} from "@cds/id-verify-core";

export interface StoreRecord {
  id: string;
  boardId: string;
  name: string;
  state: string;
  moduleEnabled: boolean;
  ageThreshold: number;
}

export interface AuditRecord {
  id: string;
  at: string;
  storeId: string;
  boardId: string;
  registerId: string;
  cashierId: string;
  verdict: string;
  confidence: number;
  ageBracket: string;
  meetsAgeRequirement: boolean | null;
  expiration: string;
  documentType: string;
  issuer: string;
  rulesVersion: string;
  flagIds: string[];
  override?: { at: string; managerId: string; reason: string; note: string };
  eyeEvents: EyeEvent[];
}

export interface AppContext {
  rules: RulesPack;
  rulesError: string | null;
  stores: StoreRecord[];
  audit: AuditRecord[];
  failures: Map<string, number[]>;
  startedAt: number;
}

export interface ApiRequest {
  method: string;
  url: string;
  body?: unknown;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

const IMAGE_KEYS = ["frontImage", "image", "imageBase64", "photo", "frontPhoto", "imageData", "snapshot"];
export const MAX_BODY_BYTES = 48 * 1024;

export const SEED_STORES: StoreRecord[] = [
  { id: "cds-nc-charlotte", boardId: "NC-ABC", name: "Charlotte — NC ABC", state: "NC", moduleEnabled: true, ageThreshold: 21 },
  { id: "cds-sc-charleston", boardId: "SC-ABC", name: "Charleston — SC ABC", state: "SC", moduleEnabled: true, ageThreshold: 21 },
  { id: "cds-va-richmond", boardId: "VA-ABC", name: "Richmond — VA ABC", state: "VA", moduleEnabled: false, ageThreshold: 21 },
  { id: "cds-demo-lab", boardId: "CDS-LAB", name: "CDS certification lab", state: "NC", moduleEnabled: true, ageThreshold: 21 },
];

export function createContext(rules: RulesPack = getDefaultRules()): AppContext {
  return {
    rules,
    rulesError: null,
    stores: SEED_STORES.map((store) => ({ ...store })),
    audit: [],
    failures: new Map(),
    startedAt: Date.now(),
  };
}

export function readRulesDirectory(dir: string): { pack: RulesPack | null; errors: string[] } {
  try {
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as unknown;
    return assembleRulesPack({
      manifest: read("manifest.json"),
      jurisdictions: read("jurisdictions.json"),
      versionWindows: read("aamva-version-windows.json"),
      signatures: read("counterfeit-signatures.json"),
    });
  } catch (error) {
    return { pack: null, errors: [error instanceof Error ? error.message : "Could not read the rules directory"] };
  }
}

export function writeRulesDirectory(dir: string, pack: RulesPack): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(pack.manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "jurisdictions.json"), `${JSON.stringify(pack.jurisdictions, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "aamva-version-windows.json"), `${JSON.stringify(pack.versionWindows, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "counterfeit-signatures.json"), `${JSON.stringify(pack.signatures, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "pack.json"), `${JSON.stringify(pack, null, 2)}\n`);
}

export function watchRulesDirectory(dir: string, onChange: () => void): { close: () => void } {
  const watcher = fs.watch(dir, { persistent: false }, () => onChange());
  return { close: () => watcher.close() };
}

export function applyRules(ctx: AppContext, pack: RulesPack): void {
  ctx.rules = pack;
  ctx.rulesError = null;
}

export function safeStaticPath(root: string, urlPath: string): string | null {
  const clean = urlPath.split("?")[0] ?? "/";
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, `.${decoded.startsWith("/") ? decoded : `/${decoded}`}`);
  if (full !== base && !full.startsWith(`${base}${path.sep}`)) return null;
  return full;
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function error(status: number, code: string, errorMessage: string): ApiResponse {
  return { status, body: { error: errorMessage, code } };
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function trimmed(value: unknown, max: number): string {
  return text(value, max).trim();
}

function contextualEvent(event: EyeEvent, storeId: string, registerId: string, cashierId: string): EyeEvent {
  return { ...event, storeId, registerId, cashierId };
}

function rememberFailure(ctx: AppContext, storeId: string, registerId: string): number {
  const key = `${storeId}|${registerId}`;
  const now = Date.now();
  const recent = (ctx.failures.get(key) ?? []).filter((stamp) => now - stamp < 15 * 60 * 1000);
  recent.push(now);
  ctx.failures.set(key, recent);
  return recent.length;
}

function pushAudit(ctx: AppContext, record: AuditRecord): void {
  ctx.audit.unshift(record);
  if (ctx.audit.length > 2000) ctx.audit.length = 2000;
}

export async function dispatch(ctx: AppContext, request: ApiRequest): Promise<ApiResponse> {
  const method = request.method.toUpperCase();
  const url = new URL(request.url, "http://store.local");
  const pathname = url.pathname.replace(/\/+$/, "") || "/";

  if (method === "GET" && pathname === "/api/v1/health") {
    return {
      status: 200,
      body: {
        status: "ok",
        product: "vizion-id",
        offline: true,
        rulesVersion: ctx.rules.manifest.version,
        rulesPackId: ctx.rules.manifest.packId,
        jurisdictionCount: ctx.rules.jurisdictions.length,
        rulesError: ctx.rulesError,
        imageRetention: "none",
        uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000),
      },
    };
  }

  if (method === "GET" && pathname === "/api/v1/rules") {
    return { status: 200, body: ctx.rules };
  }

  if (method === "POST" && pathname === "/api/v1/rules/import") {
    const assembled = assembleRulesPack(asRecord(request.body) as unknown as Parameters<typeof assembleRulesPack>[0]);
    if (!assembled.pack) return { status: 400, body: { error: "Rules pack was rejected.", code: "RULES_INVALID", details: assembled.errors } };
    applyRules(ctx, assembled.pack);
    return { status: 200, body: { ok: true, rulesVersion: assembled.pack.manifest.version, jurisdictionCount: assembled.pack.jurisdictions.length } };
  }

  if (method === "GET" && pathname === "/api/v1/stores") {
    return { status: 200, body: { stores: ctx.stores } };
  }

  const storeToggle = pathname.match(/^\/api\/v1\/stores\/([A-Za-z0-9-]+)$/);
  if (method === "PUT" && storeToggle) {
    const store = ctx.stores.find((item) => item.id === storeToggle[1]);
    if (!store) return error(404, "UNKNOWN_STORE", "Unknown store.");
    const enabled = asRecord(request.body).moduleEnabled;
    if (typeof enabled !== "boolean") return error(400, "INVALID_BODY", "moduleEnabled must be true or false.");
    store.moduleEnabled = enabled;
    return { status: 200, body: { store } };
  }

  if (method === "GET" && pathname === "/api/v1/audit") {
    const storeId = url.searchParams.get("storeId");
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 100) || 100));
    const rows = ctx.audit.filter((row) => !storeId || row.storeId === storeId).slice(0, limit);
    return { status: 200, body: { audit: rows } };
  }

  if (method === "POST" && pathname === "/api/v1/verify/skip") {
    const body = asRecord(request.body);
    const store = ctx.stores.find((item) => item.id === trimmed(body.storeId, 80));
    if (!store) return error(404, "UNKNOWN_STORE", "Unknown store.");
    if (!store.moduleEnabled) return error(403, "MODULE_DISABLED", "VIZION ID is not enabled for this store.");
    const reason = trimmed(body.reason, 400);
    if (!reason) return error(400, "INVALID_BODY", "A reason is required when a check is skipped.");
    const cashierId = trimmed(body.cashierId, 80) || "unspecified";
    const registerId = trimmed(body.registerId, 80) || "unspecified";
    const eye: EyeEvent = {
      spec: "vizion-eye.v1",
      type: "id.scan.skipped",
      emittedAt: new Date().toISOString(),
      storeId: store.id,
      registerId,
      cashierId,
      data: { verdict: "SKIPPED", documentType: "none", issuer: "none", ageBracket: "unknown", confidence: 0, flagIds: ["scan-skipped"] },
    };
    const record: AuditRecord = {
      id: crypto.randomUUID(),
      at: eye.emittedAt,
      storeId: store.id,
      boardId: store.boardId,
      registerId,
      cashierId,
      verdict: "SKIPPED",
      confidence: 0,
      ageBracket: "unknown",
      meetsAgeRequirement: null,
      expiration: "unknown",
      documentType: "none",
      issuer: "none",
      rulesVersion: ctx.rules.manifest.version,
      flagIds: ["scan-skipped"],
      eyeEvents: [eye],
    };
    pushAudit(ctx, record);
    return { status: 200, body: { audit: record, eyeEvents: [eye], reason } };
  }

  if (method === "POST" && pathname === "/api/v1/verify/override") {
    const body = asRecord(request.body);
    const record = ctx.audit.find((item) => item.id === trimmed(body.auditId, 80));
    if (!record) return error(404, "UNKNOWN_AUDIT", "That verification was not found in this session.");
    const managerId = trimmed(body.managerId, 80);
    const reason = trimmed(body.reason, 400);
    if (!managerId || !reason) return error(400, "INVALID_BODY", "Manager name and reason are required.");
    const note = trimmed(body.note, 400);
    record.override = { at: new Date().toISOString(), managerId, reason, note };
    const eye: EyeEvent = {
      spec: "vizion-eye.v1",
      type: "id.override",
      emittedAt: record.override.at,
      storeId: record.storeId,
      registerId: record.registerId,
      cashierId: record.cashierId,
      data: {
        verdict: record.verdict,
        documentType: record.documentType,
        issuer: record.issuer,
        ageBracket: record.ageBracket,
        confidence: record.confidence,
        flagIds: ["manager-override"],
      },
    };
    record.eyeEvents.push(eye);
    return { status: 200, body: { audit: record, eyeEvents: [eye] } };
  }

  if (method === "POST" && pathname === "/api/v1/verify") {
    const body = asRecord(request.body);
    const imageSupplied = IMAGE_KEYS.some((key) => typeof body[key] === "string" && (body[key] as string).length > 0);
    for (const key of IMAGE_KEYS) delete body[key];
    const storeId = trimmed(body.storeId, 80);
    const store = ctx.stores.find((item) => item.id === storeId);
    if (!storeId) return error(400, "INVALID_BODY", "storeId is required.");
    if (!store) return error(404, "UNKNOWN_STORE", "Unknown store.");
    if (!store.moduleEnabled) return error(403, "MODULE_DISABLED", "VIZION ID is not enabled for this ABC board or store.");
    const payload = text(body.payload, 16000);
    if (!payload.trim()) return error(400, "INVALID_BODY", "A barcode or MRZ payload is required.");
    const hint = trimmed(body.documentHint, 20);
    const documentHint: DocumentHint = hint === "aamva" || hint === "mrz" || hint === "military" || hint === "mexico" ? hint : "auto";
    const backOnly = trimmed(body.scanScope, 8) === "back";
    const front = !backOnly && body.front && typeof body.front === "object" && !Array.isArray(body.front) ? (body.front as FrontFields) : undefined;
    const result = verifyDocument({
      payload,
      asOf: trimmed(body.asOf, 10) || undefined,
      ageThreshold: typeof body.ageThreshold === "number" ? body.ageThreshold : store.ageThreshold,
      front,
      frontText: backOnly ? undefined : text(body.frontText, 8000) || undefined,
      scanScope: backOnly ? "back" : "full",
      documentHint,
      rules: ctx.rules,
      frontImageSupplied: imageSupplied,
    });
    const cashierId = trimmed(body.cashierId, 80) || "unspecified";
    const registerId = trimmed(body.registerId, 80) || "unspecified";
    const eye = contextualEvent(result.eyeEvent, store.id, registerId, cashierId);
    const eyeEvents = [eye];
    if (result.verdict === "FAIL") {
      const count = rememberFailure(ctx, store.id, registerId);
      if (count >= 3) {
        eyeEvents.push({
          spec: "vizion-eye.v1",
          type: "id.scan.repeated_failure",
          emittedAt: eye.emittedAt,
          storeId: store.id,
          registerId,
          cashierId,
          data: {
            verdict: result.verdict,
            documentType: result.documentType,
            issuer: result.jurisdiction?.code ?? "unknown",
            ageBracket: result.ageBracket,
            confidence: result.confidence,
            flagIds: result.eyeEvent.data.flagIds,
            count,
          },
        });
      }
    }
    const record: AuditRecord = {
      id: crypto.randomUUID(),
      at: eye.emittedAt,
      storeId: store.id,
      boardId: store.boardId,
      registerId,
      cashierId,
      verdict: result.verdict,
      confidence: result.confidence,
      ageBracket: result.ageBracket,
      meetsAgeRequirement: result.meetsAgeRequirement,
      expiration: result.expiration,
      documentType: result.documentType,
      issuer: result.jurisdiction?.code ?? "unknown",
      rulesVersion: result.rulesVersion,
      flagIds: eye.data.flagIds,
      eyeEvents,
    };
    pushAudit(ctx, record);
    return { status: 200, body: { ...result, eyeEvent: eye, eyeEvents, auditId: record.id, storeId: store.id } };
  }

  return error(404, "NOT_FOUND", "Unknown API route.");
}
