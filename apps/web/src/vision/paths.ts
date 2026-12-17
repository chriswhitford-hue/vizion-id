/** Same-origin vision assets. These must never point at a CDN. */
export const VISION = {
  zxing: "/vision/zxing_reader.wasm",
  worker: "/vision/worker.min.js",
  core: "/vision/tesseract-core-lstm.wasm.js",
  lang: "/vision",
} as const;

export function visionPathsAreLocal(paths: Record<string, string> = VISION): boolean {
  return Object.values(paths).every((value) => value.startsWith("/vision") && !value.includes("://") && !value.toLowerCase().includes("jsdelivr"));
}
