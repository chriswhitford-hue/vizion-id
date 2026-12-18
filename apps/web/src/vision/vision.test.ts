import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildDodCode39, buildDodPdf417, buildStandardLicense, isMilitaryPayload } from "@cds/id-verify-core";
import { prepareZXingModule as prepareReader, readBarcodes, type ReaderOptions } from "zxing-wasm/reader";
import { prepareZXingModule as prepareWriter, writeBarcode, type BarcodeSymbol } from "zxing-wasm/writer";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { visionAssets } from "./assets.js";
import { chooseIdPayload, readBarcode, type BarcodeRead } from "./barcode.js";
import { cameraErrorMessage } from "./camera.js";
import { visionPathsAreLocal } from "./paths.js";
import { FRONT_CARD_MAX, FRONT_HINT, GuideTracker, cardSampleRect, guideRect, prepareFrontPixels, selectSharpestFrame, type PixelImage } from "./frame.js";
import { bytesToLatin1, discardPixels, extractMrz, extractScanText, looksLikeMilitary, payloadFromRead } from "./text.js";

function licenseCard(width: number, height: number, kind: "sharp" | "soft" | "washed", shift = 0): PixelImage {
  const box = guideRect(width, height);
  const paper = kind === "washed" ? 246 : 226;
  const ink = kind === "washed" ? 236 : kind === "soft" ? 198 : 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const localX = x - shift;
      const inside = localX >= box.x && localX < box.x + box.width && y >= box.y && y < box.y + box.height;
      const border = inside && (localX < box.x + 5 || localX >= box.x + box.width - 5 || y < box.y + 5 || y >= box.y + box.height - 5);
      const textBand = inside && y > box.y + box.height * 0.28 && y < box.y + box.height * 0.72 && localX > box.x + box.width * 0.24 && localX < box.x + box.width * 0.76;
      const glyph = kind === "soft" ? Math.floor((localX - box.x) / 7) % 2 === 0 : (localX - box.x) % 2 === 0;
      const value = !inside ? 72 : border ? 14 : textBand && glyph ? ink : paper;
      const index = (y * width + x) * 4;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
  }
  return { width, height, data };
}

function flattenEdge(image: PixelImage, side: "top" | "bottom"): PixelImage {
  const data = new Uint8ClampedArray(image.data);
  const box = guideRect(image.width, image.height);
  const depth = 28;
  for (let y = box.y; y < box.y + box.height; y += 1) {
    for (let x = box.x; x < box.x + box.width; x += 1) {
      const hit = side === "top" ? y < box.y + depth : y >= box.y + box.height - depth;
      if (!hit) continue;
      const index = (y * image.width + x) * 4;
      data[index] = 226;
      data[index + 1] = 226;
      data[index + 2] = 226;
    }
  }
  return { width: image.width, height: image.height, data };
}

function laserCard(width: number, height: number): PixelImage {
  const box = guideRect(width, height);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside = x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
      const stroke = inside
        && x > box.x + box.width * 0.3
        && x < box.x + box.width * 0.7
        && y > box.y + box.height * 0.3
        && y < box.y + box.height * 0.7
        && (x - box.x) % 4 === 0;
      const glare = inside && x < box.x + 48 && y < box.y + 48;
      const value = glare ? 255 : !inside ? 48 : stroke ? 202 : 224;
      const index = (y * width + x) * 4;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
  }
  return { width, height, data };
}

function neighborContrast(image: PixelImage): number {
  const x0 = Math.floor(image.width * 0.35);
  const x1 = Math.max(x0 + 2, Math.floor(image.width * 0.65));
  const y0 = Math.floor(image.height * 0.35);
  const y1 = Math.max(y0 + 2, Math.floor(image.height * 0.65));
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1 - 1; x += 1) {
      const left = image.data[(y * image.width + x) * 4] ?? 0;
      const right = image.data[(y * image.width + x + 1) * 4] ?? 0;
      sum += Math.abs(left - right);
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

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
    expect(extractMrz(`${line1}${line2}`)).toBe(`${line1}\n${line2}`);
    expect(extractMrz(`${"A".repeat(44)}\n${"B".repeat(44)}`)).toBeNull();
    expect(extractScanText(`${line1}\n${line2}`)).toBe(`${line1}\n${line2}`);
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

  it("turns green only when card edges and interior text are steady", () => {
    const box = guideRect(390, 844);
    expect(box.width / box.height).toBeGreaterThan(1.5);
    expect(box.width / box.height).toBeLessThan(1.7);
    const card = licenseCard(320, 180, "sharp");
    const tracker = new GuideTracker();
    const first = tracker.push(card);
    expect(first.edges).toBe(true);
    expect(first.textClear).toBe(true);
    expect(first.tone).toBe("grey");
    expect(first.hint).toBe(FRONT_HINT.text);
    const second = tracker.push(card);
    expect(second.steady).toBe(2);
    expect(second.tone).toBe("green");
    expect(second.hint).toBe(FRONT_HINT.capture);

    const blank = new GuideTracker().push(pixels(320, 180, () => 128));
    expect(blank.edges).toBe(false);
    expect(blank.hint).toBe(FRONT_HINT.edges);
    expect(blank.tone).toBe("grey");

    const stripes = new GuideTracker().push(pixels(320, 180, (x) => (x % 2 === 0 ? 24 : 220)));
    expect(stripes.edges).toBe(false);
    expect(stripes.hint).toBe(FRONT_HINT.edges);

    const soft = new GuideTracker().push(licenseCard(320, 180, "soft"));
    expect(soft.edges).toBe(true);
    expect(soft.textClear).toBe(false);
    expect(soft.hint).toBe(FRONT_HINT.text);
    expect(soft.tone).toBe("grey");

    const washed = new GuideTracker().push(licenseCard(320, 180, "washed"));
    expect(washed.textClear).toBe(false);
    expect(washed.glare).toBeGreaterThan(0.18);
    expect(washed.hint).toBe(FRONT_HINT.glare);
    expect(washed.tone).toBe("grey");

    const moving = new GuideTracker();
    moving.push(card);
    const shifted = licenseCard(320, 180, "sharp", 10);
    expect(moving.push(shifted).still).toBe(false);
    expect(moving.push(shifted).tone).toBe("grey");
  });

  it("locks the front guide with three edges and keeps a one-frame wobble from resetting", () => {
    const card = licenseCard(320, 180, "sharp");
    const covered = flattenEdge(card, "top");
    const tracker = new GuideTracker();
    const first = tracker.push(covered);
    expect(first.edges).toBe(true);
    expect(first.textClear).toBe(true);
    expect(first.steady).toBe(1);
    expect(first.tone).toBe("grey");
    const second = tracker.push(covered);
    expect(second.steady).toBe(2);
    expect(second.tone).toBe("green");
    expect(second.hint).toBe(FRONT_HINT.capture);

    const both = flattenEdge(flattenEdge(card, "top"), "bottom");
    expect(new GuideTracker().push(both).edges).toBe(false);

    const steady = new GuideTracker();
    steady.push(card);
    expect(steady.push(card).tone).toBe("green");
    const micro = steady.push(licenseCard(320, 180, "sharp", 4));
    expect(micro.still).toBe(true);
    expect(micro.steady).toBe(3);
    expect(micro.tone).toBe("green");

    const held = new GuideTracker();
    held.push(card);
    held.push(card);
    held.push(card);
    const spared = held.push(licenseCard(320, 180, "sharp", 10));
    expect(spared.still).toBe(false);
    expect(spared.steady).toBe(2);
    expect(spared.tone).toBe("green");

    const brief = new GuideTracker();
    brief.push(card);
    brief.push(card);
    const settled = licenseCard(320, 180, "sharp", 10);
    const lost = brief.push(settled);
    expect(lost.still).toBe(false);
    expect(lost.steady).toBe(1);
    expect(lost.tone).toBe("grey");
    const recovered = brief.push(settled);
    expect(recovered.still).toBe(true);
    expect(recovered.steady).toBe(2);
    expect(recovered.tone).toBe("green");
  });

  it("picks the sharpest frame from a short burst", () => {
    const sharp = licenseCard(320, 180, "sharp");
    const soft = licenseCard(320, 180, "soft");
    const blur = licenseCard(320, 180, "washed");
    expect(selectSharpestFrame([soft, blur, sharp])).toBe(sharp);
    expect(selectSharpestFrame([])).toBeNull();
  });

  it("lifts laser-engraved strokes when a specular highlight is in the corner", () => {
    const source = laserCard(640, 400);
    const before = neighborContrast(source);
    const prepared = prepareFrontPixels(source);
    const after = neighborContrast(prepared);
    expect(prepared.width).toBeLessThan(source.width);
    expect(prepared.width).toBeLessThanOrEqual(FRONT_CARD_MAX);
    expect(prepared.width).toBe(cardSampleRect(source.width, source.height).width);
    expect(after).toBeGreaterThan(before * 2);
    const box = guideRect(source.width, source.height);
    const crop = cardSampleRect(source.width, source.height);
    const glareIndex = ((box.y - crop.y + 8) * prepared.width + (box.x - crop.x + 8)) * 4;
    expect(prepared.data[glareIndex] ?? 0).toBeGreaterThan(180);
    const wide = pixels(2600, 90, (x, y) => (x % 4 === 0 && y > 24 && y < 66 ? 176 : 220));
    const capped = prepareFrontPixels(wide, { cropped: true });
    expect(capped.width).toBe(FRONT_CARD_MAX);
    expect(capped.height).toBeLessThan(wide.height);
    discardPixels(prepared.data);
    discardPixels(source.data);
    discardPixels(capped.data);
    discardPixels(wide.data);
  });

  it("keeps a finger on the border from blocking the lock or resetting steady", () => {
    const card = licenseCard(320, 180, "sharp");
    const grip = (start: number) => {
      const data = new Uint8ClampedArray(card.data);
      const box = guideRect(card.width, card.height);
      const x0 = box.x + Math.floor(box.width * start);
      const x1 = box.x + Math.floor(box.width * (start + 0.72));
      for (let y = box.y; y < box.y + 34; y += 1) {
        for (let x = x0; x < x1 && x < card.width; x += 1) {
          const index = (y * card.width + x) * 4;
          data[index] = 214;
          data[index + 1] = 156;
          data[index + 2] = 124;
        }
      }
      return { width: card.width, height: card.height, data };
    };
    const tracker = new GuideTracker();
    const first = tracker.push(grip(0));
    expect(first.edges).toBe(true);
    expect(first.textClear).toBe(true);
    const second = tracker.push(grip(0));
    expect(second.tone).toBe("green");
    const moved = tracker.push(grip(0.12));
    expect(moved.still).toBe(true);
    expect(moved.steady).toBeGreaterThanOrEqual(2);
    expect(moved.tone).toBe("green");
    discardPixels(card.data);
  });

  it("ignores a small specular highlight and prefers a clean frame over a sharp glared one", () => {
    const card = licenseCard(320, 180, "sharp");
    const box = guideRect(card.width, card.height);
    const speck = new Uint8ClampedArray(card.data);
    for (let y = box.y + 40; y < box.y + 58; y += 1) {
      for (let x = box.x + 40; x < box.x + 58; x += 1) {
        const index = (y * card.width + x) * 4;
        speck[index] = 255;
        speck[index + 1] = 255;
        speck[index + 2] = 255;
      }
    }
    const tracker = new GuideTracker();
    const frame = { width: card.width, height: card.height, data: speck };
    expect(tracker.push(frame).glare).toBeLessThanOrEqual(0.18);
    expect(tracker.push(frame).tone).toBe("green");
    expect(tracker.push(frame).hint).toBe(FRONT_HINT.capture);

    const blown = new Uint8ClampedArray(card.data);
    const mid = box.x + Math.floor(box.width / 2);
    for (let y = box.y; y < box.y + box.height; y += 1) {
      for (let x = mid; x < box.x + box.width; x += 1) {
        const index = (y * card.width + x) * 4;
        blown[index] = 255;
        blown[index + 1] = 255;
        blown[index + 2] = 255;
      }
    }
    expect(selectSharpestFrame([
      { width: card.width, height: card.height, data: blown },
      card,
    ])).toBe(card);
    discardPixels(card.data);
    discardPixels(speck);
    discardPixels(blown);
  });

  it("locks a vertical under-21 card held upright in a portrait frame", () => {
    const width = 180;
    const height = 320;
    const ratio = 1 / 1.586;
    let boxWidth = Math.round(width * 0.86);
    let boxHeight = Math.round(boxWidth / ratio);
    const maxHeight = Math.round(height * 0.78);
    if (boxHeight > maxHeight) {
      boxHeight = maxHeight;
      boxWidth = Math.round(boxHeight * ratio);
    }
    const box = {
      x: Math.round((width - boxWidth) / 2),
      y: Math.round((height - boxHeight) / 2),
      width: boxWidth,
      height: boxHeight,
    };
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inside = x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
        const border = inside && (x < box.x + 5 || x >= box.x + box.width - 5 || y < box.y + 5 || y >= box.y + box.height - 5);
        const text = inside && x > box.x + box.width * 0.22 && x < box.x + box.width * 0.78 && y > box.y + box.height * 0.3 && y < box.y + box.height * 0.7 && (y - box.y) % 2 === 0;
        const value = !inside ? 72 : border ? 14 : text ? 16 : 226;
        const index = (y * width + x) * 4;
        data[index] = value;
        data[index + 1] = value;
        data[index + 2] = value;
        data[index + 3] = 255;
      }
    }
    const tracker = new GuideTracker();
    const frame = { width, height, data };
    expect(tracker.push(frame).edges).toBe(true);
    expect(tracker.push(frame).tone).toBe("green");
    discardPixels(data);
  });

  it("keeps laser text readable beside a rainbow hologram", () => {
    const width = 320;
    const height = 180;
    const box = guideRect(width, height);
    const data = new Uint8ClampedArray(width * height * 4);
    const strokeX = box.x + 96;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inside = x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
        const rainbow = inside && x >= box.x + 28 && x < box.x + 68;
        const stroke = inside && x === strokeX && y > box.y + 16 && y < box.y + box.height - 16;
        const index = (y * width + x) * 4;
        if (!inside) {
          data[index] = 60;
          data[index + 1] = 60;
          data[index + 2] = 60;
        } else if (stroke) {
          data[index] = 28;
          data[index + 1] = 28;
          data[index + 2] = 28;
        } else if (rainbow) {
          const hue = (y * 19) % 220;
          data[index] = 255;
          data[index + 1] = hue;
          data[index + 2] = 220 - Math.floor(hue / 2);
        } else {
          data[index] = 198;
          data[index + 1] = 198;
          data[index + 2] = 198;
        }
        data[index + 3] = 255;
      }
    }
    const source = { width, height, data };
    const prepared = prepareFrontPixels(source);
    const crop = cardSampleRect(width, height);
    const sample = (x: number, y: number) => prepared.data[((y - crop.y) * prepared.width + (x - crop.x)) * 4] ?? 0;
    const midY = box.y + Math.floor(box.height / 2);
    expect(sample(strokeX, midY)).toBeLessThan(sample(strokeX + 14, midY) - 30);
    expect(sample(box.x + 48, midY)).toBeGreaterThan(170);
    discardPixels(data);
    discardPixels(prepared.data);
  });

  it("ignores secondary inventory barcodes from any state", () => {
    const pdf = "@\n\x1e\rANSI 636015080002DL00410200ZT00000024\nDAQ84729163\n";
    for (const inventory of ["NC", "NY", "VA", "TX", "CA", "FL", "PA", "OH", "GA"]) {
      expect(chooseIdPayload([
        { isValid: true, format: "Code128", text: `${inventory}004812345678` },
        { isValid: true, format: "Code39", text: `AUDIT${inventory}9988776655` },
        { isValid: true, format: "PDF417", text: pdf },
      ])).toContain("84729163");
      expect(chooseIdPayload([{ isValid: true, format: "Code128", text: `${inventory}004812345678` }])).toBeNull();
      expect(chooseIdPayload([{ isValid: true, format: "Code39", text: `AUDIT${inventory}9988776655` }])).toBeNull();
    }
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

  it("keeps scanning when a frame only has a DMV inventory barcode", async () => {
    const aamva = "@\n\x1e\rANSI 636004080002DL00410288ZC03190024\nDAQ506918473\nDBB04021990";
    const dod = buildDodCode39({ edipi: "8472910355", branch: "F" });
    const dodPdf = buildDodPdf417({
      edipi: "8472910355",
      firstName: "JANE",
      lastName: "SAMPLE",
      dateOfBirth: "1990-04-02",
      expirationDate: "2030-04-02",
      issueDate: "2022-04-02",
      branch: "F",
    });
    expect(dod).toHaveLength(18);
    expect(isMilitaryPayload(dod)).toBe(true);
    expect(dodPdf.length === 88 || dodPdf.length === 89).toBe(true);

    const formats: string[][] = [];
    const both = await readBarcode(new Blob(["both"]), async (_input, options) => {
      formats.push([...(options.formats ?? [])]);
      return [
        { isValid: true, format: "Code128", text: "004812345678" },
        { isValid: true, format: "Code39", text: "AUDIT998877665544" },
        { isValid: true, format: "PDF417", text: aamva },
      ];
    });
    expect(both).toContain("506918473");
    expect(both).toContain("ANSI ");
    expect(both).not.toContain("004812345678");
    expect(formats[0]).toContain("PDF417");
    expect(formats[0]).toContain("Code39");
    expect(formats[0]).not.toContain("Code128");

    expect(await readBarcode(new Blob(["inventory"]), async () => [{ isValid: true, format: "Code128", text: "004812345678" }])).toBeNull();
    expect(await readBarcode(new Blob(["audit"]), async () => [{ isValid: true, format: "Code39", text: "AUDIT998877665544" }])).toBeNull();
    expect(await readBarcode(new Blob(["random-pdf"]), async () => [{ isValid: true, format: "PDF417", text: "HELLO INVENTORY 004812345678" }])).toBeNull();
    expect(await readBarcode(new Blob(["qr"]), async () => [{ isValid: true, format: "QRCode", text: "https://ncdot.gov/realid" }])).toBeNull();
    expect(await readBarcode(new Blob(["cac"]), async () => [{ isValid: true, format: "Code39", text: dod }])).toBe(dod);
    expect(await readBarcode(new Blob(["dod-pdf"]), async () => [
      { isValid: true, format: "Code39", text: "INV123456789012345" },
      { isValid: true, format: "PDF417", text: dodPdf },
    ])).toBe(dodPdf);
    const ine = "MEXINE\nCIC:847291035";
    expect(await readBarcode(new Blob(["ine"]), async () => [{ isValid: true, format: "QRCode", text: ine }])).toBe(ine);
    expect(chooseIdPayload([{ isValid: true, format: "DataMatrix", text: "STOCK-441290" }])).toBeNull();
    expect(chooseIdPayload([
      { isValid: true, format: "Code128", text: "004812345678" },
      { isValid: true, format: "PDF417", bytes: new TextEncoder().encode(aamva) },
    ])).toContain("DAQ506918473");
  });

  it("reads the PDF417 from the card crop when the full frame only has an inventory barcode", async () => {
    class GuideImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    }
    const previous = globalThis.ImageData;
    globalThis.ImageData = GuideImageData as unknown as typeof ImageData;
    try {
      const aamva = "@\nANSI 636004080002DL\nDAQ506918473\nDBB04021990";
      const full = new globalThis.ImageData(640, 360);
      const widths: number[] = [];
      const passes: ReaderOptions[] = [];
      const found = await readBarcode(full, async (input, options) => {
        widths.push((input as ImageData).width);
        passes.push(options);
        if (options.formats?.length === 1 && options.formats[0] === "PDF417") {
          return [{ isValid: true, format: "PDF417", text: aamva }];
        }
        return [{ isValid: true, format: "Code128", text: "004812345678" }, { isValid: true, format: "Code39", text: "NCINV009988776" }];
      });
      expect(found).toContain("506918473");
      expect(widths[0]).toBe(640);
      expect(widths[1]).toBeLessThan(640);
      expect(widths[1]).toBeGreaterThan(32);
      expect(passes[1]?.formats).toEqual(["PDF417"]);
      expect(passes[1]?.tryDownscale).toBe(false);
    } finally {
      if (previous) globalThis.ImageData = previous;
      else delete (globalThis as { ImageData?: typeof ImageData }).ImageData;
    }
  });

  it("ignores the back-of-card disclaimer and other non-MRZ print", () => {
    const disclaimer = [
      "This card is the property of the State of North Carolina.",
      "NOT FOR FEDERAL IDENTIFICATION",
      "If found, drop in any mailbox. Return postage guaranteed.",
      "INVENTORY 004812345678",
      "This document follows AAMVA guidelines and is not a barcode.",
      "DCS SAMPLE",
    ].join("\n");
    expect(extractScanText(disclaimer)).toBeNull();
    expect(extractScanText(`${"A".repeat(44)}\n${"B".repeat(44)}`)).toBeNull();
    expect(extractScanText("Document DAQ 506918473 is printed on the card")).toBeNull();
    expect(extractScanText("@\nANSI 636004080002DL\nDAQ506918473\nDBB04021990")).toContain("DAQ506918473");
    expect(extractScanText("DAQ506918473\nDBB04021990")).toContain("DBB");
    expect(extractScanText("USMIL\nEDIPI: 8472910355")).toContain("USMIL");
    expect(extractScanText("MEXINE\nCIC:847291035")).toContain("MEXINE");
  });

  it("picks the PDF417 out of a real frame that also contains a 1D inventory barcode", async () => {
    await prepareWriter({ overrides: { wasmBinary: wasmBinary("writer") }, fireImmediately: true });
    await prepareReader({ overrides: { wasmBinary: wasmBinary("reader") }, fireImmediately: true });
    const license = buildStandardLicense({
      iin: "636004",
      jurisdiction: "NC",
      documentNumber: "506918473",
      dateOfBirth: "1990-04-02",
      issueDate: "2022-04-02",
      expirationDate: "2030-04-02",
    });
    const inventory = "004812345678";
    const audit = "AUDIT998877";
    const dod = buildDodCode39({ edipi: "8472910355", branch: "F" });
    const pdf = await writeBarcode(license, { format: "PDF417", scale: 2, addQuietZones: true });
    const code128 = await writeBarcode(inventory, { format: "Code128", scale: 3, addQuietZones: true });
    const code39 = await writeBarcode(audit, { format: "Code39", scale: 3, addQuietZones: true });
    const cac = await writeBarcode(dod, { format: "Code39", scale: 3, addQuietZones: true });
    expect(pdf.error).toBe("");
    expect(code128.error).toBe("");
    expect(code39.error).toBe("");
    expect(cac.error).toBe("");

    const options: ReaderOptions = {
      formats: ["PDF417", "QRCode", "DataMatrix", "Aztec", "Code128", "Code39"],
      tryHarder: true,
      tryRotate: true,
      textMode: "Plain",
      characterSet: "ISO8859_1",
      maxNumberOfSymbols: 4,
    };
    const mixed = await readBarcodes(pixmap([code128.symbol, pdf.symbol]), options);
    expect(mixed.some((item) => item.isValid && item.format === "Code128")).toBe(true);
    expect(mixed.some((item) => item.isValid && item.format === "PDF417")).toBe(true);
    const chosen = chooseIdPayload(mixed);
    expect(chosen).toContain("506918473");
    expect(chosen).not.toContain(inventory);

    const only128 = await readBarcodes(pixmap([code128.symbol]), options);
    expect(only128.some((item) => item.isValid && item.text.includes(inventory))).toBe(true);
    expect(chooseIdPayload(only128)).toBeNull();

    const only39 = await readBarcodes(pixmap([code39.symbol]), options);
    expect(only39.some((item) => item.isValid && item.format === "Code39")).toBe(true);
    expect(chooseIdPayload(only39)).toBeNull();

    const onlyCac = await readBarcodes(pixmap([cac.symbol]), { ...options, formats: ["Code39"] });
    expect(chooseIdPayload(onlyCac)).toBe(dod);

    const code128First: BarcodeRead[] = [
      { isValid: true, format: "Code128", text: inventory },
      ...mixed.filter((item) => item.format === "PDF417"),
    ];
    expect(chooseIdPayload(code128First)).toContain("506918473");
  }, 30000);
});

function pixmap(symbols: BarcodeSymbol[]): ImageData {
  const gap = 72;
  const margin = 64;
  const width = Math.max(...symbols.map((symbol) => symbol.width)) + margin * 2;
  const height = symbols.reduce((sum, symbol) => sum + symbol.height, 0) + gap * Math.max(0, symbols.length - 1) + margin * 2;
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);
  let top = margin;
  for (const symbol of symbols) {
    if (symbol.data.length !== symbol.width * symbol.height) {
      throw new Error(`Expected a one-channel symbol, got ${symbol.data.length} bytes for ${symbol.width}x${symbol.height}`);
    }
    const x0 = Math.floor((width - symbol.width) / 2);
    for (let y = 0; y < symbol.height; y += 1) {
      for (let x = 0; x < symbol.width; x += 1) {
        const value = symbol.data[y * symbol.width + x];
        const index = ((top + y) * width + x0 + x) * 4;
        data[index] = value;
        data[index + 1] = value;
        data[index + 2] = value;
        data[index + 3] = 255;
      }
    }
    top += symbol.height + gap;
  }
  return { width, height, data } as ImageData;
}
