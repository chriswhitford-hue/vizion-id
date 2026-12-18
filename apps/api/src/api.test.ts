import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStandardLicense, buildTd3, getDefaultRules, withImpossibleSubfileOffset, type StandardLicenseInput } from "@cds/id-verify-core";
import { afterEach, describe, expect, it } from "vitest";
import { credentialsMatch, readAuthConfig, readSession, signSession } from "./auth.js";
import { applyRules, createContext, dispatch, isPrivateHost, readRulesDirectory, safeStaticPath, watchRulesDirectory, writeRulesDirectory, type AppContext } from "./app.js";
import { startServer } from "./server.js";

const TEST_USER = "vizion-test-user";
const TEST_PASSWORD = "vizion-test-password";
const TEST_SECRET = "vizion-test-session-secret";

const AS_OF = "2026-12-17";

function ncLicense(overrides: Partial<StandardLicenseInput> = {}) {
  return buildStandardLicense({
    iin: "636004",
    jurisdiction: "NC",
    documentNumber: "506918473",
    firstName: "JORDAN",
    middleName: "QUINN",
    lastName: "FELLWORTH",
    dateOfBirth: "1990-04-02",
    issueDate: "2022-04-02",
    expirationDate: "2028-04-02",
    ...overrides,
  });
}

async function post(ctx: AppContext, url: string, body: unknown) {
  return dispatch(ctx, { method: "POST", url, body });
}

describe("local API", () => {
  it("reports an offline health check", async () => {
    const result = await dispatch(createContext(), { method: "GET", url: "/api/v1/health" });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ status: "ok", product: "vizion-id", offline: true, imageRetention: "none" });
  });

  it("lists seeded stores and toggles a board module", async () => {
    const ctx = createContext();
    const listed = await dispatch(ctx, { method: "GET", url: "/api/v1/stores" });
    expect(listed.status).toBe(200);
    const stores = (listed.body as { stores: { id: string; moduleEnabled: boolean }[] }).stores;
    expect(stores.find((store) => store.id === "cds-nc-charlotte")?.moduleEnabled).toBe(true);
    expect(stores.find((store) => store.id === "cds-va-richmond")?.moduleEnabled).toBe(false);
    const toggled = await dispatch(ctx, { method: "PUT", url: "/api/v1/stores/cds-va-richmond", body: { moduleEnabled: true } });
    expect(toggled.status).toBe(200);
    expect(ctx.stores.find((store) => store.id === "cds-va-richmond")?.moduleEnabled).toBe(true);
  });

  it("verifies a valid license and keeps PII out of the audit log", async () => {
    const ctx = createContext();
    const result = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      cashierId: "cashier-1",
      registerId: "reg-1",
      asOf: AS_OF,
      payload: ncLicense(),
      frontText: "LAST: Fellworth\nFIRST: Jordan\nDL: 506918473\nDOB: 04/02/1990\n",
    });
    expect(result.status).toBe(200);
    const body = result.body as { verdict: string; auditId: string; meetsAgeRequirement: boolean; summary: { lastName: string } };
    expect(body.verdict).toBe("PASS");
    expect(body.meetsAgeRequirement).toBe(true);
    expect(body.summary.lastName).toBe("FELLWORTH");
    const backOnly = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      cashierId: "cashier-1",
      registerId: "reg-1",
      asOf: AS_OF,
      payload: ncLicense(),
      scanScope: "back",
      frontText: "LAST: SOMEONEELSE\nDOB: 01/01/2000\n",
    });
    const backBody = backOnly.body as { verdict: string; cashierMessage: string; checks: { id: string; status: string }[] };
    expect(backBody.verdict).toBe("PASS");
    expect(backBody.checks.find((item) => item.id === "back-only")?.status).toBe("pass");
    expect(backBody.checks.some((item) => item.id.startsWith("front-"))).toBe(false);
    expect(backBody.cashierMessage).toMatch(/Back of the ID only/);
    const audit = await dispatch(ctx, { method: "GET", url: "/api/v1/audit?storeId=cds-nc-charlotte" });
    const serialized = JSON.stringify(audit.body);
    expect(serialized).not.toContain("FELLWORTH");
    expect(serialized).not.toContain("506918473");
    expect(serialized).not.toContain("1990");
    expect(serialized).toContain(body.auditId);
    expect(serialized).toContain("21-plus");
  });

  it("fails an underage scan and records a repeated-failure eye event", async () => {
    const ctx = createContext();
    const payload = ncLicense({ dateOfBirth: "2008-06-01" });
    let last: { eyeEvents?: { type: string }[]; verdict?: string } = {};
    for (let index = 0; index < 3; index += 1) {
      const result = await post(ctx, "/api/v1/verify", { storeId: "cds-nc-charlotte", registerId: "reg-9", asOf: AS_OF, payload });
      last = result.body as typeof last;
      expect(last.verdict).toBe("FAIL");
    }
    expect(last.eyeEvents?.map((event) => event.type)).toContain("id.scan.repeated_failure");
  });

  it("blocks a disabled store and an unknown store", async () => {
    const ctx = createContext();
    const disabled = await post(ctx, "/api/v1/verify", { storeId: "cds-va-richmond", asOf: AS_OF, payload: ncLicense() });
    expect(disabled.status).toBe(403);
    expect(disabled.body).toMatchObject({ code: "MODULE_DISABLED" });
    const missing = await post(ctx, "/api/v1/verify", { storeId: "no-such-store", payload: ncLicense() });
    expect(missing.status).toBe(404);
    const blank = await post(ctx, "/api/v1/verify", { payload: ncLicense() });
    expect(blank.status).toBe(400);
  });

  it("discards image fields and blocks a military front photo", async () => {
    const ctx = createContext();
    const image = "data:image/png;base64,IMGTOKEN9f3c";
    const verified = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      asOf: AS_OF,
      payload: ncLicense(),
      frontImage: image,
      imageBase64: image,
      photo: image,
    });
    const body = verified.body as { imageDiscarded: boolean; imageRetention: string };
    expect(body.imageDiscarded).toBe(true);
    expect(body.imageRetention).toBe("none");
    expect(JSON.stringify(verified.body)).not.toContain("IMGTOKEN9f3c");
    expect(JSON.stringify(ctx.audit)).not.toContain("IMGTOKEN9f3c");

    const military = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      asOf: AS_OF,
      documentHint: "military",
      payload: "USMIL\nEDIPI: 8472910355\nLAST: FELLWORTH\nFIRST: JORDAN\nDOB: 19900402\nEXP: 20280402\n",
      front: { dateOfBirth: "1990-04-02", lastName: "FELLWORTH" },
      frontImage: image,
    });
    const militaryBody = military.body as { frontCaptureBlocked: boolean; checks: { id: string }[] };
    expect(militaryBody.frontCaptureBlocked).toBe(true);
    expect(militaryBody.checks.some((check) => check.id === "front-dob")).toBe(false);
    expect(JSON.stringify(military.body)).not.toContain("IMGTOKEN9f3c");
    expect(JSON.stringify(ctx.audit)).not.toContain("FELLWORTH");
  });

  it("accepts front text and fails a critical front mismatch", async () => {
    const ctx = createContext();
    const result = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      asOf: AS_OF,
      payload: ncLicense({ dateOfBirth: "2008-06-01" }),
      front: { lastName: "OTHER", dateOfBirth: "1990-04-02", documentNumber: "111111111" },
    });
    const body = result.body as { verdict: string; checks: { id: string; status: string }[] };
    expect(body.verdict).toBe("FAIL");
    expect(body.checks.find((check) => check.id === "front-dob")?.status).toBe("fail");
    expect(body.checks.find((check) => check.id === "front-document-number")?.status).toBe("fail");
  });

  it("logs a manager override without changing the original verdict", async () => {
    const ctx = createContext();
    const verified = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      asOf: AS_OF,
      payload: ncLicense({ dateOfBirth: "2008-06-01" }),
    });
    const auditId = (verified.body as { auditId: string }).auditId;
    const override = await post(ctx, "/api/v1/verify/override", { auditId, managerId: "Morgan Hale", reason: "Physical ID matches the customer" });
    expect(override.status).toBe(200);
    const record = ctx.audit.find((item) => item.id === auditId);
    expect(record?.verdict).toBe("FAIL");
    expect(record?.override?.managerId).toBe("Morgan Hale");
    expect(record?.eyeEvents.some((event) => event.type === "id.override")).toBe(true);
    const missing = await post(ctx, "/api/v1/verify/override", { auditId: "missing", managerId: "A", reason: "B" });
    expect(missing.status).toBe(404);
  });

  it("records a skipped check", async () => {
    const ctx = createContext();
    const skipped = await post(ctx, "/api/v1/verify/skip", { storeId: "cds-nc-charlotte", cashierId: "cashier-1", reason: "Scanner offline" });
    expect(skipped.status).toBe(200);
    expect(ctx.audit[0]?.verdict).toBe("SKIPPED");
    expect(ctx.audit[0]?.eyeEvents[0]?.type).toBe("id.scan.skipped");
  });

  it("rejects an invalid rules import and applies a valid one", async () => {
    const ctx = createContext();
    const before = ctx.rules.manifest.version;
    const rejected = await post(ctx, "/api/v1/rules/import", { manifest: { packId: "x", version: "0" }, jurisdictions: [] });
    expect(rejected.status).toBe(400);
    expect(ctx.rules.manifest.version).toBe(before);
    const pack = structuredClone(getDefaultRules());
    const northCarolina = pack.jurisdictions.find((row) => row.code === "NC");
    if (!northCarolina) throw new Error("NC missing");
    northCarolina.documentNumber.patterns = ["^Z{5}$"];
    northCarolina.documentNumber.examples.valid = ["ZZZZZ"];
    northCarolina.documentNumber.examples.invalid = ["506918473"];
    const imported = await post(ctx, "/api/v1/rules/import", pack);
    expect(imported.status).toBe(200);
    const verified = await post(ctx, "/api/v1/verify", { storeId: "cds-nc-charlotte", asOf: AS_OF, payload: ncLicense() });
    const checks = (verified.body as { checks: { id: string; status: string }[] }).checks;
    expect(checks.find((check) => check.id === "document-number-format")?.status).toBe("fail");
  });

  it("reloads a rules directory and ignores a broken file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vizion-rules-"));
    writeRulesDirectory(dir, getDefaultRules());
    const loaded = readRulesDirectory(dir);
    expect(loaded.pack?.jurisdictions.filter((row) => row.kind === "us-state")).toHaveLength(50);
    const ctx = createContext();
    if (loaded.pack) applyRules(ctx, loaded.pack);
    fs.writeFileSync(path.join(dir, "jurisdictions.json"), "[]");
    const broken = readRulesDirectory(dir);
    expect(broken.pack).toBeNull();
    expect(ctx.rules.jurisdictions.length).toBeGreaterThan(50);
  });

  it("notices a rules-file change", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vizion-watch-"));
    writeRulesDirectory(dir, getDefaultRules());
    let hits = 0;
    const watcher = watchRulesDirectory(dir, () => {
      hits += 1;
    });
    fs.writeFileSync(path.join(dir, "manifest.json"), fs.readFileSync(path.join(dir, "manifest.json")));
    await new Promise((resolve) => setTimeout(resolve, 300));
    watcher.close();
    expect(hits).toBeGreaterThan(0);
  });

  it("keeps static paths inside the web root", () => {
    const root = path.join(os.tmpdir(), "vizion-static");
    expect(safeStaticPath(root, "/index.html")).toBe(path.resolve(root, "index.html"));
    expect(safeStaticPath(root, "/../secrets.txt")).toBeNull();
    expect(safeStaticPath(root, "/%2e%2e/secrets.txt")).toBeNull();
    expect(safeStaticPath(root, "/assets/app.js")).toBe(path.resolve(root, "assets/app.js"));
  });

  it("allows only local browser origins", () => {
    expect(isPrivateHost("localhost")).toBe(true);
    expect(isPrivateHost("127.0.0.1")).toBe(true);
    expect(isPrivateHost("10.0.0.8")).toBe(true);
    expect(isPrivateHost("192.168.4.12")).toBe(true);
    expect(isPrivateHost("172.16.0.2")).toBe(true);
    expect(isPrivateHost("8.8.8.8")).toBe(false);
    expect(isPrivateHost("evil.example")).toBe(false);
  });

  it("parses a passport through the API", async () => {
    const ctx = createContext();
    const passport = buildTd3({
      issuingState: "USA",
      lastName: "FELLWORTH",
      givenNames: "JORDAN",
      documentNumber: "847291035",
      nationality: "USA",
      dateOfBirth: "1990-04-02",
      sex: "M",
      expirationDate: "2028-04-02",
    });
    const result = await post(ctx, "/api/v1/verify", { storeId: "cds-demo-lab", asOf: AS_OF, payload: passport });
    expect((result.body as { verdict: string; documentType: string }).verdict).toBe("PASS");
    expect((result.body as { documentType: string }).documentType).toContain("PASSPORT");
  });

  it("flags an impossible subfile offset as a failure", async () => {
    const ctx = createContext();
    const result = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      asOf: AS_OF,
      payload: withImpossibleSubfileOffset(ncLicense()),
    });
    const body = result.body as { verdict: string; checks: { id: string; status: string }[] };
    expect(body.verdict).toBe("FAIL");
    expect(body.checks.find((check) => check.id === "subfile-integrity")?.status).toBe("fail");
  });
});

describe("HTTP server", () => {
  const servers: { close: (callback: () => void) => void }[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  });

  it("reflects private origins and rejects a public origin", async () => {
    const server = startServer(createContext());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const local = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { headers: { origin: "http://192.168.1.20:5173" } });
    expect(local.headers.get("access-control-allow-origin")).toBe("http://192.168.1.20:5173");
    const remote = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { headers: { origin: "https://evil.example" } });
    expect(remote.headers.get("access-control-allow-origin")).toBeNull();
    const oversized = await fetch(`http://127.0.0.1:${port}/api/v1/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload: "x".repeat(50_000) }),
    });
    expect(oversized.status).toBe(413);
  });

  it("serves GET /health and the built UI from the same process", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vizion-static-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>VIZION ID</title>");
    fs.mkdirSync(path.join(dir, "vision"));
    fs.writeFileSync(path.join(dir, "vision", "zxing_reader.wasm"), "wasm-bytes");
    const previous = process.env.STATIC_DIR;
    process.env.STATIC_DIR = dir;
    const server = startServer(createContext());
    servers.push(server);
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: true, status: "ok", product: "vizion-id" });
      const embed = await fetch(`http://127.0.0.1:${port}/embed`);
      expect(embed.status).toBe(200);
      expect(embed.headers.get("content-type")).toContain("text/html");
      expect(await embed.text()).toContain("VIZION ID");
      const wasm = await fetch(`http://127.0.0.1:${port}/vision/zxing_reader.wasm`);
      expect(wasm.status).toBe(200);
      expect(wasm.headers.get("content-type")).toContain("application/wasm");
      const missing = await fetch(`http://127.0.0.1:${port}/vision/missing.wasm`);
      expect(missing.status).toBe(404);
      const api = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      expect(api.status).toBe(200);
      expect(await api.json()).toMatchObject({ product: "vizion-id" });
    } finally {
      if (previous === undefined) delete process.env.STATIC_DIR;
      else process.env.STATIC_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sign-in", () => {
  const keys = ["VIZION_ID_AUTH_ENABLED", "VIZION_ID_ADMIN_USER", "VIZION_ID_ADMIN_PASSWORD", "VIZION_ID_SESSION_SECRET"] as const;
  const previous = new Map<string, string | undefined>();
  const servers: { close: (callback: () => void) => void }[] = [];

  function useEnv(values: Partial<Record<(typeof keys)[number], string>>): void {
    for (const key of keys) {
      if (!previous.has(key)) previous.set(key, process.env[key]);
      const next = values[key];
      if (next === undefined) delete process.env[key];
      else process.env[key] = next;
    }
  }

  async function listen(): Promise<number> {
    const server = startServer(createContext());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  }

  function originHeaders(port: number, extra?: Record<string, string>): Record<string, string> {
    return { origin: `http://127.0.0.1:${port}`, "content-type": "application/json", ...extra };
  }

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previous.clear();
  });

  it("stays open when sign-in is unset", () => {
    useEnv({});
    expect(readAuthConfig(process.env).mode).toBe("off");
  });

  it("fails closed when sign-in is on without settings", async () => {
    useEnv({ VIZION_ID_AUTH_ENABLED: "1" });
    expect(readAuthConfig(process.env).mode).toBe("invalid");
    const port = await listen();
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    const api = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    expect(api.status).toBe(503);
    const body = await api.json() as { code: string; error: string };
    expect(body.code).toBe("AUTH_NOT_CONFIGURED");
    expect(JSON.stringify(body)).not.toMatch(/PASSWORD|SECRET|vizion-test/);
    const weird = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, { method: "POST", headers: originHeaders(port), body: "{}" });
    expect(weird.status).toBe(503);
  });

  it("rejects a non-binary enable flag", () => {
    useEnv({ VIZION_ID_AUTH_ENABLED: "yes", VIZION_ID_ADMIN_USER: TEST_USER, VIZION_ID_ADMIN_PASSWORD: TEST_PASSWORD, VIZION_ID_SESSION_SECRET: TEST_SECRET });
    expect(readAuthConfig(process.env).mode).toBe("invalid");
  });

  it("issues an HttpOnly session and keeps /health public", async () => {
    useEnv({ VIZION_ID_AUTH_ENABLED: "1", VIZION_ID_ADMIN_USER: TEST_USER, VIZION_ID_ADMIN_PASSWORD: TEST_PASSWORD, VIZION_ID_SESSION_SECRET: TEST_SECRET });
    expect(credentialsMatch("nope", TEST_PASSWORD, TEST_USER, TEST_PASSWORD)).toBe(false);
    expect(credentialsMatch(TEST_USER, "nope", TEST_USER, TEST_PASSWORD)).toBe(false);
    expect(credentialsMatch(TEST_USER, TEST_PASSWORD, TEST_USER, TEST_PASSWORD)).toBe(true);
    const port = await listen();
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/health`)).status).toBe(200);
    const locked = await fetch(`${base}/api/v1/stores`);
    expect(locked.status).toBe(401);
    const wrongUser = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: originHeaders(port),
      body: JSON.stringify({ username: "other-person", password: TEST_PASSWORD }),
    });
    const wrongPassword = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: originHeaders(port),
      body: JSON.stringify({ username: TEST_USER, password: "not-the-password" }),
    });
    expect(wrongUser.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(await wrongUser.json()).toEqual(await wrongPassword.json());
    const cross = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { ...originHeaders(port), origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      body: JSON.stringify({ username: TEST_USER, password: TEST_PASSWORD }),
    });
    expect(cross.status).toBe(403);
    expect(cross.headers.get("set-cookie")).toBeNull();
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { ...originHeaders(port), "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ username: TEST_USER, password: TEST_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const payload = await login.json() as Record<string, unknown>;
    expect(payload).toEqual({ ok: true });
    expect(JSON.stringify(payload)).not.toContain(TEST_PASSWORD);
    const setCookie = login.headers.getSetCookie().find((line) => line.startsWith("vizion_id_session=")) ?? "";
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).not.toMatch(/Secure/i);
    const secureLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { ...originHeaders(port), "x-forwarded-proto": "https" },
      body: JSON.stringify({ username: TEST_USER, password: TEST_PASSWORD }),
    });
    expect(secureLogin.headers.getSetCookie().join(" ")).toMatch(/Secure/i);
    const cookie = setCookie.split(";")[0] ?? "";
    const opened = await fetch(`${base}/api/v1/stores`, { headers: { cookie } });
    expect(opened.status).toBe(200);
    const me = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie } });
    expect(await me.json()).toMatchObject({ authenticated: true, required: true, user: TEST_USER });
    const expired = signSession(TEST_USER, TEST_SECRET, Date.now() - 13 * 60 * 60 * 1000);
    expect(readSession(expired, TEST_SECRET)).toBeNull();
    const stale = await fetch(`${base}/api/v1/stores`, { headers: { cookie: `vizion_id_session=${encodeURIComponent(expired)}` } });
    expect(stale.status).toBe(401);
    const logout = await fetch(`${base}/api/v1/auth/logout`, { method: "POST", headers: { ...originHeaders(port), cookie } });
    expect(logout.status).toBe(200);
    expect(logout.headers.getSetCookie().join(" ")).toMatch(/Max-Age=0/i);
    const after = await fetch(`${base}/api/v1/stores`, { headers: { cookie } });
    expect(after.status).toBe(401);
  });
});
