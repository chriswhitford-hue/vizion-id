import {
  buildIneBarcode,
  buildMilitaryBarcode,
  buildStandardLicense,
  encodingAlignedNumber,
  buildTd1,
  buildTd2,
  buildTd3,
  shiftIso,
  todayIso,
  withImpossibleSubfileOffset,
  type DocumentHint,
  type FrontFields,
  type StandardLicenseInput,
} from "@cds/id-verify-core";

export interface Scenario {
  id: string;
  group: string;
  label: string;
  hint: DocumentHint;
  payload: string;
  frontText?: string;
  front?: FrontFields;
  blocksFrontPhoto: boolean;
  expect: "PASS" | "REVIEW" | "FAIL";
  expectCheck?: { id: string; status: "pass" | "warn" | "fail" };
}

function license(asOf: string, partial: Partial<StandardLicenseInput> & Pick<StandardLicenseInput, "iin" | "jurisdiction" | "documentNumber">) {
  return buildStandardLicense({
    firstName: "JORDAN",
    middleName: "QUINN",
    lastName: "FELLWORTH",
    sex: "M",
    heightInches: 70,
    eyeColor: "BRO",
    street: "418 OAK ST",
    city: "RALEIGH",
    postal: "27601",
    country: "USA",
    dateOfBirth: shiftIso(asOf, { years: -36 }),
    issueDate: shiftIso(asOf, { years: -4 }),
    expirationDate: shiftIso(asOf, { years: 4 }),
    ...partial,
  });
}

function monthName(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[month - 1]} ${day}, ${year}`;
}

function slash(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${month}/${day}/${year}`;
}

export function buildScenarios(asOf = todayIso()): Scenario[] {
  const dob = shiftIso(asOf, { years: -36 });
  const issue = shiftIso(asOf, { years: -4 });
  const exp = shiftIso(asOf, { years: 4 });
  const underage = shiftIso(asOf, { years: -19 });
  const older = shiftIso(asOf, { years: -32 });
  const nc = license(asOf, { iin: "636004", jurisdiction: "NC", documentNumber: "506918473", dateOfBirth: dob, issueDate: issue, expirationDate: exp });
  const tamperedPassport = buildTd3({
    issuingState: "USA",
    nationality: "USA",
    lastName: "FELLWORTH",
    givenNames: "JORDAN",
    documentNumber: "847291035",
    dateOfBirth: dob,
    expirationDate: exp,
    sex: "M",
  });
  const passportLines = tamperedPassport.split("\n");
  const flipped = passportLines[1][9] === "0" ? "1" : "0";
  const badMrz = `${passportLines[0]}\n${passportLines[1].slice(0, 9)}${flipped}${passportLines[1].slice(10)}`;

  const base = (id: string, group: string, label: string, payload: string, expect: Scenario["expect"], extra: Partial<Scenario> = {}): Scenario => ({
    id,
    group,
    label,
    hint: "auto",
    payload,
    blocksFrontPhoto: false,
    expect,
    ...extra,
  });

  return [
    base("nc-valid", "Valid licenses", "North Carolina 21+", nc, "PASS"),
    base("ca-valid", "Valid licenses", "California", license(asOf, { iin: "636014", jurisdiction: "CA", documentNumber: "D8472913", city: "SACRAMENTO", postal: "95814" }), "PASS"),
    base("tx-valid", "Valid licenses", "Texas", license(asOf, { iin: "636015", jurisdiction: "TX", documentNumber: "84729163", city: "AUSTIN", postal: "78701" }), "PASS"),
    base("ny-valid", "Valid licenses", "New York", license(asOf, { iin: "636001", jurisdiction: "NY", documentNumber: "159482736", city: "ALBANY", postal: "12207" }), "PASS"),
    base("fl-valid", "Valid licenses", "Florida", license(asOf, { iin: "636010", jurisdiction: "FL", documentNumber: encodingAlignedNumber("FL_LEGACY_PRE_2024_07_31", "FELLWORTH", dob, "M", "D847291635184"), city: "TALLAHASSEE", postal: "32301" }), "PASS"),
    base("bc-valid", "Valid licenses", "British Columbia", license(asOf, { iin: "636028", jurisdiction: "BC", country: "CAN", documentNumber: "8472916", city: "VICTORIA", postal: "V8W1P6" }), "PASS"),
    base("us-passport", "Passports and other IDs", "U.S. passport TD3", buildTd3({ issuingState: "USA", nationality: "USA", lastName: "FELLWORTH", givenNames: "JORDAN QUINN", documentNumber: "847291035", dateOfBirth: dob, expirationDate: exp, sex: "M" }), "PASS", { hint: "mrz" }),
    base("ca-passport", "Passports and other IDs", "Canada passport TD3", buildTd3({ issuingState: "CAN", nationality: "CAN", lastName: "FELLWORTH", givenNames: "JORDAN", documentNumber: "AB847291", dateOfBirth: dob, expirationDate: exp, sex: "F" }), "PASS", { hint: "mrz" }),
    base("mx-passport", "Passports and other IDs", "Mexico passport TD3", buildTd3({ issuingState: "MEX", nationality: "MEX", lastName: "GARCIA", givenNames: "JUANA", documentNumber: "G84729103", dateOfBirth: dob, expirationDate: exp, sex: "F" }), "PASS", { hint: "mrz" }),
    base("us-passport-card", "Passports and other IDs", "U.S. passport card TD1", buildTd1({ issuingState: "USA", nationality: "USA", lastName: "FELLWORTH", givenNames: "JORDAN", documentNumber: "C84729103", dateOfBirth: dob, expirationDate: exp, sex: "M", documentCode: "IP" }), "PASS", { hint: "mrz" }),
    base("td2", "Passports and other IDs", "TD2 travel document", buildTd2({ issuingState: "USA", nationality: "USA", lastName: "FELLWORTH", givenNames: "JORDAN", documentNumber: "T84729103", dateOfBirth: dob, expirationDate: exp, sex: "M" }), "PASS", { hint: "mrz" }),
    base("military", "Passports and other IDs", "U.S. military ID", buildMilitaryBarcode({ edipi: "8472910355", firstName: "JORDAN", lastName: "FELLWORTH", middleName: "QUINN", dateOfBirth: dob, expirationDate: exp, issueDate: issue, branch: "NAVY" }), "PASS", { hint: "military", blocksFrontPhoto: true }),
    base("ine", "Passports and other IDs", "Mexico INE", buildIneBarcode({ cic: "847291035", firstName: "JUANA", lastName: "GARCIA", dateOfBirth: dob, expirationDate: exp, sex: "H", address: "CALLE REFORMA 18" }), "PASS", { hint: "mexico" }),
    base("matricula", "Passports and other IDs", "Matrícula consular", buildTd1({ issuingState: "MEX", nationality: "MEX", lastName: "GARCIA", givenNames: "JUANA", documentNumber: "847291035", dateOfBirth: dob, expirationDate: exp, sex: "F", documentCode: "I<" }), "PASS", { hint: "mrz" }),
    base("underage", "Policy", "Under 21", license(asOf, { iin: "636004", jurisdiction: "NC", documentNumber: "506918473", dateOfBirth: underage }), "FAIL", { expectCheck: { id: "age-threshold", status: "fail" } }),
    base("expired", "Policy", "Expired Texas license", license(asOf, { iin: "636015", jurisdiction: "TX", documentNumber: "84729163", city: "AUSTIN", postal: "78701", issueDate: shiftIso(asOf, { years: -5 }), expirationDate: shiftIso(asOf, { days: -20 }) }), "FAIL", { expectCheck: { id: "expiration", status: "fail" } }),
    base("bad-iin", "Counterfeit review", "California IIN on a Texas card", license(asOf, { iin: "636014", jurisdiction: "TX", documentNumber: "D8472913", city: "AUSTIN", postal: "78701" }), "REVIEW", { expectCheck: { id: "iin-jurisdiction", status: "warn" } }),
    base("bad-format", "Counterfeit review", "North Carolina number format", license(asOf, { iin: "636004", jurisdiction: "NC", documentNumber: "NC5069184" }), "FAIL", { expectCheck: { id: "document-number-format", status: "fail" } }),
    base("bad-mrz", "Counterfeit review", "Passport check digit", badMrz, "FAIL", { hint: "mrz", expectCheck: { id: "mrz-check-digits", status: "fail" } }),
    base("bad-version", "Counterfeit review", "AAMVA version 10 issued before it existed", license(asOf, { iin: "636004", jurisdiction: "NC", documentNumber: "506918473", version: 10, issueDate: "2010-06-01", expirationDate: "2016-06-01", dateOfBirth: shiftIso(asOf, { years: -40 }) }), "FAIL", { expectCheck: { id: "aamva-version", status: "fail" } }),
    base("bad-subfile", "Counterfeit review", "Impossible subfile offset", withImpossibleSubfileOffset(nc), "FAIL", { expectCheck: { id: "subfile-integrity", status: "fail" } }),
    base("front-match", "Front of card", "Front matches back", nc, "PASS", {
      frontText: [
        "LAST: Fellworth",
        "FIRST: Jordan",
        "MIDDLE: Q",
        `DOB: ${monthName(dob)}`,
        `EXP: ${slash(exp)}`,
        `ISS: ${slash(issue)}`,
        "DL: 506918473",
        "STATE: North Carolina",
        "ADDRESS: 418 Oak Street, Raleigh, NC 27601",
        "SEX: Male",
        "HEIGHT: 5-10",
        "EYES: Brown",
      ].join("\n"),
      expectCheck: { id: "front-last-name", status: "pass" },
    }),
    base("front-mismatch", "Front of card", "Front DOB and name altered", license(asOf, { iin: "636004", jurisdiction: "NC", documentNumber: "506918473", dateOfBirth: underage }), "FAIL", {
      front: { firstName: "Jordan", lastName: "HARPER", dateOfBirth: older, documentNumber: "847291635", jurisdiction: "NC" },
      expectCheck: { id: "front-dob", status: "fail" },
    }),
    base("front-ocr", "Front of card", "OCR look-alike number", nc, "REVIEW", {
      frontText: ["LAST: Fellworth", "FIRST: Jordan", "DL: 5O6918473", `DOB: ${slash(dob)}`, "ADDRESS: 900 Oak Street, Raleigh, NC 27601"].join("\n"),
      expectCheck: { id: "front-document-number", status: "warn" },
    }),
  ];
}
