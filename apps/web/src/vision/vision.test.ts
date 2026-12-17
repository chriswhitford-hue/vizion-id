import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildStandardLicense } from "@cds/id-verify-core";
import { prepareZXingModule as prepareReader, readBarcodes } from "zxing-wasm/reader";
import { prepareZXingModule as prepareWriter, writeBarcode } from "zxing-wasm/writer";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { visionAssets } from "./assets.js";
import { cameraErrorMessage } from "./camera.js";
import { visionPathsAreLocal } from "./paths.js";
import { GuideTracker, guideRect, type PixelImage } from "./frame.js";
import { bytesToLatin1, discardPixels, extractMrz, looksLikeMilitary, payloadFromRead } from "./text.js";

function pixels(width: number, height: number, pixel: (x: number, y: number) => number): PixelImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = pixel(x, y);
      const index = (y * width + x) * 4;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
  }
  return { width, height, data };
}

function wasmBinary(kind: "reader" | "writer"): ArrayBuffer {
  const buffer = readFileSync(fileURLToPath(new URL(`../../../../node_modules/zxing-wasm/dist/${kind}/zxing_${kind}.wasm`, import.meta.url)));
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

describe("on-device vision helpers", () => {
  it("keeps decoder assets on this origin", () => {
    expect(visionPathsAreLocal()).toBe(true);
    for (const asset of visionAssets) {
      expect(asset.urlPath.startsWith("/vision/")).toBe(true);
      expect(asset.urlPath.includes("://")).toBe(false);
      expect(existsSync(asset.file)).toBe(true);
    }
  });

  it("explains camera permission and HTTPS failures", () => {
    expect(cameraErrorMessage({ name: "NotAllowedError" })).toMatch(/Settings/);
    expect(cameraErrorMessage({ name: "NotFoundError" })).toMatch(/Take Photo/);
    expect(cameraErrorMessage({ name: "SecurityError" })).toMatch(/HTTPS/);
    expect(cameraErrorMessage({ name: "NotReadableError" })).toMatch(/another app/);
  });

  it("pulls an MRZ out of OCR text and spots a military barcode", () => {
    const line1 = "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<";
    const line2 = "L898902C36UTO7408122F1204159ZE184226B<<<<<10";
    expect(extractMrz(`noise\n${line1}\n${line2}\n`)).toBe(`${line1}\n${line2}`);
    expect(looksLikeMilitary("USMIL\nEDIPI: 8472910355")).toBe(true);
    expect(looksLikeMilitary("MIL^8472910355")).toBe(true);
    expect(looksLikeMilitary("@\nANSI ")).toBe(false);
  });

  it("preserves AAMVA control bytes from the decoder", () => {
    const bytes = Uint8Array.from([0x40, 0x0a, 0x1e, 0x0d, 0x41]);
    expect(bytesToLatin1(bytes)).toBe("@\n\x1e\rA");
    expect(payloadFromRead({ text: "ANSI lost", bytes })).toBe("@\n\x1e\rA");
    const pixels = new Uint8Array([1, 2, 3]);
    discardPixels(pixels);
    expect(Array.from(pixels)).toEqual([0, 0, 0]);
  });

  it("keeps the guide grey until a sharp card is steady", () => {
    const box = guideRect(390, 844);
    expect(box.width / box.height).toBeGreaterThan(1.5);
    expect(box.width / box.height).toBeLessThan(1.7);
    const sharp = pixels(320, 180, (x) => (x % 2 === 0 ? 24 : 220));
    const tracker = new GuideTracker();
    expect(tracker.push(sharp).tone).toBe("grey");
    expect(tracker.push(sharp).tone).toBe("grey");
    expect(tracker.push(sharp).steady).toBe(2);
    expect(tracker.push(sharp).tone).toBe("green");
    const blank = new GuideTracker();
    expect(blank.push(pixels(320, 180, () => 128)).tone).toBe("grey");
    expect(blank.push(pixels(320, 180, () => 12)).presence).toBeLessThan(5);
    expect(blank.push(pixels(320, 180, () => 250)).tone).toBe("grey");
    const moving = new GuideTracker();
    moving.push(sharp);
    const shifted = pixels(320, 180, (x) => (x % 2 === 0 ? 220 : 24));
    expect(moving.push(shifted).still).toBe(false);
    expect(moving.push(shifted).tone).toBe("grey");
  });

  it("round-trips a PDF417 barcode without BarcodeDetector", async () => {
    const payload = buildStandardLicense({
      iin: "636004",
      jurisdiction: "NC",
      documentNumber: "506918473",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2030-04-02",
    });
    await prepareWriter({ overrides: { wasmBinary: wasmBinary("writer") }, fireImmediately: true });
    await prepareReader({ overrides: { wasmBinary: wasmBinary("reader") }, fireImmediately: true });
    const written = await writeBarcode(payload, { format: "PDF417", scale: 3, addQuietZones: true });
    expect(written.error).toBe("");
    expect(written.image).toBeTruthy();
    const results = await readBarcodes(written.image!, {
      formats: ["PDF417"],
      tryHarder: true,
      textMode: "Plain",
      characterSet: "ISO8859_1",
    });
    const hit = results.find((item) => item.isValid);
    expect(hit).toBeTruthy();
    const decoded = payloadFromRead(hit!);
    expect(decoded).toContain("506918473");
    expect(decoded).toContain("ANSI");
    expect(decoded.includes("\x1e") || decoded.includes("@")).toBe(true);
  }, 30000);
});
