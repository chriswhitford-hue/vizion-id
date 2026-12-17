import { registerLocalOcr } from "@cds/id-verify-core";
import Tesseract from "tesseract.js";
import { VISION } from "./paths.js";

type OcrWorker = Awaited<ReturnType<typeof Tesseract.createWorker>>;

let workerPromise: Promise<OcrWorker> | null = null;
let registered = false;

export function loadOcrWorker(): Promise<OcrWorker> {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker("eng", Tesseract.OEM.LSTM_ONLY, {
      workerPath: VISION.worker,
      corePath: VISION.core,
      langPath: VISION.lang,
      gzip: true,
      cacheMethod: "none",
      workerBlobURL: true,
      legacyCore: false,
      legacyLang: false,
    }).catch((error: unknown) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

export async function recognizeText(image: ImageData): Promise<string> {
  const worker = await loadOcrWorker();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context?.putImageData(image, 0, 0);
  try {
    const result = await worker.recognize(canvas, {}, { text: true, blocks: false, hocr: false, tsv: false, box: false, pdf: false });
    return result.data.text ?? "";
  } finally {
    context?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function ensureLocalOcr(): void {
  if (registered) return;
  registered = true;
  registerLocalOcr({
    id: "tesseract-local",
    async recognize(pixels, width, height) {
      const copy = new Uint8ClampedArray(pixels);
      try {
        return await recognizeText(new ImageData(copy, width, height));
      } finally {
        copy.fill(0);
      }
    },
  });
}
