import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MobileScan } from "./MobileScan.js";
import { outcomeAfterBack } from "./scanMode.js";

describe("mobile scan choices", () => {
  it("shows Scan Full ID and Scan Back of ID above Take photo", () => {
    const html = renderToStaticMarkup(createElement(MobileScan, {
      frontBlocked: false,
      busy: false,
      onVerify: () => undefined,
    }));
    const fullAt = html.indexOf('data-testid="scan-full"');
    const backAt = html.indexOf('data-testid="scan-back-only"');
    const photoAt = html.indexOf('data-testid="back-photo"');
    expect(html).toContain("Scan Full ID");
    expect(html).toContain("Scan Back of ID");
    expect(html).toContain("Take photo");
    expect(html).toContain('data-testid="scan-split"');
    expect(fullAt).toBeGreaterThan(-1);
    expect(backAt).toBeGreaterThan(fullAt);
    expect(photoAt).toBeGreaterThan(backAt);
    expect(html).toContain(">1 · Back<");
    expect(html).toContain(">2 · Front<");
    const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    expect(css).toContain("grid-template-columns: 1fr 1fr");
    expect(css).toMatch(/\.scan-split \.camera-go[\s\S]*min-height:\s*56px/);
  });

  it("runs the full flow after the back and finishes a back-only scan without a front step", () => {
    expect(outcomeAfterBack("full", false)).toEqual({ step: "front", scope: "full", promptFront: true });
    expect(outcomeAfterBack("back", false)).toEqual({ step: "done", scope: "back", promptFront: false });
    expect(outcomeAfterBack("full", true)).toMatchObject({ step: "done", promptFront: false });
    expect(outcomeAfterBack("back", true)).toMatchObject({ step: "done", scope: "back", promptFront: false });
  });
});
