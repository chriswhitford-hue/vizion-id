import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStandardLicense, buildTd3, getDefaultRules, withBrokenSubfileLength, type StandardLicenseInput } from "@cds/id-verify-core";
import { afterEach, describe, expect, it } from "vitest";
import { applyRules, createContext, dispatch, isPrivateHost, readRulesDirectory, safeStaticPath, watchRulesDirectory, writeRulesDirectory, type AppContext } from "./app.js";
import { startServer } from "./server.js";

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

  it("flags a broken subfile as a failure", async () => {
    const ctx = createContext();
    const result = await post(ctx, "/api/v1/verify", {
      storeId: "cds-nc-charlotte",
      asOf: AS_OF,
      payload: withBrokenSubfileLength(ncLicense()),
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
});
