import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export interface VisionAsset {
  urlPath: string;
  file: string;
  type: string;
}

/** Files copied from node_modules at dev and build time. They are not committed. */
export const visionAssets: VisionAsset[] = [
  {
    urlPath: "/vision/zxing_reader.wasm",
    file: path.join(repoRoot, "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm"),
    type: "application/wasm",
  },
  {
    urlPath: "/vision/worker.min.js",
    file: path.join(repoRoot, "node_modules/tesseract.js/dist/worker.min.js"),
    type: "text/javascript; charset=utf-8",
  },
  {
    urlPath: "/vision/tesseract-core-lstm.wasm.js",
    file: path.join(repoRoot, "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js"),
    type: "text/javascript; charset=utf-8",
  },
  {
    urlPath: "/vision/eng.traineddata.gz",
    file: path.join(repoRoot, "node_modules/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz"),
    type: "application/octet-stream",
  },
];
