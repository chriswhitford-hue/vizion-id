import { isMilitaryPayload } from "@cds/id-verify-core";
import { prepareZXingModule, readBarcodes, type ReaderOptions } from "zxing-wasm/reader";
import { guideRect } from "./frame.js";
import { VISION } from "./paths.js";
import { extractMrz, payloadFromRead } from "./text.js";

const readerOptions: ReaderOptions = {
  formats: ["PDF417", "QRCode", "DataMatrix", "Aztec", "Code39"],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  textMode: "Plain",
  characterSet: "ISO8859_1",
  maxNumberOfSymbols: 4,
};

const pdf417Options: ReaderOptions = {
  formats: ["PDF417"],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: false,
  textMode: "Plain",
  characterSet: "ISO8859_1",
  maxNumberOfSymbols: 2,
};

const MATRIX_FORMATS = new Set(["QRCode", "DataMatrix", "Aztec", "MicroQRCode"]);

export interface BarcodeRead {
  isValid?: boolean;
  format?: string;
  symbology?: string;
  text?: string;
  bytes?: Uint8Array;
}

export type BarcodeDecoder = (
  input: Blob | ImageData | Uint8Array,
  options: ReaderOptions,
) => Promise<readonly BarcodeRead[]>;

let ready: Promise<unknown> | null = null;

export function prepareBarcodeReader(): Promise<unknown> {
  if (!ready) {
    ready = prepareZXingModule({
      overrides: {
        locateFile: (file, prefix) => (file.endsWith(".wasm") ? VISION.zxing : `${prefix}${file}`),
      },
      fireImmediately: true,
    }).catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

function trimmed(payload: string): string {
  return payload.replace(/^\uFEFF/, "").trim();
}

function looksLikeAamva(payload: string): boolean {
  return payload.includes("ANSI ") || payload.includes("AAMVA") || payload.includes("DAQ") || payload.includes("DBB");
}

function looksLikeDodPdf417(payload: string): boolean {
  const text = trimmed(payload);
  if ((text.length !== 88 && text.length !== 89) || (text[0] !== "1" && text[0] !== "N")) return false;
  return isMilitaryPayload(text);
}

function acceptedPdf417(payload: string): boolean {
  if (looksLikeAamva(payload) || looksLikeDodPdf417(payload)) return true;
  const text = trimmed(payload);
  if (!text || /https?:\/\//i.test(text) || text.includes("://")) return false;
  if (text.startsWith("MEXINE") || text.startsWith("USMIL") || text.startsWith("MIL^")) return true;
  return extractMrz(text) != null;
}

function acceptedMatrix(payload: string): boolean {
  const text = trimmed(payload);
  if (!text || /https?:\/\//i.test(text) || text.includes("://")) return false;
  if (text.includes("ANSI ") || text.includes("AAMVA") || (text.includes("DAQ") && text.includes("DBB"))) return true;
  if (text.includes("MEXINE") || text.startsWith("USMIL") || text.startsWith("MIL^")) return true;
  return extractMrz(text) != null;
}

function dodCode39(payload: string): string | null {
  const text = trimmed(payload).replace(/\s/g, "").toUpperCase();
  if (text.length === 18 && text.startsWith("1") && isMilitaryPayload(text)) return text;
  return null;
}

function isCode39(format: string): boolean {
  return format === "Code39" || format === "Code39Ext";
}

export function chooseIdPayload(results: readonly BarcodeRead[]): string | null {
  const hits: { format: string; payload: string }[] = [];
  for (const item of results) {
    if (item.isValid === false) continue;
    if (!item.bytes?.length && !item.text) continue;
    const payload = payloadFromRead(item);
    if (!payload.replace(/\s/g, "")) continue;
    const rawFormat = item.format || (isCode39(item.symbology ?? "") ? "Code39" : "");
    const format = isCode39(rawFormat) ? "Code39" : rawFormat;
    hits.push({ format, payload });
  }
  const pdf417 = hits.find((hit) => hit.format === "PDF417" && acceptedPdf417(hit.payload));
  if (pdf417) return pdf417.payload;
  const matrix = hits.find((hit) => MATRIX_FORMATS.has(hit.format) && acceptedMatrix(hit.payload));
  if (matrix) return matrix.payload;
  for (const hit of hits) {
    if (hit.format !== "Code39") continue;
    const dod = dodCode39(hit.payload);
    if (dod) return dod;
  }
  return null;
}

export function isIdBarcodePayload(payload: string | null): payload is string {
  if (!payload?.replace(/\s/g, "")) return false;
  return chooseIdPayload([
    { isValid: true, format: "PDF417", text: payload },
    { isValid: true, format: "QRCode", text: payload },
    { isValid: true, format: "DataMatrix", text: payload },
    { isValid: true, format: "Aztec", text: payload },
    { isValid: true, format: "Code39", text: payload },
  ]) != null;
}

function cropToGuide(input: Blob | ImageData | Uint8Array): ImageData | null {
  const ImageDataCtor = globalThis.ImageData;
  if (typeof ImageDataCtor !== "function" || !(input instanceof ImageDataCtor)) return null;
  const box = guideRect(input.width, input.height);
  const width = Math.min(box.width, input.width - box.x);
  const height = Math.min(box.height, input.height - box.y);
  if (width < 32 || height < 32) return null;
  if (width >= input.width - 2 && height >= input.height - 2) return null;
  const cropped = new ImageDataCtor(width, height);
  for (let y = 0; y < height; y += 1) {
    const from = ((box.y + y) * input.width + box.x) * 4;
    cropped.data.set(input.data.subarray(from, from + width * 4), y * width * 4);
  }
  return cropped;
}

export async function readBarcode(input: Blob | ImageData | Uint8Array, decode: BarcodeDecoder = readBarcodes): Promise<string | null> {
  if (decode === readBarcodes) await prepareBarcodeReader();
  const chosen = chooseIdPayload(await decode(input, readerOptions));
  if (chosen) return chosen;
  const cropped = cropToGuide(input);
  if (!cropped) return null;
  return chooseIdPayload(await decode(cropped, pdf417Options));
}
