export interface LocalOcrEngine {
  id: string;
  recognize(pixels: Uint8ClampedArray, width: number, height: number): Promise<string> | string;
}

let engine: LocalOcrEngine | null = null;

export function registerLocalOcr(next: LocalOcrEngine | null): void {
  engine = next;
}

export function getLocalOcr(): LocalOcrEngine | null {
  return engine;
}

export async function extractFrontFromImage(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<{ text: string; engineId: string | null }> {
  if (!engine) return { text: "", engineId: null };
  const active = engine;
  const text = await active.recognize(pixels, width, height);
  return { text, engineId: active.id };
}
