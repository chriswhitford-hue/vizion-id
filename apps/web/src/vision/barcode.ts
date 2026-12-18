import { prepareZXingModule, readBarcodes, type ReaderOptions } from "zxing-wasm/reader";
import { VISION } from "./paths.js";
import { payloadFromRead } from "./text.js";

const readerOptions: ReaderOptions = {
  formats: ["PDF417", "QRCode", "DataMatrix", "Aztec", "Code128", "Code39"],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  textMode: "Plain",
  characterSet: "ISO8859_1",
  maxNumberOfSymbols: 3,
};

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

export async function readBarcode(input: Blob | ImageData | Uint8Array): Promise<string | null> {
  await prepareBarcodeReader();
  const results = await readBarcodes(input, readerOptions);
  const hit = results.find((item) => item.isValid && (item.bytes?.length || item.text));
  if (!hit) return null;
  const payload = payloadFromRead(hit);
  return payload.replace(/\s/g, "") ? payload : null;
}
