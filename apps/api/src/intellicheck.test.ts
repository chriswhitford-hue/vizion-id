import http from "node:http";
import {
  ageOn,
  buildAamvaBarcode,
  buildMilitaryBarcode,
  buildStandardLicense,
  buildTd3,
  getDefaultRules,
  parseAamva,
  verifyDocument,
  todayIso,
  type StandardLicenseInput,
} from "@cds/id-verify-core";
import { afterEach, describe, expect, it } from "vitest";
import { createContext } from "./app.js";
import { decodeBase64Utf8, handleIntellicheck, INTELLICHECK_KEY_ENV, SOAP_ACTION } from "./intellicheck.js";
import { startServer } from "./server.js";

const AS_OF = "2026-12-17";
const API_KEY = "vizion-test-intellicheck-key";
const OTHER_KEY = "vizion-test-intellicheck-other";
const MATT_B64 = "QAoeDUFOU0kgNjM2MDA0MTAwMTAyREwwMDQxMDI0NFpOMDI4NTAwNDRETERDQUMKRENCTk9ORQpEQ0ROT05FCkRCQTA4MTUyMDI5CkRDU1NBTVBMRQpEQUNKQU5FCkRBRFEKREJEMDgxNTIwMjEKREJCMDgxNTE5OTAKREJDMgpEQVlCUk8KREFVMDY1IElOCkRBRzEyMyBURVNUIFNUCkRBSVJBTEVJR0gKREFKTkMKREFLMjc2MDEwMDAwICAKREFRMDAwMDEyMzQ1Njc4CkRDRjAwMDAwMDAwMDAwMDAwMDAwMDAwCkRDR1VTQQpEREVOCkRERk4KRERHTgpEQVpCUk8KREFXMTQwCkREQjA0MDEyMDE5CkRESzENWk5aTkFTQU1QTEUgREFUQSBPTkxZClpOQk5PVCBBIFJFQUwgTElDRU5DRQ0=";

const ENV_KEYS = [
  INTELLICHECK_KEY_ENV,
  "VIZION_ID_AUTH_ENABLED",
  "VIZION_ID_ADMIN_USER",
  "VIZION_ID_ADMIN_PASSWORD",
  "VIZION_ID_SESSION_SECRET",
] as const;
const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const key of ENV_KEYS) {
    const value = previous[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function useKeys(...keys: string[]): void {
  process.env[INTELLICHECK_KEY_ENV] = keys.join(",");
}

function requestXml(apiKey: string, base64Data: string, envelope: "idc" | "soap" | "s" = "idc"): string {
  const wrapped = base64Data.length > 80 ? `${base64Data.slice(0, 40)}\n${base64Data.slice(40)}` : base64Data;
  const data = envelope === "idc" ? base64Data : wrapped;
  if (envelope === "soap") {
    return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:idc="http://icmobil.com/IDCheckWS">
  <soap:Header/>
  <soap:Body>
    <idc:ProcessData>
      <idc:apiKey>${apiKey}</idc:apiKey>
      <idc:base64Data>${data}</idc:base64Data>
    </idc:ProcessData>
  </soap:Body>
</soap:Envelope>`;
  }
  if (envelope === "s") {
    return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <ProcessData xmlns="http://icmobil.com/IDCheckWS">
      <apiKey>${apiKey}</apiKey>
      <base64Data>${data}</base64Data>
    </ProcessData>
  </s:Body>
</s:Envelope>`;
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/" xmlns:idc="http://icmobil.com/IDCheckWS">
  <SOAP-ENV:Header />
  <SOAP-ENV:Body>
    <idc:ProcessData>
      <idc:apiKey>${apiKey}</idc:apiKey>
      <idc:base64Data>${data}</idc:base64Data>
    </idc:ProcessData>
  </SOAP-ENV:Body>
</SOAP-ENV:Envelope>`;
}

function textOf(xml: string, name: string): string {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  expect(match, name).toBeTruthy();
  return (match?.[1] ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function scan(payload: string, asOf = AS_OF, apiKey = API_KEY) {
  useKeys(` ${API_KEY} `, OTHER_KEY);
  return handleIntellicheck({
    raw: requestXml(apiKey, Buffer.from(payload, "utf8").toString("base64")),
    contentType: "text/xml; charset=utf-8",
    soapAction: `"${SOAP_ACTION}"`,
    env: process.env,
    asOf,
  });
}

function license(overrides: Partial<StandardLicenseInput> = {}): string {
  return buildStandardLicense({
    iin: "636004",
    jurisdiction: "NC",
    documentNumber: "000012345678",
    firstName: "JANE",
    middleName: "Q",
    lastName: "SAMPLE",
    dateOfBirth: "1990-08-15",
    issueDate: "2021-08-15",
    expirationDate: "2029-08-15",
    street: "123 TEST ST",
    city: "RALEIGH",
    postal: "276010000",
    sex: "F",
    heightInches: 65,
    ...overrides,
  });
}

describe("Intellicheck SOAP", () => {
  it("keeps Matt's barcode bytes intact, including the AAMVA controls", () => {
    const decoded = decodeBase64Utf8(MATT_B64);
    expect(decoded).toBe(Buffer.from(MATT_B64, "base64").toString("utf8"));
    expect(decoded?.slice(0, 4)).toBe("@\n\x1e\r");
    expect(decoded?.endsWith("\r")).toBe(true);
    expect(decodeBase64Utf8(`${MATT_B64.slice(0, 20)}\n ${MATT_B64.slice(20)}`)).toBe(decoded);
    expect(parseAamva(decoded ?? "")?.compliance).toBe("exact");
  });

  it("returns Matt's 4a DocumentProcessOK fields for the sample scan", () => {
    useKeys(API_KEY);
    const result = handleIntellicheck({
      raw: requestXml(API_KEY, MATT_B64),
      contentType: "text/xml; charset=utf-8",
      soapAction: SOAP_ACTION,
      env: process.env,
      asOf: AS_OF,
    });
    expect(result.status).toBe(200);
    expect(result.contentType).toBe("text/xml; charset=utf-8");
    const xml = result.body;
    expect(xml).toContain('xmlns="http://icmobil.com/IDCheckWS"');
    expect(textOf(xml, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(xml, "ExtendedResultCode")).toBe("");
    expect(textOf(xml, "Age")).toBe("36");
    expect(ageOn("1990-08-15", AS_OF)).toBe(36);
    expect(textOf(xml, "UniqueID")).toBe("0");
    expect(textOf(xml, "TestCard")).toBe("false");
    expect(textOf(xml, "Expired")).toBe("No");
    expect(textOf(xml, "FirstName")).toBe("JANE");
    expect(textOf(xml, "MiddleName")).toBe("Q");
    expect(textOf(xml, "LastName")).toBe("SAMPLE");
    expect(textOf(xml, "Address1")).toBe("123 TEST ST");
    expect(textOf(xml, "Address2")).toBe("");
    expect(textOf(xml, "City")).toBe("RALEIGH");
    expect(textOf(xml, "State")).toBe("NC");
    expect(textOf(xml, "PostalCode")).toBe("27601-0000");
    expect(textOf(xml, "DateOfBirth")).toBe("08/15/1990");
    expect(textOf(xml, "HeightCentimeters")).toBe("165");
    expect(textOf(xml, "HeightFeetInches")).toBe("5'-05\"");
    expect(textOf(xml, "WeightKilograms")).toBe("64");
    expect(textOf(xml, "WeightPounds")).toBe("140");
    expect(textOf(xml, "EyeColor")).toBe("BRO");
    expect(textOf(xml, "HairColor")).toBe("BRO");
    expect(textOf(xml, "Gender")).toBe("F");
    expect(textOf(xml, "SocialSecurity")).toBe("");
    expect(textOf(xml, "MediaType")).toBe("Barcode");
    expect(textOf(xml, "DLIDNumberRaw")).toBe("000012345678");
    expect(textOf(xml, "DLIDNumberFormatted")).toBe("000012345678");
    expect(textOf(xml, "Restrictions")).toBe("NONE");
    expect(textOf(xml, "Endorsements")).toBe("NONE");
    expect(textOf(xml, "DriverClass")).toBe("C");
    expect(textOf(xml, "OrganDonor")).toBe("Yes");
    expect(textOf(xml, "ExpirationDate")).toBe("08/15/2029");
    expect(textOf(xml, "IssueDate")).toBe("08/15/2021");
    expect(textOf(xml, "IssuingJurisdictionCvt")).toBe("North Carolina");
    expect(textOf(xml, "IssuingJurisdictionAbbrv")).toBe("NC");
    expect(xml).toContain("5&apos;-05&quot;");
    expect(xml).not.toContain(API_KEY);
    expect(xml).not.toContain(MATT_B64);
  });

  it("accepts soap and s prefixes, quoted SOAPAction, and the other content types", () => {
    useKeys(API_KEY);
    for (const envelope of ["soap", "s"] as const) {
      for (const contentType of ["text/xml", "application/soap+xml; charset=utf-8"]) {
        const result = handleIntellicheck({
          raw: requestXml(API_KEY, MATT_B64, envelope),
          contentType,
          soapAction: "'http://icmobil.com/IDCheckWS/ProcessData'",
          env: process.env,
          asOf: AS_OF,
        });
        expect(result.status).toBe(200);
        expect(textOf(result.body, "LastName")).toBe("SAMPLE");
        expect(textOf(result.body, "PostalCode")).toBe("27601-0000");
      }
    }
  });

  it("returns the six POS results: OK, expired, under 21, test card, bad read, and unknown", () => {
    const ok = scan(license());
    expect(textOf(ok.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(ok.body, "Expired")).toBe("No");
    expect(textOf(ok.body, "TestCard")).toBe("false");
    expect(textOf(ok.body, "Age")).toBe("36");

    const expired = scan(license({ expirationDate: "2020-08-15" }));
    expect(expired.status).toBe(200);
    expect(textOf(expired.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(expired.body, "Expired")).toBe("Yes");
    expect(textOf(expired.body, "Age")).toBe("36");

    const under21 = scan(license({ dateOfBirth: "2006-06-01" }));
    expect(textOf(under21.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(under21.body, "Expired")).toBe("No");
    expect(textOf(under21.body, "Age")).toBe(String(ageOn("2006-06-01", AS_OF)));
    expect(Number(textOf(under21.body, "Age"))).toBeLessThan(21);

    const testIin = scan(license({ iin: "000000" }));
    expect(textOf(testIin.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(testIin.body, "TestCard")).toBe("true");
    expect(textOf(testIin.body, "Expired")).toBe("No");

    const flagged = scan(buildAamvaBarcode({
      iin: "636004",
      elements: [
        ["DCS", "SAMPLE"],
        ["DAC", "JANE"],
        ["DBB", "08151990"],
        ["DBA", "08152029"],
        ["DBD", "08152021"],
        ["DAQ", "000012345678"],
        ["DAJ", "NC"],
        ["ZZT", "TEST CARD"],
      ],
    }));
    expect(textOf(flagged.body, "TestCard")).toBe("true");
    expect(textOf(flagged.body, "ProcessResult")).toBe("DocumentProcessOK");

    const virginia = scan(license({ iin: "636000", jurisdiction: "VA" }));
    expect(textOf(virginia.body, "TestCard")).toBe("false");
    expect(textOf(virginia.body, "IssuingJurisdictionCvt")).toBe("Virginia");

    const badBase64 = handleIntellicheck({
      raw: requestXml(API_KEY, "****"),
      contentType: "text/xml",
      soapAction: SOAP_ACTION,
      env: process.env,
      asOf: AS_OF,
    });
    const partial = scan(Buffer.from(MATT_B64, "base64").toString("utf8").slice(0, 18));
    for (const bad of [badBase64, partial]) {
      expect(bad.status).toBe(200);
      expect(textOf(bad.body, "ProcessResult")).toBe("DocumentProcessBadRead");
      expect(textOf(bad.body, "Age")).toBe("0");
      expect(textOf(bad.body, "UniqueID")).toBe("0");
      expect(textOf(bad.body, "TestCard")).toBe("false");
      expect(textOf(bad.body, "Expired")).toBe("");
      expect(bad.body).not.toContain("<FirstName>");
    }

    for (const unknownText of ["https://example.com/sku/1", "012345678905"]) {
      const unknown = scan(unknownText);
      expect(unknown.status).toBe(200);
      expect(textOf(unknown.body, "ProcessResult")).toBe("DocumentProcessUnknown");
      expect(textOf(unknown.body, "Age")).toBe("0");
      expect(textOf(unknown.body, "UniqueID")).toBe("0");
      expect(textOf(unknown.body, "Expired")).toBe("");
      expect(unknown.body).not.toContain("<FirstName>");
    }
  });

  it("reads AAMVA versions 01 through 10, US states, Canadian provinces, and metric fields", () => {
    for (let version = 1; version <= 10; version += 1) {
      const result = scan(license({ version, dateFormat: version === 3 ? "CCYYMMDD" : "MMDDCCYY" }));
      expect(textOf(result.body, "ProcessResult")).toBe("DocumentProcessOK");
      expect(textOf(result.body, "FirstName")).toBe("JANE");
      expect(textOf(result.body, "LastName")).toBe("SAMPLE");
      expect(textOf(result.body, "DateOfBirth")).toBe("08/15/1990");
    }
    const rules = getDefaultRules();
    for (const code of ["TX", "CA", "NY", "BC", "ON", "QC"]) {
      const rule = rules.jurisdictions.find((row) => row.code === code);
      expect(rule?.iins[0]).toBeTruthy();
      const postal = rule?.country === "CAN" ? "K1A0A6" : "27601";
      const result = scan(license({ iin: rule?.iins[0], jurisdiction: code, postal }));
      expect(textOf(result.body, "IssuingJurisdictionAbbrv")).toBe(code);
      expect(textOf(result.body, "IssuingJurisdictionCvt")).toBe(rule?.name);
      expect(textOf(result.body, "PostalCode")).toBe(rule?.country === "CAN" ? "K1A 0A6" : "27601");
    }
    const metric = scan(buildAamvaBarcode({
      iin: "636004",
      elements: [
        ["DCS", "SAMPLE"],
        ["DAC", "JANE"],
        ["DAD", "Q"],
        ["DBB", "08151990"],
        ["DBA", "08152029"],
        ["DBD", "08152021"],
        ["DBC", "9"],
        ["DAQ", "000012345678"],
        ["DAJ", "NC"],
        ["DAU", "165 cm"],
        ["DAX", "64"],
        ["DDK", "0"],
        ["DAG", "SMITH & SONS <LANE>"],
      ],
    }));
    expect(textOf(metric.body, "HeightCentimeters")).toBe("165");
    expect(textOf(metric.body, "HeightFeetInches")).toBe("5'-05\"");
    expect(textOf(metric.body, "WeightKilograms")).toBe("64");
    expect(textOf(metric.body, "WeightPounds")).toBe("141");
    expect(textOf(metric.body, "Gender")).toBe("X");
    expect(textOf(metric.body, "OrganDonor")).toBe("No");
    expect(textOf(metric.body, "Address1")).toBe("SMITH & SONS <LANE>");
    expect(metric.body).toContain("SMITH &amp; SONS &lt;LANE&gt;");
  });

  it("labels a passport MRZ and a military barcode without treating a real license as a test card", () => {
    const mrz = scan(buildTd3({
      issuingState: "USA",
      lastName: "SAMPLE",
      givenNames: "JANE Q",
      documentNumber: "A12345678",
      dateOfBirth: "1990-08-15",
      expirationDate: "2029-08-15",
      sex: "F",
    }));
    expect(textOf(mrz.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(mrz.body, "MediaType")).toBe("MRZ");
    expect(textOf(mrz.body, "FirstName")).toBe("JANE");
    expect(textOf(mrz.body, "LastName")).toBe("SAMPLE");
    expect(textOf(mrz.body, "TestCard")).toBe("false");

    const military = scan(buildMilitaryBarcode({
      edipi: "1234567890",
      firstName: "JANE",
      lastName: "SAMPLE",
      dateOfBirth: "1990-08-15",
      expirationDate: "2029-08-15",
    }));
    expect(textOf(military.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(military.body, "MediaType")).toBe("Barcode");
    expect(textOf(military.body, "DLIDNumberRaw")).toBe("1234567890");
  });

  it("fails closed with HTTP 401 when the key is missing or wrong", () => {
    delete process.env[INTELLICHECK_KEY_ENV];
    const unset = handleIntellicheck({
      raw: requestXml(API_KEY, MATT_B64),
      contentType: "text/xml; charset=utf-8",
      soapAction: SOAP_ACTION,
      env: process.env,
    });
    expect(unset.status).toBe(401);
    expect(unset.body).not.toContain(API_KEY);
    expect(unset.body).not.toContain("SAMPLE");

    useKeys(OTHER_KEY);
    const wrong = handleIntellicheck({
      raw: requestXml("not-the-register-key", MATT_B64),
      contentType: "text/xml",
      soapAction: `"${SOAP_ACTION}"`,
      env: process.env,
    });
    expect(wrong.status).not.toBe(200);
    expect(wrong.status).toBe(401);
    expect(wrong.body).not.toContain("not-the-register-key");
    expect(wrong.body).not.toContain(MATT_B64);

    const empty = handleIntellicheck({
      raw: requestXml("", MATT_B64),
      contentType: "application/soap+xml",
      soapAction: SOAP_ACTION,
      env: process.env,
    });
    expect(empty.status).toBe(401);
  });
});

describe("Intellicheck HTTP", () => {
  async function listen(): Promise<{ port: number; ctx: ReturnType<typeof createContext> }> {
    const ctx = createContext();
    const server = startServer(ctx);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    return { port: typeof address === "object" && address ? address.port : 0, ctx };
  }

  async function post(port: number, path: string, body: string, headers: Record<string, string>) {
    return fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers, body });
  }

  it("serves both ASMX paths without the cashier cookie and does not log the scan", async () => {
    useKeys(`${API_KEY}, ${OTHER_KEY}`);
    process.env.VIZION_ID_AUTH_ENABLED = "1";
    process.env.VIZION_ID_ADMIN_USER = "vizion-test-user";
    process.env.VIZION_ID_ADMIN_PASSWORD = "vizion-test-password";
    process.env.VIZION_ID_SESSION_SECRET = "vizion-test-session-secret";
    const { port, ctx } = await listen();
    const origin = `http://127.0.0.1:${port}`;
    const locked = await fetch(`${origin}/api/v1/verify`, { method: "POST", headers: { "content-type": "application/json", origin }, body: "{}" });
    expect(locked.status).toBe(401);

    const logs: string[] = [];
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const originals = methods.map((name) => console[name]);
    for (const name of methods) {
      console[name] = (...args: unknown[]) => {
        logs.push(args.map((arg) => String(arg)).join(" "));
      };
    }
    try {
      const headers = { "content-type": "text/xml; charset=utf-8", SOAPAction: `"${SOAP_ACTION}"` };
      const primary = await post(port, "/IDCheckWS/IDCheckWS.asmx", requestXml(API_KEY, MATT_B64), headers);
      const alias = await post(port, "/IDCheckWS.asmx", requestXml(OTHER_KEY, MATT_B64, "s"), { ...headers, "content-type": "application/soap+xml" });
      expect(primary.status).toBe(200);
      expect(primary.headers.get("content-type")).toBe("text/xml; charset=utf-8");
      const xml = await primary.text();
      expect(textOf(xml, "ProcessResult")).toBe("DocumentProcessOK");
      expect(textOf(xml, "Age")).toBe(String(ageOn("1990-08-15", todayIso())));
      expect(textOf(xml, "PostalCode")).toBe("27601-0000");
      expect(textOf(xml, "HeightFeetInches")).toBe("5'-05\"");
      expect(textOf(xml, "HeightCentimeters")).toBe("165");
      expect(textOf(xml, "WeightKilograms")).toBe("64");
      expect(textOf(xml, "WeightPounds")).toBe("140");
      expect(textOf(xml, "Gender")).toBe("F");
      expect(textOf(xml, "OrganDonor")).toBe("Yes");
      expect(textOf(xml, "IssuingJurisdictionCvt")).toBe("North Carolina");
      expect(textOf(xml, "IssuingJurisdictionAbbrv")).toBe("NC");
      expect(textOf(xml, "TestCard")).toBe("false");
      expect(textOf(xml, "Expired")).toBe("No");
      expect(alias.status).toBe(200);
      expect(textOf(await alias.text(), "FirstName")).toBe("JANE");

      const refused = await post(port, "/IDCheckWS/IDCheckWS.asmx", requestXml("not-the-register-key", MATT_B64), headers);
      expect(refused.status).toBe(401);
      expect(await refused.text()).not.toContain("not-the-register-key");
      const wrongType = await post(port, "/idcheckws.asmx", requestXml(API_KEY, MATT_B64), { "content-type": "application/json", SOAPAction: SOAP_ACTION });
      expect(wrongType.status).toBe(415);
      const get = await fetch(`http://127.0.0.1:${port}/IDCheckWS/IDCheckWS.asmx`);
      expect(get.status).toBe(405);
    } finally {
      methods.forEach((name, index) => {
        console[name] = originals[index];
      });
    }
    const dumped = logs.join("\n");
    expect(dumped).not.toContain(API_KEY);
    expect(dumped).not.toContain(OTHER_KEY);
    expect(dumped).not.toContain(MATT_B64.slice(0, 48));
    expect(dumped).not.toContain("JANE");
    expect(dumped).not.toContain("SAMPLE");
    expect(dumped).not.toContain("000012345678");
    expect(dumped).not.toContain("<ProcessDataResult>");
    expect(dumped).not.toContain("@");
    expect(ctx.audit).toHaveLength(0);
  });

  it("keeps Jane Q Sample processable and maps new fraud signals without blocking a mailing-address review", () => {
    useKeys(API_KEY);
    const verified = verifyDocument({ payload: decodeBase64Utf8(MATT_B64) ?? "", asOf: AS_OF });
    const failed = verified.checks.filter((item) => item.status === "fail").map((item) => item.id);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((id) => id.startsWith("signature:"))).toBe(true);
    expect(verified.checks.find((item) => item.id === "underage-until")).toBeUndefined();
    expect(verified.checks.find((item) => item.id === "duplicate-critical")).toBeUndefined();
    expect(verified.checks.find((item) => item.id === "card-revision")?.status).not.toBe("fail");
    expect(verified.checks.find((item) => item.id === "iin-jurisdiction")?.status).toBe("pass");

    const mailing = scan(license({ jurisdiction: "VA", jurisdictionSubfileType: "ZN", city: "NORFOLK", postal: "23510" }));
    expect(textOf(mailing.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(mailing.body, "TestCard")).toBe("false");
    expect(textOf(mailing.body, "ExtendedResultCode")).toBe("WARN_IIN_DAJ_DIFFER");
    expect(textOf(mailing.body, "Age")).toBe("36");
    expect(textOf(mailing.body, "FirstName")).toBe("JANE");

    const tampered = scan(license({ extraElements: [["DDJ", "04022010"]] }));
    expect(textOf(tampered.body, "ProcessResult")).toBe("DocumentProcessUnknown");
    expect(textOf(tampered.body, "ExtendedResultCode")).toBe("COUNTERFEIT_DDJ_MISMATCH");
    expect(textOf(tampered.body, "Age")).toBe("0");
    expect(textOf(tampered.body, "UniqueID")).toBe("0");
    expect(tampered.body).not.toContain("<FirstName>");

    const doe = scan(license({ firstName: "JOHN", lastName: "DOE" }));
    expect(textOf(doe.body, "ProcessResult")).toBe("DocumentProcessOK");
    expect(textOf(doe.body, "TestCard")).toBe("true");
  });
});
