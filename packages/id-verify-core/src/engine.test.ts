import { describe, expect, it } from "vitest";
import { encodingAlignedNumber } from "./aamva/dlEncoding.js";
import { parseAamva } from "./aamva/parse.js";
import { buildAamvaBarcode, buildStandardLicense, withBrokenSubfileLength, withImpossibleSubfileOffset, withMalformedCompliance } from "./aamva/build.js";
import { buildDodCode39, buildDodPdf417, buildIneBarcode, buildMilitaryBarcode } from "./docs/special.js";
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
    expect(rules.versionWindows.map((window) => window.version)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(rules.jurisdictions.find((row) => row.code === "AZ")?.maxValidityYears).toBe(50);
    expect(rules.jurisdictions.find((row) => row.code === "MT")?.maxValidityYears).toBe(12);
    expect(rules.jurisdictions.find((row) => row.code === "ICAO")?.maxValidityYears).toBe(10);
    expect(rules.jurisdictions.find((row) => row.code === "MX-INE")?.maxValidityYears).toBe(10);
    expect(rules.jurisdictions.find((row) => row.code === "US-MIL")?.maxValidityYears).toBe(10);
    expect(rules.jurisdictions.find((row) => row.code === "NC")?.maxValidityYears).toBe(9);
    expect(rules.jurisdictions.find((row) => row.code === "NC")?.jurisdictionSubfilePrefix).toBe("ZN");
    expect(rules.jurisdictions.find((row) => row.code === "FL")?.dlEncodingRule).toBe("FL_LEGACY_PRE_2024_07_31");
    const iins = rules.jurisdictions.flatMap((row) => row.iins);
    expect(new Set(iins).size).toBe(iins.length);
    expect(rules.jurisdictions.find((row) => row.code === "NC")?.iins).toEqual(["636004"]);
    expect(rules.jurisdictions.find((row) => row.code === "CA")?.iins).toEqual(["636014"]);
    expect(rules.jurisdictions.find((row) => row.code === "TX")?.iins).toEqual(["636015"]);
    expect(rules.jurisdictions.find((row) => row.code === "BC")?.iins).toEqual(["636028"]);
  });
});

describe("AAMVA PDF417", () => {
  it("parses versions 0 through 12, including legacy names, with US dates in month-day order", () => {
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
        dateFormat: "MMDDCCYY",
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
      const validNumber = encodingAlignedNumber(row.dlEncodingRule, "FELLWORTH", "1990-04-02", "M", row.documentNumber.examples.valid[0]);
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
    expect(mismatch.verdict).toBe("REVIEW");
    expect(mismatch.checks.find((item) => item.id === "iin-jurisdiction")?.status).toBe("warn");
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
        version: 10,
        documentNumber: "506918473",
        dateOfBirth: "1990-04-02",
        issueDate: "2010-06-01",
        expirationDate: "2016-06-01",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(oldVersion.checks.find((item) => item.id === "aamva-version")?.status).toBe("fail");

    const lengthSlack = license({
      iin: "636004",
      jurisdiction: "NC",
      documentNumber: "506918473",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2028-04-02",
    });
    const shortened = verifyDocument({
      payload: withBrokenSubfileLength(lengthSlack),
      asOf: AS_OF,
      rules,
    });
    expect(shortened.checks.find((item) => item.id === "subfile-integrity")?.status).toBe("pass");
    expect(shortened.summary.lastName).toBe("FELLWORTH");
    expect(shortened.verdict).toBe("PASS");

    const broken = verifyDocument({
      payload: withImpossibleSubfileOffset(lengthSlack),
      asOf: AS_OF,
      rules,
    });
    expect(broken.checks.find((item) => item.id === "subfile-integrity")?.status).toBe("fail");

    const phoneHeader = verifyDocument({
      payload: withMalformedCompliance(lengthSlack),
      asOf: AS_OF,
      rules,
    });
    expect(phoneHeader.checks.find((item) => item.id === "header-compliance")?.status).toBe("pass");
    expect(phoneHeader.verdict).toBe("PASS");

    const truncated = verifyDocument({
      payload: lengthSlack.replace("ANSI 636004", "ANSI XXXXXX"),
      asOf: AS_OF,
      rules,
    });
    expect(truncated.checks.find((item) => item.id === "header-compliance")?.status).toBe("fail");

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
    expect(altered.checks.find((item) => item.id === "front-last-name")?.status).toBe("warn");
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

  it("accepts a truncated barcode name when the front name continues it", () => {
    const result = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        lastName: "FELLW",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2028-04-02",
        extraElements: [["DDE", "T"]],
      }),
      asOf: AS_OF,
      rules,
      front: { lastName: "FELLWORTH", firstName: "JORDAN" },
    });
    expect(result.checks.find((item) => item.id === "front-last-name")?.status).toBe("pass");
    expect(result.verdict).toBe("PASS");
  });

  it("treats a one-character name edit as a minor OCR warning", () => {
    const result = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2028-04-02",
      }),
      asOf: AS_OF,
      rules,
      front: { lastName: "FELLWORTHX" },
    });
    expect(result.checks.find((item) => item.id === "front-last-name")?.status).toBe("warn");
    expect(result.checks.find((item) => item.id === "front-last-name")?.severity).toBe("minor");
    expect(result.verdict).toBe("REVIEW");
  });

  it("passes unlabeled, garbled, and OCR-confused front text when the person matches", () => {
    const verify = (frontText: string) => verifyDocument({ payload, asOf: AS_OF, rules, frontText });
    const unlabeled = verify(["NORTH CAROLINA", "FELLWORTH, JORDAN", "04/02/1990", "506918473", "RALEIGH NC 27601"].join("\n"));
    expect(unlabeled.verdict, unlabeled.cashierMessage).toBe("PASS");
    expect(unlabeled.checks.find((item) => item.id === "front-corroboration")?.detail).toMatch(/FELLWORTH/);
    expect(unlabeled.checks.find((item) => item.id === "front-corroboration")?.detail).toMatch(/1990-04-02/);
    expect(unlabeled.checks.find((item) => item.id === "front-corroboration")?.detail).toMatch(/506918473/);
    expect(unlabeled.cashierMessage).toMatch(/FELLWORTH/);

    const partial = verify(["LAST: Fellworth", "JORDAN", "04021990"].join("\n"));
    expect(partial.verdict, partial.cashierMessage).toBe("PASS");
    expect(partial.checks.find((item) => item.id === "front-dob")?.status).toBe("pass");

    const garbled = verify(["L4ST Fellworth", "FN J0rdan", "D0B: 04 02 1990", "No. 5O6918473"].join("\n"));
    expect(garbled.verdict, garbled.cashierMessage).toBe("PASS");
    expect(garbled.checks.find((item) => item.id === "front-document-number")?.status).toBe("pass");

    for (const dobLine of ["04/02/1990", "04-02-1990", "04 02 1990", "1990-04-02", "02 APR 1990", "April 2, 1990", "04021990", "O4/O2/I990"]) {
      const dated = verify(["FELLW0RTH", "JORDAN", dobLine, "5O69I8473"].join("\n"));
      expect(dated.verdict, `${dobLine} ${dated.cashierMessage}`).toBe("PASS");
      expect(dated.checks.find((item) => item.id === "front-dob")?.status, dobLine).toBe("pass");
    }

    const nameAndNumber = verify(["Jordan Fellworth", "506918473"].join("\n"));
    expect(nameAndNumber.verdict, nameAndNumber.cashierMessage).toBe("PASS");
    expect(nameAndNumber.checks.find((item) => item.id === "front-dob")).toBeUndefined();
  });

  it("flags unlabeled front text that contradicts the barcode or confirms nothing", () => {
    const verify = (frontText: string) => verifyDocument({ payload, asOf: AS_OF, rules, frontText });
    const wrongDob = verify(["FELLWORTH", "JORDAN", "01/15/1985", "506918473"].join("\n"));
    expect(wrongDob.verdict).toBe("FAIL");
    expect(wrongDob.checks.find((item) => item.id === "front-dob")?.status).toBe("fail");
    expect(wrongDob.cashierMessage).toMatch(/1985-01-15/);
    expect(wrongDob.cashierMessage).toMatch(/1990-04-02/);

    const wrongNumber = verify(["FELLWORTH", "JORDAN", "04/02/1990", "506918474"].join("\n"));
    expect(wrongNumber.verdict).toBe("FAIL");
    expect(wrongNumber.checks.find((item) => item.id === "front-document-number")?.status).toBe("fail");
    expect(wrongNumber.checks.find((item) => item.id === "front-document-number")?.detail).toMatch(/506918474/);

    const wrongName = verify(["JOHN SMITH", "04/02/1990", "506918473"].join("\n"));
    expect(wrongName.verdict).toBe("FAIL");
    expect(wrongName.checks.find((item) => item.id === "front-name")?.detail).toMatch(/JOHN SMITH/);

    for (const frontText of ["", "   ", "@@@ ###", "Thank you for shopping. Receipt 100."]) {
      const result = verify(frontText);
      expect(result.verdict, JSON.stringify(frontText)).toBe("REVIEW");
      expect(result.checks.find((item) => item.id === "front-corroboration")?.status).toBe("warn");
      expect(result.cashierMessage).toMatch(/REVIEW/);
    }

    const barcodeOnly = verifyDocument({ payload, asOf: AS_OF, rules });
    expect(barcodeOnly.verdict).toBe("PASS");
    expect(barcodeOnly.checks.some((item) => item.id === "front-corroboration")).toBe(false);
  });
});

describe("detection upgrades", () => {
  const base = {
    documentNumber: "506918473",
    dateOfBirth: "1990-04-02",
    issueDate: "2022-04-02",
    expirationDate: "2028-04-02",
  };

  it("accepts a long Arizona license, a Montana 12-year license, a 10-year passport, and a 10-year INE", () => {
    const arizona = verifyDocument({
      payload: license({
        iin: "636026",
        jurisdiction: "AZ",
        documentNumber: "D84729156",
        dateOfBirth: "2004-01-15",
        issueDate: "2026-01-15",
        expirationDate: "2069-01-15",
        city: "PHOENIX",
        postal: "85001",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(arizona.verdict, arizona.checks.filter((item) => item.status !== "pass").map((item) => item.detail).join(" | ")).toBe("PASS");
    expect(arizona.age).toBe(22);

    const montana = verifyDocument({
      payload: license({
        iin: "636008",
        jurisdiction: "MT",
        documentNumber: "847291635",
        dateOfBirth: "1990-04-02",
        issueDate: "2020-01-01",
        expirationDate: "2032-01-01",
        city: "HELENA",
        postal: "59601",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(montana.checks.find((item) => item.id === "date-sanity")?.status, montana.cashierMessage).toBe("pass");
    expect(montana.verdict).toBe("PASS");

    const passport = verifyDocument({
      payload: buildTd3({
        issuingState: "USA",
        nationality: "USA",
        lastName: "FELLWORTH",
        givenNames: "JORDAN",
        documentNumber: "847291035",
        dateOfBirth: "1990-04-02",
        expirationDate: "2036-04-02",
        sex: "M",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(passport.verdict).toBe("PASS");

    const ine = verifyDocument({
      payload: buildIneBarcode({
        cic: "847291035",
        firstName: "JUANA",
        lastName: "GARCIA",
        dateOfBirth: "1990-04-02",
        issueDate: "2018-01-01",
        expirationDate: "2028-01-01",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(ine.checks.find((item) => item.id === "date-sanity")?.status).toBe("pass");
    expect(ine.verdict).toBe("PASS");
  });

  it("accepts AAMVA versions 11 and 12", () => {
    for (const version of [11, 12]) {
      const window = rules.versionWindows.find((item) => item.version === version);
      const result = verifyDocument({
        payload: license({
          iin: "636004",
          jurisdiction: "NC",
          version,
          ...base,
          issueDate: `${(window?.minIssueYear ?? 2026) + 1}-06-15`,
          expirationDate: `${(window?.minIssueYear ?? 2026) + 6}-06-15`,
          dateOfBirth: `${(window?.minIssueYear ?? 2026) - 30}-06-15`,
        }),
        asOf: `${(window?.minIssueYear ?? 2026) + 2}-06-15`,
        rules,
      });
      expect(result.verdict, result.checks.filter((item) => item.status !== "pass").map((item) => `${item.id}: ${item.detail}`).join(" | ")).toBe("PASS");
      expect(result.aamvaVersion).toBe(version);
    }
  });

  it("fails a driver license issued before age 14 and a issue date more than two days ahead", () => {
    const young = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        ...base,
        dateOfBirth: "2010-01-01",
        issueDate: "2022-01-01",
        expirationDate: "2028-01-01",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(young.checks.find((item) => item.id === "date-sanity")?.detail).toMatch(/driver license/i);

    const soon = verifyDocument({
      payload: license({ iin: "636004", jurisdiction: "NC", ...base, issueDate: "2026-12-19", expirationDate: "2030-12-19" }),
      asOf: AS_OF,
      rules,
    });
    expect(soon.checks.find((item) => item.id === "date-sanity")?.status).toBe("pass");
    const later = verifyDocument({
      payload: license({ iin: "636004", jurisdiction: "NC", ...base, issueDate: "2026-12-21", expirationDate: "2030-12-21" }),
      asOf: AS_OF,
      rules,
    });
    expect(later.checks.find((item) => item.id === "date-sanity")?.status).toBe("fail");
  });

  it("fails DDJ, DDI, and DDH dates that were not updated with the birth date", () => {
    const tampered = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        ...base,
        extraElements: [["DDJ", "04022010"]],
      }),
      asOf: AS_OF,
      rules,
    });
    expect(tampered.verdict).toBe("FAIL");
    expect(tampered.checks.find((item) => item.id === "underage-until")?.status).toBe("fail");
    expect(tampered.checks.find((item) => item.id === "underage-until")?.kind).toBe("counterfeit");

    const matched = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        ...base,
        extraElements: [["DDH", "04022008"], ["DDI", "04022009"], ["DDJ", "04022011"]],
      }),
      asOf: AS_OF,
      rules,
    });
    expect(matched.checks.find((item) => item.id === "underage-until")).toBeUndefined();
    expect(matched.verdict).toBe("PASS");

    const leap = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        documentNumber: "506918473",
        dateOfBirth: "2000-02-29",
        issueDate: "2022-03-01",
        expirationDate: "2028-03-01",
        extraElements: [["DDJ", "03012021"]],
      }),
      asOf: AS_OF,
      rules,
    });
    expect(leap.checks.find((item) => item.id === "underage-until")).toBeUndefined();
    expect(leap.verdict).toBe("PASS");
  });

  it("accepts a replacement card issued before its card revision and fails a future revision date", () => {
    const replacement = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        ...base,
        issueDate: "2020-01-01",
        expirationDate: "2026-01-01",
        extraElements: [["DDB", "07012020"]],
      }),
      asOf: "2025-12-01",
      rules,
    });
    expect(replacement.checks.find((item) => item.id === "card-revision")?.status).toBe("pass");
    expect(replacement.checks.find((item) => item.id === "card-revision")?.detail).toMatch(/replacement/i);
    expect(replacement.verdict).toBe("PASS");

    const future = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        ...base,
        issueDate: "2024-06-01",
        expirationDate: "2032-06-01",
        extraElements: [["DDB", "01012030"]],
      }),
      asOf: AS_OF,
      rules,
    });
    expect(future.checks.find((item) => item.id === "card-revision")?.status).toBe("fail");
    expect(future.verdict).toBe("FAIL");
  });

  it("reviews a North Carolina barcode with a Virginia address and warns on a Florida subfile", () => {
    const mailing = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "VA",
        jurisdictionSubfileType: "ZN",
        ...base,
        city: "NORFOLK",
        postal: "23510",
        issueDate: "2024-08-01",
        expirationDate: "2030-08-01",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(mailing.verdict).toBe("REVIEW");
    expect(mailing.checks.find((item) => item.id === "iin-jurisdiction")?.status).toBe("warn");
    expect(mailing.checks.find((item) => item.id === "iin-jurisdiction")?.severity).toBe("minor");
    expect(mailing.cashierMessage).toMatch(/polycarbonate/i);

    const garbage = verifyDocument({
      payload: license({ iin: "636004", jurisdiction: "ZZ", ...base }),
      asOf: AS_OF,
      rules,
    });
    expect(garbage.checks.find((item) => item.id === "iin-jurisdiction")?.status).toBe("fail");

    const copied = verifyDocument({
      payload: license({
        iin: "636004",
        jurisdiction: "NC",
        jurisdictionSubfileType: "ZF",
        ...base,
      }),
      asOf: AS_OF,
      rules,
    });
    expect(copied.checks.find((item) => item.id === "subfile-prefix")?.status).toBe("warn");
    expect(copied.verdict).toBe("REVIEW");
  });

  it("fails conflicting duplicate birth dates and escalates two counterfeit warnings", () => {
    const duplicate = verifyDocument({
      payload: buildAamvaBarcode({
        iin: "636004",
        elements: [
          ["DCS", "FELLWORTH"],
          ["DAC", "JORDAN"],
          ["DBB", "04021990"],
          ["DBB", "04021980"],
          ["DBA", "04022030"],
          ["DBD", "04022022"],
          ["DAQ", "506918473"],
          ["DAJ", "NC"],
          ["DCG", "USA"],
          ["DCF", "CF506918473"],
          ["DDE", "N"],
          ["DDF", "N"],
          ["DDG", "N"],
          ["DCA", "C"],
          ["DCB", "NONE"],
          ["DCD", "NONE"],
        ],
        jurisdictionSubfileType: "ZN",
        jurisdictionElements: [["ZZA", "CDS"]],
      }),
      asOf: AS_OF,
      rules,
    });
    expect(duplicate.checks.find((item) => item.id === "duplicate-critical")?.status).toBe("fail");
    expect(duplicate.verdict).toBe("FAIL");

    const stacked = verifyDocument({
      payload: buildAamvaBarcode({
        iin: "636004",
        elements: [
          ["DCS", "FELLWORTH"],
          ["DAC", "JORDAN"],
          ["DBB", "04021990"],
          ["DBA", "04022030"],
          ["DBD", "04022022"],
          ["DAQ", "506918473"],
          ["DAJ", "NC"],
          ["DCG", "USA"],
          ["DDE", "N"],
          ["DDF", "N"],
          ["DDG", "N"],
          ["DCA", "C"],
          ["DCB", "NONE"],
          ["DCD", "NONE"],
        ],
        jurisdictionSubfileType: "ZF",
        jurisdictionElements: [["ZZA", "CDS"]],
      }),
      asOf: AS_OF,
      rules,
    });
    expect(stacked.checks.find((item) => item.id === "mandatory-aamva")?.status).toBe("warn");
    expect(stacked.checks.find((item) => item.id === "subfile-prefix")?.status).toBe("warn");
    expect(stacked.checks.find((item) => item.id === "counterfeit-escalation")?.status).toBe("fail");
    expect(stacked.verdict).toBe("FAIL");
  });

  it("checks Illinois, Wisconsin, legacy Florida, and soft Maryland Soundex encodings", () => {
    const il = encodingAlignedNumber("IL_SOUNDEX_DOB", "FELLWORTH", "1990-04-02", "M", "");
    const wi = encodingAlignedNumber("WI_SOUNDEX_DOB", "FELLWORTH", "1990-04-02", "M", "");
    const fl = encodingAlignedNumber("FL_LEGACY_PRE_2024_07_31", "FELLWORTH", "1990-04-02", "M", "");
    const female = encodingAlignedNumber("IL_SOUNDEX_DOB", "FELLWORTH", "1990-04-02", "F", "");
    expect(verifyDocument({
      payload: license({ ...base, iin: "636035", jurisdiction: "IL", documentNumber: il, city: "SPRINGFIELD", postal: "62701" }),
      asOf: AS_OF,
      rules,
    }).verdict).toBe("PASS");
    expect(verifyDocument({
      payload: license({ ...base, iin: "636035", jurisdiction: "IL", documentNumber: `${il.slice(0, 9)}100`, city: "SPRINGFIELD", postal: "62701" }),
      asOf: AS_OF,
      rules,
    }).checks.find((item) => item.id === "dl-encoding")?.status).toBe("fail");
    expect(verifyDocument({
      payload: license({ ...base, iin: "636035", jurisdiction: "IL", documentNumber: `Z999${il.slice(4)}`, sex: "M", city: "SPRINGFIELD", postal: "62701" }),
      asOf: AS_OF,
      rules,
    }).checks.find((item) => item.id === "dl-encoding")?.status).toBe("warn");
    expect(verifyDocument({
      payload: license({ ...base, iin: "636035", jurisdiction: "IL", documentNumber: female, sex: "X", city: "SPRINGFIELD", postal: "62701" }),
      asOf: AS_OF,
      rules,
    }).checks.find((item) => item.id === "dl-encoding")?.status).toBe("pass");

    expect(verifyDocument({
      payload: license({ ...base, iin: "636031", jurisdiction: "WI", documentNumber: wi, city: "MADISON", postal: "53703" }),
      asOf: AS_OF,
      rules,
    }).verdict).toBe("PASS");
    expect(verifyDocument({
      payload: license({ ...base, iin: "636031", jurisdiction: "WI", documentNumber: `${wi.slice(0, 9)}10000`, city: "MADISON", postal: "53703" }),
      asOf: AS_OF,
      rules,
    }).checks.find((item) => item.id === "dl-encoding")?.status).toBe("fail");

    const legacy = verifyDocument({
      payload: license({
        ...base,
        iin: "636010",
        jurisdiction: "FL",
        documentNumber: `${fl.slice(0, 9)}1000`,
        issueDate: "2020-01-15",
        expirationDate: "2026-01-15",
        city: "TALLAHASSEE",
        postal: "32301",
      }),
      asOf: "2025-12-01",
      rules,
    });
    expect(legacy.checks.find((item) => item.id === "dl-encoding")?.status).toBe("fail");

    const modern = verifyDocument({
      payload: license({
        ...base,
        iin: "636010",
        jurisdiction: "FL",
        documentNumber: `${fl.slice(0, 9)}1000`,
        issueDate: "2024-08-15",
        expirationDate: "2030-08-15",
        city: "TALLAHASSEE",
        postal: "32301",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(modern.checks.find((item) => item.id === "dl-encoding")).toBeUndefined();
    expect(modern.verdict).toBe("PASS");

    const maryland = verifyDocument({
      payload: license({
        ...base,
        iin: "636003",
        jurisdiction: "MD",
        documentNumber: "M847291635184",
        city: "ANNAPOLIS",
        postal: "21401",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(maryland.checks.find((item) => item.id === "dl-encoding")?.status).toBe("warn");
    expect(rules.jurisdictions.find((row) => row.code === "MN")?.dlEncodingRule).toBeUndefined();
  });

  it("parses a real DoD PDF417 and Code 39 barcode without allowing a front photo", () => {
    const pdf417 = buildDodPdf417({
      version: "N",
      edipi: "8472910355",
      firstName: "JORDAN",
      lastName: "FELLWORTH",
      middleInitial: "Q",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2028-04-02",
      branch: "N",
    });
    expect(pdf417).toHaveLength(89);
    const parsed = verifyDocument({ payload: pdf417, asOf: AS_OF, rules });
    expect(parsed.summary.firstName).toBe("JORDAN");
    expect(parsed.summary.lastName).toBe("FELLWORTH");
    expect(parsed.summary.documentNumber).toBe("8472910355");
    expect(parsed.summary.dateOfBirth).toBe("1990-04-02");
    expect(parsed.frontCaptureBlocked).toBe(true);
    expect(parsed.verdict).toBe("PASS");

    const code39 = buildDodCode39({ edipi: "8472910355", branch: "F" });
    expect(code39).toHaveLength(18);
    const review = verifyDocument({ payload: code39, asOf: AS_OF, rules });
    expect(review.documentType).toBe("US_MILITARY_CODE39");
    expect(review.frontCaptureBlocked).toBe(true);
    expect(review.verdict).toBe("REVIEW");
    expect(review.cashierMessage).toMatch(/Code 39/);
    expect(review.cashierMessage).toMatch(/do not photograph/i);
  });

  it("repairs an OCR-confused MRZ only when every check digit then passes", () => {
    const clean = buildTd3({
      issuingState: "USA",
      nationality: "USA",
      lastName: "FELLWORTH",
      givenNames: "JORDAN",
      documentNumber: "847291035",
      dateOfBirth: "1990-04-02",
      expirationDate: "2030-04-02",
      sex: "M",
    });
    const [line1, line2] = clean.split("\n");
    const confused = `${line1}\n${line2.slice(0, 13)}${line2.slice(13, 19).replace("0", "O")}${line2.slice(19)}`;
    const repaired = parseMrz(confused, AS_OF);
    expect(repaired?.ocrRepaired).toBe(true);
    expect(repaired?.checkFailures).toEqual([]);
    expect(repaired?.fields.dateOfBirth).toBe("1990-04-02");
    expect(verifyDocument({ payload: confused, asOf: AS_OF, rules }).checks.find((item) => item.id === "mrz-ocr-repair")?.status).toBe("pass");

    const flipped = line2[9] === "0" ? "1" : "0";
    const tampered = parseMrz(`${line1}\n${line2.slice(0, 9)}${flipped}${line2.slice(10)}`, AS_OF);
    expect(tampered?.ocrRepaired).not.toBe(true);
    expect(tampered?.checkFailures.length).toBeGreaterThan(0);
  });

  it("warns on an unusual weight and accepts state hair, eye, and REAL ID codes", () => {
    const light = verifyDocument({
      payload: license({ iin: "636004", jurisdiction: "NC", ...base, extraElements: [["DAW", "30"]] }),
      asOf: AS_OF,
      rules,
    });
    expect(light.checks.find((item) => item.id === "physical-descriptors")?.status).toBe("fail");
    const odd = verifyDocument({
      payload: license({ iin: "636004", jurisdiction: "NC", ...base, extraElements: [["DAW", "50"], ["DAZ", "PNK"]] }),
      asOf: AS_OF,
      rules,
    });
    expect(odd.checks.find((item) => item.id === "physical-descriptors")?.status).toBe("warn");
    const real = verifyDocument({
      payload: license({ iin: "636004", jurisdiction: "NC", ...base, extraElements: [["DDA", "C"], ["DAY", "HZL"], ["DAZ", "HZL"], ["DAK", "276010000            "]] }),
      asOf: AS_OF,
      rules,
    });
    expect(real.checks.find((item) => item.id === "field-enums")?.status).not.toBe("warn");
    expect(real.checks.find((item) => item.id === "physical-descriptors")?.status).toBe("pass");
    expect(real.checks.some((item) => item.id.startsWith("signature:"))).toBe(false);
    expect(real.verdict).toBe("PASS");
  });
});

describe("realistic North Carolina REAL IDs", () => {
  const nc = {
    iin: "636004",
    jurisdiction: "NC",
    documentNumber: "000012345678",
    dateOfBirth: "1990-04-02",
    firstName: "CHRIS",
    lastName: "WHITFORD",
    middleName: "A",
    city: "RALEIGH",
    postal: "27601",
  };

  function passes(payload: string, asOf = AS_OF) {
    const result = verifyDocument({ payload, asOf, rules });
    const flagged = result.checks.filter((item) => item.status !== "pass").map((item) => `${item.id}: ${item.detail}`);
    expect(flagged, flagged.join(" | ")).toEqual([]);
    expect(result.verdict).toBe("PASS");
    return result;
  }

  it("accepts an 8.5-year early renewal", () => {
    const result = passes(license({ ...nc, version: 9, issueDate: "2018-12-01", expirationDate: "2027-06-01" }));
    expect(result.checks.find((item) => item.id === "date-sanity")?.status).toBe("pass");
  });

  it("accepts a declared length that is 2 bytes short and a stripped trailing return", () => {
    const payload = license({ ...nc, issueDate: "2022-04-02", expirationDate: "2030-04-02" });
    const numericAt = 9;
    const count = Number(payload.slice(numericAt + 10, numericAt + 12));
    const headerEnd = numericAt + 12;
    let shortened = payload;
    for (let index = 0; index < count; index += 1) {
      const lengthAt = headerEnd + index * 10 + 6;
      const declared = Number(shortened.slice(lengthAt, lengthAt + 4)) - 2;
      shortened = `${shortened.slice(0, lengthAt)}${String(declared).padStart(4, "0")}${shortened.slice(lengthAt + 4)}`;
    }
    if (shortened.endsWith("\r")) shortened = shortened.slice(0, -1);
    const result = passes(shortened);
    expect(result.summary.documentNumber).toBe("000012345678");
    expect(result.summary.lastName).toBe("WHITFORD");
  });

  it("accepts a card that omits restrictions, endorsements, and truncation flags", () => {
    const result = passes(buildAamvaBarcode({
      iin: "636004",
      version: 9,
      elements: [
        ["DCS", "WHITFORD"],
        ["DAC", "CHRIS"],
        ["DAD", "A"],
        ["DAQ", "000012345678"],
        ["DBB", "04021990"],
        ["DBA", "04022030"],
        ["DBD", "08152024"],
        ["DBC", "1"],
        ["DAU", "070 IN"],
        ["DAY", "BRO"],
        ["DAG", "418 OAK ST"],
        ["DAI", "RALEIGH"],
        ["DAJ", "NC"],
        ["DAK", "27601"],
        ["DCG", "USA"],
        ["DCF", "NC847291035"],
        ["DCA", "C"],
      ],
      jurisdictionSubfileType: "ZN",
      jurisdictionElements: [["ZZA", "CDS"]],
    }));
    expect(result.checks.find((item) => item.id === "mandatory-aamva")?.status).toBe("pass");
    expect(result.checks.find((item) => item.id === "nc-polycarbonate")?.status).toBe("pass");
  });

  it("accepts a replacement card whose issue date is two years before the revision", () => {
    const result = passes(license({
      ...nc,
      issueDate: "2022-05-01",
      expirationDate: "2030-05-01",
      extraElements: [["DDB", "05012024"]],
    }));
    expect(result.checks.find((item) => item.id === "card-revision")?.status).toBe("pass");
    expect(result.checks.find((item) => item.id === "card-revision")?.detail).toMatch(/newer revision date/i);
  });

  it("accepts AAMVA versions 8 and 9 issued in 2025 and 2026", () => {
    const v8 = passes(license({ ...nc, version: 8, issueDate: "2026-02-01", expirationDate: "2034-02-01" }));
    expect(v8.checks.find((item) => item.id === "aamva-version")?.status).toBe("pass");
    const v9 = passes(license({ ...nc, version: 9, issueDate: "2025-06-15", expirationDate: "2033-06-15" }));
    expect(v9.checks.find((item) => item.id === "aamva-version")?.status).toBe("pass");
    expect(v9.aamvaVersion).toBe(9);
  });

  it("accepts phone-normalized compliance headers", () => {
    const payload = license({ ...nc, issueDate: "2024-08-15", expirationDate: "2032-08-15" });
    const normalized = payload.replace(/\r/g, "\n");
    const result = passes(normalized);
    expect(parseAamva(normalized)?.compliance).toBe("exact");
    expect(result.summary.firstName).toBe("CHRIS");
    for (const prefix of ["@\r\n\x1e\r", "@\n\x1c\r", "@\r\x1e\r", "@\n\x1e"]) {
      const delta = prefix.length - 4;
      const numericAt = 9;
      const count = Number(payload.slice(numericAt + 10, numericAt + 12));
      const headerEnd = numericAt + 12;
      let shifted = payload;
      for (let index = 0; index < count; index += 1) {
        const offsetAt = headerEnd + index * 10 + 2;
        const offset = Number(shifted.slice(offsetAt, offsetAt + 4)) + delta;
        shifted = `${shifted.slice(0, offsetAt)}${String(offset).padStart(4, "0")}${shifted.slice(offsetAt + 4)}`;
      }
      const retargeted = prefix + shifted.slice(4);
      expect(parseAamva(retargeted)?.compliance).toBe("exact");
      passes(retargeted);
    }
  });

  it("passes with the North Carolina subfile missing or alongside a second jurisdiction subfile", () => {
    const omitted = passes(license({
      ...nc,
      issueDate: "2023-04-02",
      expirationDate: "2031-04-02",
      includeJurisdictionSubfile: false,
    }));
    expect(omitted.checks.find((item) => item.id === "subfile-prefix")?.status).toBe("pass");
    const both = buildAamvaBarcode({
      iin: "636004",
      subfiles: [
        {
          type: "DL",
          elements: [
            ["DCS", "WHITFORD"], ["DAC", "CHRIS"], ["DAQ", "000012345678"],
            ["DBB", "04021990"], ["DBA", "04022030"], ["DBD", "04022022"],
            ["DAJ", "NC"], ["DCG", "USA"], ["DCF", "NC847291035"], ["DBC", "1"],
          ],
        },
        { type: "ZN", elements: [["ZZA", "CDS"]] },
        { type: "ZF", elements: [["ZZA", "EXTRA"]] },
      ],
    });
    const extra = passes(both);
    expect(extra.checks.find((item) => item.id === "subfile-prefix")?.status).toBe("pass");
    expect(extra.jurisdictionSubfileTypes).toEqual(["ZN", "ZF"]);
  });
});

describe("real cards from every issuer family", () => {
  function flagged(result: ReturnType<typeof verifyDocument>): string[] {
    return result.checks.filter((item) => item.status !== "pass").map((item) => `${item.id}: ${item.detail}`);
  }

  function shorten(payload: string): string {
    const numericAt = payload.startsWith("@") ? (payload.startsWith("ANSI", 4) && /\d/.test(payload[8] ?? "") ? 8 : 9) : 0;
    const count = Number(payload.slice(numericAt + 10, numericAt + 12));
    const headerEnd = numericAt + 12;
    let shortened = payload;
    for (let index = 0; index < count; index += 1) {
      const lengthAt = headerEnd + index * 10 + 6;
      const declared = Number(shortened.slice(lengthAt, lengthAt + 4)) - 2;
      shortened = `${shortened.slice(0, lengthAt)}${String(declared).padStart(4, "0")}${shortened.slice(lengthAt + 4)}`;
    }
    return shortened.endsWith("\r") ? shortened.slice(0, -1) : shortened;
  }

  it("accepts modern and legacy numbers that real Florida, Washington, Illinois, and Wisconsin cards use", () => {
    const randomFlorida = verifyDocument({
      payload: license({
        iin: "636010",
        jurisdiction: "FL",
        documentNumber: "K7M2Q9R4T8W1X",
        issueDate: "2024-08-01",
        expirationDate: "2032-08-01",
        dateOfBirth: "1990-04-02",
        city: "TAMPA",
        postal: "33602",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(flagged(randomFlorida), randomFlorida.cashierMessage).toEqual([]);
    expect(randomFlorida.checks.find((item) => item.id === "dl-encoding")).toBeUndefined();

    const legacyFlorida = encodingAlignedNumber("FL_LEGACY_PRE_2024_07_31", "FELLWORTH", "1990-04-02", "M", "D847291635184");
    const oldFlorida = verifyDocument({
      payload: license({
        iin: "636010",
        jurisdiction: "FL",
        documentNumber: legacyFlorida,
        issueDate: "2020-06-01",
        expirationDate: "2028-06-01",
        dateOfBirth: "1990-04-02",
        city: "TAMPA",
        postal: "33602",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(oldFlorida.checks.find((item) => item.id === "dl-encoding")?.status).toBe("pass");
    expect(oldFlorida.verdict).toBe("PASS");

    const washington = verifyDocument({
      payload: license({
        iin: "636045",
        jurisdiction: "WA",
        documentNumber: "DOE**JA8471K",
        issueDate: "2023-03-01",
        expirationDate: "2031-03-01",
        dateOfBirth: "1990-04-02",
        city: "SEATTLE",
        postal: "98101",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(flagged(washington), washington.cashierMessage).toEqual([]);

    for (const row of [
      { code: "IL", iin: "636035", rule: "IL_SOUNDEX_DOB" as const, city: "CHICAGO", postal: "60601" },
      { code: "WI", iin: "636031", rule: "WI_SOUNDEX_DOB" as const, city: "MADISON", postal: "53703" },
    ]) {
      const number = encodingAlignedNumber(row.rule, "FELLWORTH", "1990-04-02", "M", "D847291635184");
      const result = verifyDocument({
        payload: license({
          iin: row.iin,
          jurisdiction: row.code,
          documentNumber: number,
          issueDate: "2022-04-02",
          expirationDate: "2030-04-02",
          dateOfBirth: "1990-04-02",
          city: row.city,
          postal: row.postal,
        }),
        asOf: AS_OF,
        rules,
      });
      expect(result.checks.find((item) => item.id === "dl-encoding")?.status, row.code).toBe("pass");
      expect(result.verdict, row.code).toBe("PASS");
    }
  });

  it("treats senior, permanent, and military-extension expirations as unexpired", () => {
    for (const stamp of ["99999999", "00000000", "NEVER", "99/99/9999", "INDEF"]) {
      const result = verifyDocument({
        payload: license({
          iin: "636026",
          jurisdiction: "AZ",
          documentNumber: "D84729156",
          dateOfBirth: "1955-04-02",
          issueDate: "2020-04-02",
          expirationDate: "2070-04-02",
          extraElements: [["DBA", stamp]],
          city: "PHOENIX",
          postal: "85001",
        }),
        asOf: AS_OF,
        rules,
      });
      expect(result.verdict, `${stamp} ${result.cashierMessage}`).toBe("PASS");
      expect(result.expiration, stamp).toBe("valid");
      expect(result.checks.find((item) => item.id === "expiration")?.detail, stamp).toMatch(/does not expire/i);
      expect(result.checks.find((item) => item.id === "required-elements")?.status, stamp).toBe("pass");
      expect(result.age, stamp).toBe(71);
    }
  });

  it("accepts header, subfile, and date-order quirks on cards outside North Carolina", () => {
    const cards = [
      { iin: "636014", jurisdiction: "CA", documentNumber: "D8472913", prefix: "ZC", city: "SACRAMENTO", postal: "95814" },
      { iin: "636015", jurisdiction: "TX", documentNumber: "84729163", prefix: "ZT", city: "AUSTIN", postal: "78701" },
      { iin: "636001", jurisdiction: "NY", documentNumber: "159482736", prefix: "ZN", city: "ALBANY", postal: "12207" },
      { iin: "636010", jurisdiction: "FL", documentNumber: "K7M2Q9R4T8W1X", prefix: "ZF", city: "TAMPA", postal: "33602" },
    ];
    for (const card of cards) {
      const issued = card.jurisdiction === "FL" ? "2024-08-01" : "2022-04-02";
      const payload = license({
        ...card,
        dateOfBirth: "1990-04-02",
        issueDate: issued,
        expirationDate: "2030-04-02",
      });
      const shifted = verifyDocument({ payload: shorten(payload.replace(/\n/g, "\r")) + "\u0000\u0000", asOf: AS_OF, rules });
      expect(shifted.verdict, `${card.jurisdiction} ${shifted.cashierMessage}`).toBe("PASS");
      expect(shifted.summary.lastName).toBe("FELLWORTH");

      const compact = buildAamvaBarcode({
        iin: card.iin,
        version: 9,
        fileType: "ANSI",
        elements: [
          ["DCS", "FELLWORTH"],
          ["DCT", "JORDAN QUINN"],
          ["DAQ", card.documentNumber],
          ["DBB", "04021990"],
          ["DBA", "04022030"],
          ["DBD", issued === "2024-08-01" ? "08012024" : "04022022"],
          ["DAJ", card.jurisdiction],
          ["DCG", "USA"],
          ["DCF", "CF847291"],
          ["DBC", "1"],
        ],
        subfiles: undefined,
      });
      const named = verifyDocument({ payload: compact, asOf: AS_OF, rules });
      expect(named.summary.firstName, card.jurisdiction).toBe("JORDAN");
      expect(named.summary.middleName, card.jurisdiction).toBe("QUINN");
      expect(named.verdict, `${card.jurisdiction} compact ${named.cashierMessage}`).toBe("PASS");
    }

    const legacy = verifyDocument({
      payload: license({
        iin: "636014",
        jurisdiction: "CA",
        version: 1,
        documentNumber: "D8472913",
        dateOfBirth: "1990-04-02",
        issueDate: "2018-04-02",
        expirationDate: "2028-04-02",
        city: "SACRAMENTO",
        postal: "95814",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(legacy.summary.lastName).toBe("FELLWORTH");
    expect(legacy.summary.firstName).toBe("JORDAN");
    expect(legacy.aamvaVersion).toBe(1);
    expect(legacy.verdict, legacy.cashierMessage).toBe("PASS");

    const swapped = verifyDocument({
      payload: license({
        iin: "636014",
        jurisdiction: "CA",
        documentNumber: "D8472913",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2030-04-02",
        dateFormat: "CCYYMMDD",
        city: "SACRAMENTO",
        postal: "95814",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(swapped.checks.find((item) => item.id === "date-order")?.status).toBe("pass");
    expect(swapped.checks.find((item) => item.id === "date-order")?.detail).toMatch(/CCYYMMDD/);
    expect(swapped.summary.dateOfBirth).toBe("1990-04-02");
    expect(swapped.verdict, swapped.cashierMessage).toBe("PASS");

    const replacement = verifyDocument({
      payload: license({
        iin: "636001",
        jurisdiction: "NY",
        documentNumber: "159482736",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-05-01",
        expirationDate: "2030-05-01",
        extraElements: [["DDB", "05012024"]],
        city: "ALBANY",
        postal: "12207",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(replacement.checks.find((item) => item.id === "card-revision")?.detail).toMatch(/newer revision date/i);
    expect(replacement.verdict).toBe("PASS");

    const texas = buildAamvaBarcode({
      iin: "636015",
      subfiles: [
        {
          type: "DL",
          elements: [
            ["DCS", "FELLWORTH"], ["DAC", "JORDAN"], ["DAQ", "84729163"],
            ["DBB", "04021990"], ["DBA", "04022030"], ["DBD", "04022022"],
            ["DAJ", "TX"], ["DCG", "USA"], ["DCF", "TX847291"], ["DBC", "1"],
          ],
        },
        { type: "ZT", elements: [["ZZA", "CDS"]] },
        { type: "ZO", elements: [["ZZA", "EXTRA"]] },
      ],
    });
    const both = verifyDocument({ payload: texas, asOf: AS_OF, rules });
    expect(both.jurisdictionSubfileTypes).toEqual(["ZT", "ZO"]);
    expect(both.checks.find((item) => item.id === "subfile-prefix")?.status).toBe("pass");
    expect(both.verdict, both.cashierMessage).toBe("PASS");

    const puertoRico = verifyDocument({
      payload: license({
        iin: "604431",
        jurisdiction: "PUERTO RICO",
        documentNumber: "8472916",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2030-04-02",
        city: "SAN JUAN",
        postal: "00901",
      }),
      asOf: AS_OF,
      rules,
    });
    expect(puertoRico.checks.find((item) => item.id === "iin-jurisdiction")?.status).toBe("pass");
    expect(puertoRico.verdict, puertoRico.cashierMessage).toBe("PASS");
  });

  it("matches a Canadian bilingual front and a passport visual zone without flagging the barcode", () => {
    const ontario = verifyDocument({
      payload: license({
        iin: "636012",
        jurisdiction: "ON",
        country: "CAN",
        documentNumber: "A84721593840126",
        dateOfBirth: "1990-04-02",
        issueDate: "2022-04-02",
        expirationDate: "2030-04-02",
        city: "TORONTO",
        postal: "M5V2T6",
        extraElements: [["DAU", "170 CM"]],
      }),
      asOf: AS_OF,
      rules,
      frontText: ["PERMIS DE CONDUIRE", "NOM: FELLWORTH", "PRENOM: JORDAN", "NAISSANCE: 2 AVR 1990", "A84721593840126", "170 CM"].join("\n"),
    });
    expect(ontario.summary.height).toBe("170 CM");
    expect(ontario.checks.find((item) => item.id === "physical-descriptors")?.status).toBe("pass");
    expect(ontario.checks.find((item) => item.id === "front-dob")?.status).toBe("pass");
    expect(ontario.checks.find((item) => item.id === "front-last-name")?.status).toBe("pass");
    expect(ontario.verdict, ontario.cashierMessage).toBe("PASS");

    const passport = buildTd3({
      issuingState: "USA",
      nationality: "USA",
      lastName: "FELLWORTH",
      givenNames: "JORDAN",
      documentNumber: "847291035",
      dateOfBirth: "1990-04-02",
      expirationDate: "2030-04-02",
      sex: "M",
    });
    const visual = verifyDocument({
      payload: passport,
      asOf: AS_OF,
      rules,
      frontText: ["PASSPORT", "United States of America", "FELLWORTH", "JORDAN QUINN", "02 APR 1990", "847291035"].join("\n"),
    });
    expect(visual.verdict, visual.cashierMessage).toBe("PASS");
    expect(visual.checks.find((item) => item.id === "front-corroboration")?.status).toBe("pass");

    const military = verifyDocument({
      payload: buildDodPdf417({
        edipi: "8472910355",
        firstName: "JORDAN",
        lastName: "FELLWORTH",
        dateOfBirth: "1990-04-02",
        expirationDate: "2030-04-02",
        issueDate: "2022-04-02",
      }),
      asOf: AS_OF,
      rules,
      frontText: "JORDAN FELLWORTH\n04/02/1990\n8472910355",
    });
    expect(military.frontCaptureBlocked).toBe(true);
    expect(military.checks.some((item) => item.id.startsWith("front-"))).toBe(false);
    expect(military.verdict).toBe("PASS");
    expect(buildDodCode39({ edipi: "8472910355", branch: "F" })).toHaveLength(18);
  });

  it("accepts a back-only scan and still fails a real expiration problem", () => {
    const payload = license({
      iin: "636014",
      jurisdiction: "CA",
      documentNumber: "D8472913",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2030-04-02",
      city: "SACRAMENTO",
      postal: "95814",
    });
    const back = verifyDocument({ payload, asOf: AS_OF, rules, scanScope: "back" });
    expect(back.verdict, back.cashierMessage).toBe("PASS");
    expect(back.checks.find((item) => item.id === "back-only")?.status).toBe("pass");
    expect(back.checks.some((item) => item.id.startsWith("front-"))).toBe(false);
    expect(back.cashierMessage).toMatch(/Back of the ID only/);
    const full = verifyDocument({ payload, asOf: AS_OF, rules, scanScope: "full" });
    expect(full.checks.some((item) => item.id === "back-only")).toBe(false);
    const expired = verifyDocument({
      payload: license({
        iin: "636014",
        jurisdiction: "CA",
        documentNumber: "D8472913",
        dateOfBirth: "1990-04-02",
        issueDate: "2018-04-02",
        expirationDate: "2020-04-02",
        city: "SACRAMENTO",
        postal: "95814",
      }),
      asOf: AS_OF,
      rules,
      scanScope: "back",
    });
    expect(expired.verdict).toBe("FAIL");
    expect(expired.checks.find((item) => item.id === "expiration")?.status).toBe("fail");
    expect(expired.checks.find((item) => item.id === "back-only")?.status).toBe("pass");
    expect(expired.checks.some((item) => item.id.startsWith("front-"))).toBe(false);
  });
});
