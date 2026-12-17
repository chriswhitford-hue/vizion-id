export interface PixelImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface GuideBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CARD_RATIO = 1.586;
const EDGE_MIN = 26;
const TEXT_MIN = 18;
const STEADY_FRAMES = 2;

export const FRONT_HINT = {
  edges: "Align all 4 edges in frame",
  text: "Hold steady — focusing text",
  capture: "Capturing…",
} as const;

export function guideRect(width: number, height: number): GuideBox {
  let boxWidth = Math.round(width * (width >= height ? 0.72 : 0.86));
  let boxHeight = Math.round(boxWidth / CARD_RATIO);
  const maxHeight = Math.round(height * 0.78);
  if (boxHeight > maxHeight) {
    boxHeight = maxHeight;
    boxWidth = Math.round(boxHeight * CARD_RATIO);
  }
  boxWidth = Math.max(1, Math.min(width, boxWidth));
  boxHeight = Math.max(1, Math.min(height, boxHeight));
  return {
    x: Math.max(0, Math.round((width - boxWidth) / 2)),
    y: Math.max(0, Math.round((height - boxHeight) / 2)),
    width: boxWidth,
    height: boxHeight,
  };
}

export interface GuideDecision {
  tone: "grey" | "green";
  steady: number;
  brightness: number;
  sharpness: number;
  edges: boolean;
  textClear: boolean;
  still: boolean;
  hint: string;
}

function luminance(data: Uint8ClampedArray, index: number): number {
  return data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
}

function lumaAt(image: PixelImage, x: number, y: number): number {
  const cx = Math.max(0, Math.min(image.width - 1, x));
  const cy = Math.max(0, Math.min(image.height - 1, y));
  return luminance(image.data, (cy * image.width + cx) * 4);
}

type Side = "top" | "bottom" | "left" | "right";

function sideStrength(image: PixelImage, box: GuideBox, side: Side): number {
  const along = side === "top" || side === "bottom" ? box.width : box.height;
  const depth = side === "top" || side === "bottom" ? box.height : box.width;
  const reach = Math.max(3, Math.round(depth * 0.14));
  const gap = Math.max(2, Math.round(depth * 0.045));
  const samples = 20;
  let best = 0;
  for (let offset = 0; offset <= reach; offset += 1) {
    let sum = 0;
    for (let index = 0; index < samples; index += 1) {
      const at = Math.floor(((index + 0.5) * along) / samples);
      if (side === "top") {
        const y = box.y + offset;
        sum += Math.abs(lumaAt(image, box.x + at, y) - lumaAt(image, box.x + at, y + gap));
      } else if (side === "bottom") {
        const y = box.y + box.height - 1 - offset;
        sum += Math.abs(lumaAt(image, box.x + at, y) - lumaAt(image, box.x + at, y - gap));
      } else if (side === "left") {
        const x = box.x + offset;
        sum += Math.abs(lumaAt(image, x, box.y + at) - lumaAt(image, x + gap, box.y + at));
      } else {
        const x = box.x + box.width - 1 - offset;
        sum += Math.abs(lumaAt(image, x, box.y + at) - lumaAt(image, x - gap, box.y + at));
      }
    }
    best = Math.max(best, sum / samples);
  }
  return best;
}

function interiorScores(image: PixelImage, box: GuideBox): { brightness: number; sharpness: number } {
  const x0 = box.x + Math.round(box.width * 0.2);
  const x1 = box.x + box.width - Math.round(box.width * 0.2);
  const y0 = box.y + Math.round(box.height * 0.18);
  const y1 = box.y + box.height - Math.round(box.height * 0.18);
  const bands = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];
  let sum = 0;
  let count = 0;
  const height = Math.max(1, y1 - y0);
  const step = 2;
  for (let y = y0 + 1; y < y1 - 1; y += step) {
    const band = Math.min(3, Math.floor(((y - y0) / height) * 4));
    for (let x = x0 + 1; x < x1 - 1; x += step) {
      const center = lumaAt(image, x, y);
      const lap = Math.abs(4 * center - lumaAt(image, x - 1, y) - lumaAt(image, x + 1, y) - lumaAt(image, x, y - 1) - lumaAt(image, x, y + 1));
      bands[band] += lap;
      counts[band] += 1;
      sum += center;
      count += 1;
    }
  }
  const scores = bands.map((total, index) => (counts[index] ? total / counts[index] : 0)).sort((left, right) => right - left);
  return {
    brightness: count ? sum / count : 0,
    sharpness: ((scores[0] ?? 0) + (scores[1] ?? 0)) / 2,
  };
}

const COLS = 24;
const ROWS = 16;

export class GuideTracker {
  private sample: Uint8Array | null = null;
  private steadyCount = 0;

  reset(): void {
    this.sample = null;
    this.steadyCount = 0;
  }

  push(image: PixelImage): GuideDecision {
    const box = guideRect(image.width, image.height);
    const sides = (["top", "bottom", "left", "right"] as const).map((side) => sideStrength(image, box, side));
    const edges = sides.every((score) => score >= EDGE_MIN);
    const interior = interiorScores(image, box);
    const textClear = interior.sharpness >= TEXT_MIN && interior.brightness >= 48 && interior.brightness <= 235;
    const sample = new Uint8Array(COLS * ROWS);
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        const x = Math.min(image.width - 1, box.x + Math.floor(((col + 0.5) * box.width) / COLS));
        const y = Math.min(image.height - 1, box.y + Math.floor(((row + 0.5) * box.height) / ROWS));
        sample[row * COLS + col] = lumaAt(image, x, y);
      }
    }
    let motion = Number.POSITIVE_INFINITY;
    if (this.sample && this.sample.length === sample.length) {
      let diff = 0;
      for (let index = 0; index < sample.length; index += 1) diff += Math.abs(sample[index] - this.sample[index]);
      motion = diff / sample.length;
    }
    const still = this.sample === null || motion <= 8;
    const held = edges && textClear && still;
    this.sample = sample;
    this.steadyCount = held ? this.steadyCount + 1 : 0;
    const tone = this.steadyCount >= STEADY_FRAMES ? "green" : "grey";
    const hint = tone === "green" ? FRONT_HINT.capture : edges ? FRONT_HINT.text : FRONT_HINT.edges;
    return {
      tone,
      steady: this.steadyCount,
      brightness: interior.brightness,
      sharpness: interior.sharpness,
      edges,
      textClear,
      still,
      hint,
    };
  }
}
