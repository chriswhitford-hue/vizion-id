import { verifyDocument } from "@cds/id-verify-core";
import { describe, expect, it } from "vitest";
import { buildScenarios } from "./samples.js";

describe("synthetic scans", () => {
  const asOf = "2026-12-17";
  for (const scenario of buildScenarios(asOf)) {
    it(`${scenario.id} is ${scenario.expect}`, () => {
      const result = verifyDocument({
        payload: scenario.payload,
        asOf,
        front: scenario.front,
        frontText: scenario.frontText,
        documentHint: scenario.hint,
      });
      expect(result.verdict, result.checks.filter((item) => item.status !== "pass").map((item) => `${item.id}: ${item.detail}`).join(" | ")).toBe(scenario.expect);
      if (scenario.expectCheck) {
        expect(result.checks.find((item) => item.id === scenario.expectCheck?.id)?.status).toBe(scenario.expectCheck.status);
      }
      if (scenario.blocksFrontPhoto) {
        expect(result.frontCaptureBlocked).toBe(true);
        expect(result.checks.find((item) => item.id === "military-front-block")?.detail).toMatch(/18 U\.S\.C\. § 701/);
      }
    });
  }
});
