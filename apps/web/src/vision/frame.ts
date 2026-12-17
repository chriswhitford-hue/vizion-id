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
  presence: number;
  still: boolean;
}

function luminance(data: Uint8ClampedArray, index: number): number {
  return data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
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
    const sample = new Uint8Array(COLS * ROWS);
    let sum = 0;
    let sumSq = 0;
    let grad = 0;
    let gradCount = 0;
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        const x = Math.min(image.width - 1, box.x + Math.floor(((col + 0.5) * box.width) / COLS));
        const y = Math.min(image.height - 1, box.y + Math.floor(((row + 0.5) * box.height) / ROWS));
        const value = luminance(image.data, (y * image.width + x) * 4);
        sample[row * COLS + col] = value;
        sum += value;
        sumSq += value * value;
        if (col + 1 < COLS) {
          const x2 = Math.min(image.width - 1, box.x + Math.floor(((col + 1.5) * box.width) / COLS));
          grad += Math.abs(value - luminance(image.data, (y * image.width + x2) * 4));
          gradCount += 1;
        }
        if (row + 1 < ROWS) {
          const y2 = Math.min(image.height - 1, box.y + Math.floor(((row + 1.5) * box.height) / ROWS));
          grad += Math.abs(value - luminance(image.data, (y2 * image.width + x) * 4));
          gradCount += 1;
        }
      }
    }
    const count = COLS * ROWS;
    const brightness = sum / count;
    const presence = Math.sqrt(Math.max(0, sumSq / count - brightness * brightness));
    const sharpness = gradCount ? grad / gradCount : 0;
    let motion = Number.POSITIVE_INFINITY;
    if (this.sample && this.sample.length === sample.length) {
      let diff = 0;
      for (let index = 0; index < sample.length; index += 1) diff += Math.abs(sample[index] - this.sample[index]);
      motion = diff / sample.length;
    }
    const still = motion <= 6;
    const aligned = brightness >= 45 && brightness <= 210 && sharpness >= 12 && presence >= 18 && still;
    this.sample = sample;
    this.steadyCount = aligned ? this.steadyCount + 1 : 0;
    return {
      tone: this.steadyCount >= 3 ? "green" : "grey",
      steady: this.steadyCount,
      brightness,
      sharpness,
      presence,
      still,
    };
  }
}
