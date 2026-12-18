import { isIdBarcodePayload, readBarcode } from "./barcode.js";
import { prepareFrontPixels, type PixelImage } from "./frame.js";
import { downscaleImageData, frontImageFromBlob, imageDataFromBlob } from "./image.js";
import { recognizeText } from "./ocr.js";
import { discardPixels, extractScanText } from "./text.js";

export function frontOcrImage(image: PixelImage, options?: { cropped?: boolean }): ImageData {
  const prepared = prepareFrontPixels(image, options);
  const canvas = document.createElement("canvas");
  canvas.width = prepared.width;
  canvas.height = prepared.height;
  const context = canvas.getContext("2d");
  const output = context?.createImageData(prepared.width, prepared.height) ?? new ImageData(prepared.width, prepared.height);
  output.data.set(prepared.data);
  discardPixels(prepared.data);
  canvas.width = 0;
  canvas.height = 0;
  return output;
}

export async function decodeBackBlob(blob: Blob, options?: { barcodeOnly?: boolean }): Promise<string | null> {
  const full = await imageDataFromBlob(blob, 3200);
  try {
    const direct = await readBarcode(full);
    if (isIdBarcodePayload(direct)) return direct;
    if (Math.max(full.width, full.height) > 1800) {
      const smaller = downscaleImageData(full, 1600);
      try {
        const again = await readBarcode(smaller);
        if (isIdBarcodePayload(again)) return again;
      } finally {
        if (smaller !== full) discardPixels(smaller.data);
      }
    }
    if (options?.barcodeOnly) return null;
    const text = await recognizeText(full);
    return extractScanText(text);
  } finally {
    discardPixels(full.data);
  }
}

export async function readFrontBlob(blob: Blob): Promise<string> {
  const image = await frontImageFromBlob(blob);
  try {
    const prepared = frontOcrImage(image, { cropped: true });
    try {
      return (await recognizeText(prepared)).trim();
    } finally {
      discardPixels(prepared.data);
    }
  } finally {
    discardPixels(image.data);
  }
}
