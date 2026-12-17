import { describe, expect, it } from "vitest";
import { parseAamva } from "./aamva/parse.js";
import { buildStandardLicense, withBrokenSubfileLength, withMalformedCompliance } from "./aamva/build.js";
import { buildIneBarcode, buildMilitaryBarcode } from "./docs/special.js";
import { buildTd1, buildTd2, buildTd3, checkDigit, parseMrz } from "./mrz/mrz.js";
import { getDefaultRules } from "./rules/defaults.js";
import { verifyDocument } from "./verify.js";

const AS_OF = "2026-12-17";
const rules = getDefaultRules();

function license(partial: Partial<Parameters<typeof buildStandardLicense>[0]> & Pick<Parameters<typeof buildStandardLicense>[0], "iin" | "jurisdiction" | "documentNumber" | "dateOfBirth" | "issueDate" | "expirationDate">) {
  return buildStandardLicense({
    country: partial.country,
    firstName: "JORDAN",
    middleName: "QUINN",
    lastName: "FELLWORTH",
    ...partial,
  });
}

describe("rules pack", () => {
  it("covers every U.S. state, D.C., territories, and Canadian provinces", () => {
    const kinds = (kind: string) => rules.jurisdictions.filter((row) => row.kind === kind);
    expect(kinds("us-state")).toHaveLength(50);
    expect(kinds("us-dc")).toHaveLength(1);
    expect(kinds("us-territory").length).toBeGreaterThanOrEqual(5);
    expect(kinds("ca-province")).toHaveLength(10);
    expect(kinds("ca-territory").length).toBeGreaterThanOrEqual(3);
    expect(rules.versionWindows.map((window) => window.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const iins = rules.jurisdictions.flatMap((row) => row.iins);
    expect(new Set(iins).size).toBe(iins.length);
    expect(rules.jurisdictions.find((row) => row.code === "NC")?.iins).toEqual(["636004"]);
    expect(rules.jurisdictions.find((row) => row.code === "CA")?.iins).toEqual(["636014"]);
    expect(rules.jurisdictions.find((row) => row.code === "TX")?.iins).toEqual(["636015"]);
    expect(rules.jurisdictions.find((row) => row.code === "BC")?.iins).toEqual(["636028"]);
  });
});

describe("AAMVA PDF417", () => {
  it("parses versions 1 through 10, including legacy names and both date orders", () => {
    for (const window of rules.versionWindows) {
      const issue = `${window.minIssueYear + 1}-06-15`;
      const payload = license({
        iin: "636004",
        jurisdiction: "NC",
        version: window.version,
        documentNumber: "506918473",
        dateOfBirth: `${window.minIssueYear - 30}-06-15`,
        issueDate: issue,
        expirationDate: `${window.minIssueYear + 6}-06-15`,
        dateFormat: window.version % 2 === 0 ? "CCYYMMDD" : "MMDDCCYY",
      });
      expect(payload.charCodeAt(0)).toBe(0x40);
      expect(payload.charCodeAt(1)).toBe(0x0a);
      expect(payload.charCodeAt(2)).toBe(0x1e);
      expect(payload.charCodeAt(3)).toBe(0x0d);
      const parsed = parseAamva(payload);
      expect(parsed?.version).toBe(window.version);
      expect(parsed?.iin).toBe("636004");
      expect(parsed?.fields.firstName).toBe("JORDAN");
      expect(parsed?.fields.middleName).toBe("QUINN");
      expect(parsed?.fields.lastName).toBe("FELLWORTH");
      expect(parsed?.fields.dateOfBirth).toBe(`${window.minIssueYear - 30}-06-15`);
      expect(parsed?.fields.issueDate).toBe(issue);
      expect(parsed?.fields.documentNumber).toBe("506918473");
      expect(parsed?.fields.jurisdiction).toBe("NC");
      expect(parsed?.fields.street).toContain("418 OAK ST");
      expect(parsed?.fields.sex).toBe("M");
      expect(parsed?.fields.heightInches).toBe(70);
      expect(parsed?.fields.eyeColor).toBe("BROWN");
      expect(parsed?.jurisdictionSubfiles[Object.keys(parsed?.jurisdictionSubfiles ?? {})[0] ?? ""]?.ZZA).toBe("CDS");
      const asOf = `${window.minIssueYear + 2}-06-15`;
      const result = verifyDocument({ payload, asOf, rules });
      expect(result.verdict).toBe("PASS");
      expect(result.aamvaVersion).toBe(window.version);
      expect(result.checks.find((item) => item.id === "header-compliance")?.status).toBe("pass");
      expect(result.checks.find((item) => item.id === "subfile-integrity")?.status).toBe("pass");
    }
  });

  it("accepts each jurisdiction IIN and document-number pattern, and rejects the invalid examples", () => {
    const rows = rules.jurisdictions.filter((row) => row.iins.length > 0);
    expect(rows.length).toBeGreaterThanOrEqual(72);
    for (const row of rows) {
      const validNumber = row.documentNumber.examples.valid[0];
      const invalidNumber = row.documentNumber.examples.invalid.find((sample) => sample.trim()) ?? "!!!";
      const country = row.country === "CAN" ? "CAN" : row.country === "MEX" ? "MEX" : "USA";
      const payload = license({
        iin: row.iins[0],
        jurisdiction: row.code,
        country,
        documentNumber: validNumber,
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2028-04-02",
      });
      const pass = verifyDocument({ payload, asOf: AS_OF, rules });
      expect(pass.checks.find((item) => item.id === "document-number-format")?.status, row.code).toBe("pass");
      expect(pass.checks.find((item) => item.id === "iin-registry")?.status, row.code).toBe("pass");
      expect(pass.verdict, `${row.code} ${pass.cashierMessage}`).toBe("PASS");
      const failing = verifyDocument({
        payload: license({
          iin: row.iins[0],
          jurisdiction: row.code,
          country,
          documentNumber: invalidNumber,
          dateOfBirth: "1990-04-02",
          issueDate: "2022-04-02",
          expirationDate: "2028-04-02",
        }),
        asOf: AS_OF,
        rules,
      });
      expect(failing.checks.find((item) => item.id === "document-number-format")?.status, row.code).toBe("fail");
      expect(failing.verdict, row.code).toBe("FAIL");
    }
  });

  it("flags structural and date anomalies without calling them a conviction", () => {
    const base = {
      iin: "636014",
      documentNumber: "D8472913",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2028-04-02",
    };
    const mismatch = verifyDocument({
      payload: license({ ...base, jurisdiction: "TX" }),
      asOf: AS_OF,
      rules,
    });
    expect(mismatch.verdict).toBe("FAIL");
    expect(mismatch.checks.find((item) => item.id === "iin-jurisdiction")?.status).toBe("fail");
    expect(mismatch.cashierMessage.toLowerCase()).toContain("review");

    const badFormat = verifyDocument({
      payload: license({ ...base, iin: "636004", jurisdiction: "NC", documentNumber: "NC5069184" }),
      asOf: AS_OF,
      rules,
    });
    expect(badFormat.checks.find((item) => item.id === "document-number-format")?.detail).toMatch(/North Carolina/i);

    const oldVersion = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        version: 1,
        documentNumber: "506918473",
        dateOfBirth: "1990-04-02",
        issueDate: "2024-06-01",
        expirationDate: "2030-06-01",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(oldVersion.checks.find((item) => item.id === "aamva-version")?.status).toBe("fail");

    const broken = verifyDocument({
      payload: withBrokenSubfileLength(license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2028-04-02",
      })),
      asOf: AS_OF,
      rules,
    });
    expect(broken.checks.find((item) => item.id === "subfile-integrity")?.status).toBe("fail");

    const malformed = verifyDocument({
      payload: withMalformedCompliance(license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2028-04-02",
      })),
      asOf: AS_OF,
      rules,
    });
    expect(malformed.checks.find((item) => item.id === "header-compliance")?.status).toBe("fail");

    const underage = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        dateOfBirth: "2008-06-01",
        issueDate: "2024-06-01",
        expirationDate: "2030-06-01",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(underage.verdict).toBe("FAIL");
    expect(underage.meetsAgeRequirement).toBe(false);
    expect(underage.age).toBe(18);
    expect(underage.cashierMessage).toContain("UNDER 21");

    const expired = verifyDocument({
      payload: license({
        iin: "636015",
        jurisdiction: "TX",
        documentNumber: "84729163",
        dateOfBirth: "1990-04-02",
        issueDate: "2016-04-02",
        expirationDate: "2024-04-02",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(expired.expiration).toBe("expired");
    expect(expired.cashierMessage).toContain("EXPIRED");
  });

  it("verifies a clean scan in under 10 milliseconds", () => {
    const payload = license({
      iin: "636004",
      jurisdiction: "NC",
      documentNumber: "506918473",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2028-04-02",
    });
    verifyDocument({ payload, asOf: AS_OF, rules });
    const started = performance.now();
    for (let index = 0; index < 40; index += 1) verifyDocument({ payload, asOf: AS_OF, rules });
    expect((performance.now() - started) / 40).toBeLessThan(10);
  });
});

describe("ICAO 9303 MRZ", () => {
  const specimen = [
    "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<",
    "L898902C36UTO7408122F1204159ZE184226B<<<<<10",
  ].join("\n");

  it("checks the ICAO specimen and TD1, TD2, and TD3 builders", () => {
    expect(checkDigit("L898902C3")).toBe("6");
    expect(checkDigit("740812")).toBe("2");
    expect(checkDigit("120415")).toBe("9");
    const specimenResult = parseMrz(specimen, AS_OF);
    expect(specimenResult?.checkFailures).toEqual([]);
    expect(specimenResult?.fields.lastName).toBe("ERIKSSON");
    expect(specimenResult?.fields.firstName).toBe("ANNA");
    expect(specimenResult?.fields.dateOfBirth).toBe("1974-08-12");
    const specimenVerdict = verifyDocument({ payload: specimen, asOf: AS_OF, rules });
    expect(specimenVerdict.checks.find((item) => item.id === "mrz-check-digits")?.status).toBe("pass");
    expect(specimenVerdict.checks.find((item) => item.id === "mrz-issuer")?.status).toBe("fail");

    for (const built of [
      buildTd3({ issuingState: "USA", nationality: "USA", lastName: "FELLWORTH", givenNames: "JORDAN QUINN", documentNumber: "847291035", dateOfBirth: "1990-04-02", expirationDate: "2030-04-02", sex: "M" }),
      buildTd3({ issuingState: "CAN", nationality: "CAN", lastName: "FELLWORTH", givenNames: "JORDAN", documentNumber: "AB847291", dateOfBirth: "1990-04-02", expirationDate: "2030-04-02", sex: "F" }),
      buildTd3({ issuingState: "MEX", nationality: "MEX", lastName: "GARCIA", givenNames: "JUANA", documentNumber: "G84729103", dateOfBirth: "1990-01-15", expirationDate: "2030-01-15", sex: "F" }),
      buildTd1({ issuingState: "USA", nationality: "USA", lastName: "FELLWORTH", givenNames: "JORDAN", documentNumber: "C84729103", dateOfBirth: "1990-04-02", expirationDate: "2030-04-02", sex: "M", documentCode: "IP" }),
      buildTd2({ issuingState: "USA", nationality: "USA", lastName: "FELLWORTH", givenNames: "JORDAN", documentNumber: "T84729103", dateOfBirth: "1990-04-02", expirationDate: "2030-04-02", sex: "M" }),
      buildTd1({ issuingState: "MEX", nationality: "MEX", lastName: "GARCIA", givenNames: "JUANA", documentNumber: "847291035", dateOfBirth: "1990-01-15", expirationDate: "2030-01-15", sex: "F", documentCode: "I<" }),
    ]) {
      const result = verifyDocument({ payload: built, asOf: AS_OF, rules });
      expect(result.verdict, result.cashierMessage).toBe("PASS");
      expect(result.meetsAgeRequirement).toBe(true);
    }
  });

  it("fails a tampered check digit and an impossible birth date", () => {
    const payload = buildTd3({
      issuingState: "USA",
      nationality: "USA",
      lastName: "FELLWORTH",
      givenNames: "JORDAN",
      documentNumber: "847291035",
      dateOfBirth: "1990-04-02",
      expirationDate: "2030-04-02",
    });
    const lines = payload.split("\n");
    const tampered = `${lines[0]}\n${lines[1].slice(0, 9)}0${lines[1].slice(10)}`;
    const badDigit = verifyDocument({ payload: tampered, asOf: AS_OF, rules });
    expect(badDigit.checks.find((item) => item.id === "mrz-check-digits")?.status).toBe("fail");
    expect(badDigit.verdict).toBe("FAIL");

    const impossible = buildTd3({
      issuingState: "USA",
      nationality: "USA",
      lastName: "FELLWORTH",
      givenNames: "JORDAN",
      documentNumber: "847291035",
      dateOfBirth: "023100",
      expirationDate: "300402",
      rawMrzDates: true,
    });
    const badDate = verifyDocument({ payload: impossible, asOf: AS_OF, rules });
    expect(badDate.checks.find((item) => item.id === "date-sanity")?.status).toBe("fail");
  });
});

describe("military and Mexico credentials", () => {
  it("parses a military barcode and blocks front capture", () => {
    const payload = buildMilitaryBarcode({
      edipi: "8472910355",
      firstName: "JORDAN",
      middleName: "QUINN",
      lastName: "FELLWORTH",
      dateOfBirth: "1990-04-02",
      expirationDate: "2030-04-02",
      issueDate: "2022-04-02",
    });
    const clean = verifyDocument({ payload, asOf: AS_OF, rules });
    expect(clean.verdict).toBe("PASS");
    expect(clean.documentType).toBe("US_MILITARY");
    expect(clean.frontCaptureBlocked).toBe(true);
    expect(clean.checks.find((item) => item.id === "military-front-block")?.detail).toMatch(/18 U\.S\.C\. § 701/);

    const blocked = verifyDocument({
      payload,
      asOf: AS_OF,
      rules,
      frontImageSupplied: true,
      front: { dateOfBirth: "1990-01-01", lastName: "SOMEONEELSE", documentNumber: "0000000000" },
    });
    expect(blocked.imageDiscarded).toBe(true);
    expect(blocked.frontCaptureBlocked).toBe(true);
    expect(blocked.checks.some((item) => item.id === "front-dob")).toBe(false);
    expect(blocked.summary.documentNumber).toBe("8472910355");
    expect(JSON.stringify(blocked)).not.toContain("data:image");
  });

  it("parses INE text and a matrícula MRZ", () => {
    const ine = verifyDocument({
      payload: buildIneBarcode({
        cic: "847291035",
        curp: "GARP900115HDFRRL09",
        firstName: "JUANA",
        lastName: "GARCIA",
        dateOfBirth: "1990-01-15",
        expirationDate: "2030-01-15",
        issueDate: "2022-01-15",
        sex: "H",
        address: "CIUDAD DE MEXICO",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(ine.verdict, ine.cashierMessage).toBe("PASS");
    expect(ine.documentType).toBe("MX_INE");
    expect(ine.summary.sex).toBe("M");
  });
});

describe("front-to-back cross reference", () => {
  const payload = license({
    iin: "636004",
    jurisdiction: "NC",
    documentNumber: "506918473",
    dateOfBirth: "1990-04-02",
    issueDate: "2022-04-02",
    expirationDate: "2028-04-02",
  });

  it("passes normalized front text and fields", () => {
    const frontText = [
      "LAST: Fellworth",
      "FIRST: Jordan",
      "MIDDLE: Q",
      "DOB: 04/02/1990",
      "EXP: April 2, 2028",
      "ISS: 04/02/2022",
      "DL: 506918473",
      "STATE: North Carolina",
      "ADDRESS: 418 Oak Street, Raleigh, NC 27601",
      "SEX: M",
      "HEIGHT: 5-10",
      "EYES: Brown",
    ].join("\n");
    const result = verifyDocument({ payload, asOf: AS_OF, rules, frontText });
    expect(result.verdict, result.checks.filter((item) => item.status !== "pass").map((item) => `${item.id}: ${item.detail}`).join(" | ")).toBe("PASS");
    expect(result.checks.find((item) => item.id === "front-last-name")?.status).toBe("pass");
    expect(result.checks.find((item) => item.id === "front-middle-name")?.status).toBe("pass");
    expect(result.checks.find((item) => item.id === "front-address")?.status).toBe("pass");
  });

  it("fails critical mismatches and only reviews OCR look-alikes", () => {
    const altered = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        dateOfBirth: "2008-06-01",
        issueDate: "2024-06-01",
        expirationDate: "2030-06-01",
      }),
      asOf: AS_OF,
      rules,
      front: {
        firstName: "Jordan",
        lastName: "Walker",
        dateOfBirth: "1998-06-01",
        expirationDate: "2030-06-01",
        documentNumber: "111918473",
        jurisdiction: "TX",
      },
    });
    expect(altered.verdict).toBe("FAIL");
    expect(altered.checks.find((item) => item.id === "front-dob")?.severity).toBe("critical");
    expect(altered.checks.find((item) => item.id === "front-last-name")?.status).toBe("fail");
    expect(altered.checks.find((item) => item.id === "front-document-number")?.status).toBe("fail");
    expect(altered.checks.find((item) => item.id === "front-jurisdiction")?.status).toBe("fail");
    expect(altered.age).toBe(18);
    expect(altered.cashierMessage).toContain("barcode");

    const ocr = verifyDocument({
      payload,
      asOf: AS_OF,
      rules,
      front: { documentNumber: "5O6918473", address: "500 Other Road, Durham, NC 27701" },
    });
    expect(ocr.checks.find((item) => item.id === "front-document-number")?.status).toBe("warn");
    expect(ocr.checks.find((item) => item.id === "front-address")?.status).toBe("warn");
    expect(ocr.verdict).toBe("REVIEW");
    expect(ocr.checks.some((item) => item.id === "front-document-number" && item.status === "fail")).toBe(false);
  });
});
