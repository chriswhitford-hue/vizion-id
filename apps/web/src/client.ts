import { assembleRulesPack, getDefaultRules, verifyDocument, type DocumentHint, type EyeEvent, type FrontFields, type RulesPack, type VerifyResult } from "@cds/id-verify-core";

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

export interface SessionState {
  mode: "checking" | "server" | "device";
  auth: "checking" | "open" | "required" | "signed-in" | "misconfigured";
  user: string | null;
  rules: RulesPack;
  stores: StoreRecord[];
  audit: AuditRecord[];
  rulesError: string | null;
}

export interface VerifyRequest {
  storeId: string;
  cashierId: string;
  registerId: string;
  asOf: string;
  payload: string;
  front?: FrontFields;
  frontText?: string;
  documentHint?: string;
  scanScope?: "full" | "back";
}

export interface VerifyOutcome {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  result?: VerifyResult & { auditId?: string; eyeEvents?: EyeEvent[]; storeId?: string };
}

const SEED: StoreRecord[] = [
  { id: "cds-nc-charlotte", boardId: "NC-ABC", name: "Charlotte — NC ABC", state: "NC", moduleEnabled: true, ageThreshold: 21 },
  { id: "cds-sc-charleston", boardId: "SC-ABC", name: "Charleston — SC ABC", state: "SC", moduleEnabled: true, ageThreshold: 21 },
  { id: "cds-va-richmond", boardId: "VA-ABC", name: "Richmond — VA ABC", state: "VA", moduleEnabled: false, ageThreshold: 21 },
  { id: "cds-demo-lab", boardId: "CDS-LAB", name: "CDS certification lab", state: "NC", moduleEnabled: true, ageThreshold: 21 },
];

const SESSION_KEY = "vizion-id-device-session";

let state: SessionState = {
  mode: "checking",
  auth: "checking",
  user: null,
  rules: getDefaultRules(),
  stores: SEED.map((store) => ({ ...store })),
  audit: [],
  rulesError: null,
};
const failures = new Map<string, number[]>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getState(): SessionState {
  return state;
}

function rememberDevice(): void {
  if (state.mode !== "device") return;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ rules: state.rules, stores: state.stores, audit: state.audit }));
  } catch {
    // The register can keep working in memory when storage is full.
  }
}

function restoreDevice(): void {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { rules?: RulesPack; stores?: StoreRecord[]; audit?: AuditRecord[] };
    if (saved.rules?.manifest?.version) state = { ...state, rules: saved.rules };
    if (Array.isArray(saved.stores) && saved.stores.length) state = { ...state, stores: saved.stores };
    if (Array.isArray(saved.audit)) state = { ...state, audit: saved.audit };
  } catch {
    sessionStorage.removeItem(SESSION_KEY);
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  return JSON.parse(text) as unknown;
}

async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, { credentials: "same-origin", cache: "no-store", ...init });
  if (response.status === 401 || response.status === 503) {
    try {
      const body = (await response.clone().json()) as { code?: string };
      if (body.code === "AUTH_REQUIRED") state = { ...state, auth: "required", user: null, mode: "server" };
      if (body.code === "AUTH_NOT_CONFIGURED") state = { ...state, auth: "misconfigured", user: null, mode: "server" };
      if (body.code === "AUTH_REQUIRED" || body.code === "AUTH_NOT_CONFIGURED") emit();
    } catch {
      // A non-JSON denial still leaves the caller to handle the status.
    }
  }
  return response;
}

export async function login(username: string, password: string): Promise<{ ok: boolean; error?: string }> {
  const response = await apiFetch("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = (await readJson(response)) as { error?: string; code?: string };
  if (!response.ok) return { ok: false, error: body.error ?? "Those credentials were not accepted." };
  await boot();
  return { ok: true };
}

export async function logout(): Promise<void> {
  await apiFetch("/api/v1/auth/logout", { method: "POST" });
  state = {
    ...state,
    mode: "server",
    auth: "required",
    user: null,
    audit: [],
    rulesError: null,
  };
  emit();
}

export async function boot(): Promise<void> {
  try {
    const meResponse = await apiFetch("/api/v1/auth/me");
    if (meResponse.status === 503) {
      state = { ...state, mode: "server", auth: "misconfigured", user: null };
      emit();
      return;
    }
    const me = (await readJson(meResponse)) as { required?: boolean; authenticated?: boolean; user?: string };
    if (me.required && !me.authenticated) {
      state = { ...state, mode: "server", auth: "required", user: null, audit: [] };
      emit();
      return;
    }
    state = { ...state, auth: me.required ? "signed-in" : "open", user: me.required && typeof me.user === "string" ? me.user : null };
  } catch {
    state = { ...state, mode: "device", auth: "open", user: null };
    restoreDevice();
    emit();
    return;
  }
  try {
    const healthResponse = await apiFetch("/api/v1/health");
    const health = (await readJson(healthResponse)) as { product?: string };
    if (!healthResponse.ok || health.product !== "vizion-id") {
      if (state.auth === "signed-in") {
        state = { ...state, mode: "server", rulesError: "The register could not load after sign-in." };
        emit();
        return;
      }
      throw new Error("local api unavailable");
    }
    const [rulesResponse, storesResponse, auditResponse] = await Promise.all([
      apiFetch("/api/v1/rules"),
      apiFetch("/api/v1/stores"),
      apiFetch("/api/v1/audit"),
    ]);
    const rules = (await readJson(rulesResponse)) as RulesPack;
    const storesBody = (await readJson(storesResponse)) as { stores: StoreRecord[] };
    const auditBody = (await readJson(auditResponse)) as { audit: AuditRecord[] };
    state = {
      ...state,
      mode: "server",
      rules,
      stores: storesBody.stores,
      audit: auditBody.audit,
      rulesError: null,
    };
  } catch {
    state = { ...state, mode: "device" };
    restoreDevice();
  }
  emit();
}

function project(result: VerifyResult, request: VerifyRequest, store: StoreRecord, eyeEvents: EyeEvent[]): AuditRecord {
  return {
    id: crypto.randomUUID(),
    at: eyeEvents[0]?.emittedAt ?? new Date().toISOString(),
    storeId: store.id,
    boardId: store.boardId,
    registerId: request.registerId || "unspecified",
    cashierId: request.cashierId || "unspecified",
    verdict: result.verdict,
    confidence: result.confidence,
    ageBracket: result.ageBracket,
    meetsAgeRequirement: result.meetsAgeRequirement,
    expiration: result.expiration,
    documentType: result.documentType,
    issuer: result.jurisdiction?.code ?? "unknown",
    rulesVersion: result.rulesVersion,
    flagIds: eyeEvents[0]?.data.flagIds ?? [],
    eyeEvents,
  };
}

function rememberFailure(storeId: string, registerId: string): number {
  const key = `${storeId}|${registerId}`;
  const now = Date.now();
  const recent = (failures.get(key) ?? []).filter((stamp) => now - stamp < 15 * 60 * 1000);
  recent.push(now);
  failures.set(key, recent);
  return recent.length;
}

export async function verifyScan(request: VerifyRequest): Promise<VerifyOutcome> {
  const store = state.stores.find((item) => item.id === request.storeId);
  if (!store) return { ok: false, status: 404, code: "UNKNOWN_STORE", error: "Unknown store." };
  if (state.mode === "server") {
    const response = await apiFetch("/api/v1/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        storeId: request.storeId,
        cashierId: request.cashierId,
        registerId: request.registerId,
        asOf: request.asOf,
        payload: request.payload,
        front: request.scanScope === "back" ? undefined : request.front,
        frontText: request.scanScope === "back" ? undefined : request.frontText,
        documentHint: request.documentHint,
        scanScope: request.scanScope,
        ageThreshold: store.ageThreshold,
      }),
    });
    const body = (await readJson(response)) as VerifyOutcome["result"] & { error?: string; code?: string };
    if (!response.ok) return { ok: false, status: response.status, code: body.code, error: body.error };
    const auditResponse = await apiFetch(`/api/v1/audit?storeId=${encodeURIComponent(store.id)}`);
    const auditBody = (await readJson(auditResponse)) as { audit: AuditRecord[] };
    state = { ...state, audit: auditBody.audit };
    emit();
    return { ok: true, status: 200, result: body };
  }
  if (!store.moduleEnabled) return { ok: false, status: 403, code: "MODULE_DISABLED", error: "VIZION ID is not enabled for this ABC board or store." };
  const result = verifyDocument({
    payload: request.payload,
    asOf: request.asOf,
    ageThreshold: store.ageThreshold,
    front: request.scanScope === "back" ? undefined : request.front,
    frontText: request.scanScope === "back" ? undefined : request.frontText,
    scanScope: request.scanScope,
    documentHint: hintOf(request.documentHint),
    rules: state.rules,
  });
  const eye = { ...result.eyeEvent, storeId: store.id, registerId: request.registerId, cashierId: request.cashierId };
  const eyeEvents = [eye];
  if (result.verdict === "FAIL") {
    const count = rememberFailure(store.id, request.registerId || "unspecified");
    if (count >= 3) {
      eyeEvents.push({
        ...eye,
        type: "id.scan.repeated_failure",
        data: { ...eye.data, count },
      });
    }
  }
  const record = project(result, request, store, eyeEvents);
  state = { ...state, audit: [record, ...state.audit].slice(0, 2000) };
  rememberDevice();
  emit();
  return { ok: true, status: 200, result: { ...result, eyeEvent: eye, eyeEvents, auditId: record.id, storeId: store.id } };
}

function hintOf(value: string | undefined): DocumentHint {
  return value === "aamva" || value === "mrz" || value === "military" || value === "mexico" ? value : "auto";
}

export async function skipScan(storeId: string, cashierId: string, registerId: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  if (state.mode === "server") {
    const response = await apiFetch("/api/v1/verify/skip", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId, cashierId, registerId, reason }),
    });
    const body = (await readJson(response)) as { error?: string };
    if (!response.ok) return { ok: false, error: body.error ?? "The skip was not recorded." };
    const auditResponse = await apiFetch("/api/v1/audit");
    const auditBody = (await readJson(auditResponse)) as { audit: AuditRecord[] };
    state = { ...state, audit: auditBody.audit };
    emit();
    return { ok: true };
  }
  const store = state.stores.find((item) => item.id === storeId);
  if (!store) return { ok: false, error: "Unknown store." };
  if (!store.moduleEnabled) return { ok: false, error: "VIZION ID is not enabled for this ABC board or store." };
  const at = new Date().toISOString();
  const eye: EyeEvent = {
    spec: "vizion-eye.v1",
    type: "id.scan.skipped",
    emittedAt: at,
    storeId,
    registerId,
    cashierId,
    data: { verdict: "SKIPPED", documentType: "none", issuer: "none", ageBracket: "unknown", confidence: 0, flagIds: ["scan-skipped"] },
  };
  const record: AuditRecord = {
    id: crypto.randomUUID(),
    at,
    storeId,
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
    rulesVersion: state.rules.manifest.version,
    flagIds: ["scan-skipped"],
    eyeEvents: [eye],
  };
  state = { ...state, audit: [record, ...state.audit] };
  rememberDevice();
  emit();
  return { ok: true };
}

export async function overrideScan(auditId: string, managerId: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  if (state.mode === "server") {
    const response = await apiFetch("/api/v1/verify/override", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ auditId, managerId, reason }),
    });
    const body = (await readJson(response)) as { error?: string; audit?: AuditRecord };
    if (!response.ok) return { ok: false, error: body.error ?? "Override was not recorded." };
    state = { ...state, audit: state.audit.map((row) => (row.id === auditId && body.audit ? body.audit : row)) };
    emit();
    return { ok: true };
  }
  const record = state.audit.find((row) => row.id === auditId);
  if (!record) return { ok: false, error: "That verification was not found in this session." };
  const at = new Date().toISOString();
  const eye: EyeEvent = {
    spec: "vizion-eye.v1",
    type: "id.override",
    emittedAt: at,
    storeId: record.storeId,
    registerId: record.registerId,
    cashierId: record.cashierId,
    data: { verdict: record.verdict, documentType: record.documentType, issuer: record.issuer, ageBracket: record.ageBracket, confidence: record.confidence, flagIds: ["manager-override"] },
  };
  const next = { ...record, override: { at, managerId, reason, note: "" }, eyeEvents: [...record.eyeEvents, eye] };
  state = { ...state, audit: state.audit.map((row) => (row.id === auditId ? next : row)) };
  rememberDevice();
  emit();
  return { ok: true };
}

export async function toggleStore(storeId: string, moduleEnabled: boolean): Promise<void> {
  if (state.mode === "server") {
    const response = await apiFetch(`/api/v1/stores/${storeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ moduleEnabled }),
    });
    if (!response.ok) return;
    const body = (await readJson(response)) as { store: StoreRecord };
    state = { ...state, stores: state.stores.map((store) => (store.id === storeId ? body.store : store)) };
    emit();
    return;
  }
  state = { ...state, stores: state.stores.map((store) => (store.id === storeId ? { ...store, moduleEnabled } : store)) };
  rememberDevice();
  emit();
}

export async function importRules(pack: unknown): Promise<{ ok: boolean; error?: string }> {
  const assembled = assembleRulesPack(pack as Parameters<typeof assembleRulesPack>[0]);
  if (!assembled.pack) return { ok: false, error: assembled.errors[0] ?? "Rules pack was rejected." };
  if (state.mode === "server") {
    const response = await apiFetch("/api/v1/rules/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(pack),
    });
    const body = (await readJson(response)) as { error?: string; details?: string[] };
    if (!response.ok) return { ok: false, error: body.details?.[0] ?? body.error ?? "Rules pack was rejected." };
    const rules = (await readJson(await apiFetch("/api/v1/rules"))) as RulesPack;
    state = { ...state, rules };
    emit();
    return { ok: true };
  }
  state = { ...state, rules: assembled.pack, rulesError: null };
  rememberDevice();
  emit();
  return { ok: true };
}

export function transportLabel(mode: SessionState["mode"]): string {
  if (mode === "server") return "Store server";
  if (mode === "device") return "On-device engine";
  return "Connecting";
}
