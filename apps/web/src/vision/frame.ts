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
const EDGE_PRESENT = 18;
const EDGE_AVERAGE = 16;
const TEXT_MIN = 15;
const STEADY_FRAMES = 2;
const MOTION_MAX = 14;
const GLARE_MAX = 0.18;
const TILE_COLS = 8;
const TILE_ROWS = 6;
const CONTRAST_GAIN = 4;

export const FRONT_CARD_MAX = 2400;

export const FRONT_HINT = {
  edges: "Align all 4 edges in frame",
  text: "Hold steady — focusing text",
  glare: "Tilt card slightly to reduce glare",
  capture: "Capturing…",
} as const;

function guideForRatio(width: number, height: number, ratio: number): GuideBox {
  let boxWidth = Math.round(width * (width >= height ? 0.72 : 0.86));
  let boxHeight = Math.round(boxWidth / ratio);
  const maxHeight = Math.round(height * 0.78);
  if (boxHeight > maxHeight) {
    boxHeight = maxHeight;
    boxWidth = Math.round(boxHeight * ratio);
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

export function guideRect(width: number, height: number): GuideBox {
  return guideForRatio(width, height, CARD_RATIO);
}

export function cardSampleRect(width: number, height: number): GuideBox {
  const box = guideRect(width, height);
  const marginX = Math.round(box.width * 0.04);
  const marginY = Math.round(box.height * 0.04);
  const x = Math.max(0, box.x - marginX);
  const y = Math.max(0, box.y - marginY);
  const right = Math.min(width, box.x + box.width + marginX);
  const bottom = Math.min(height, box.y + box.height + marginY);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

export interface GuideDecision {
  tone: "grey" | "green";
  steady: number;
  brightness: number;
  sharpness: number;
  edges: boolean;
  textClear: boolean;
  still: boolean;
  glare: number;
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

function isSkinPixel(image: PixelImage, x: number, y: number): boolean {
  const cx = Math.max(0, Math.min(image.width - 1, x));
  const cy = Math.max(0, Math.min(image.height - 1, y));
  const index = (cy * image.width + cx) * 4;
  const r = image.data[index] ?? 0;
  const g = image.data[index + 1] ?? 0;
  const b = image.data[index + 2] ?? 0;
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  return r > 95 && g > 40 && b > 20 && r > g && r > b && r - g > 12 && max - min > 15;
}

function edgePair(image: PixelImage, box: GuideBox, side: Side, at: number, offset: number, gap: number): [number, number, number, number] {
  if (side === "top") {
    const y = box.y + offset;
    return [box.x + at, y, box.x + at, y + gap];
  }
  if (side === "bottom") {
    const y = box.y + box.height - 1 - offset;
    return [box.x + at, y, box.x + at, y - gap];
  }
  if (side === "left") {
    const x = box.x + offset;
    return [x, box.y + at, x + gap, box.y + at];
  }
  const x = box.x + box.width - 1 - offset;
  return [x, box.y + at, x - gap, box.y + at];
}

function sideStrength(image: PixelImage, box: GuideBox, side: Side): number {
  const along = side === "top" || side === "bottom" ? box.width : box.height;
  const depth = side === "top" || side === "bottom" ? box.height : box.width;
  const reach = Math.max(3, Math.round(depth * 0.14));
  const gap = Math.max(2, Math.round(depth * 0.045));
  const segments = 4;
  const samples = 6;
  const scores: number[] = [];
  for (let segment = 0; segment < segments; segment += 1) {
    let best = 0;
    for (let offset = 0; offset <= reach; offset += 1) {
      let sum = 0;
      let count = 0;
      for (let index = 0; index < samples; index += 1) {
        const at = Math.floor(((segment + (index + 0.5) / samples) * along) / segments);
        const [x0, y0, x1, y1] = edgePair(image, box, side, at, offset, gap);
        if (isSkinPixel(image, x0, y0) && isSkinPixel(image, x1, y1)) continue;
        sum += Math.abs(lumaAt(image, x0, y0) - lumaAt(image, x1, y1));
        count += 1;
      }
      if (count) best = Math.max(best, sum / count);
    }
    scores.push(best);
  }
  scores.sort((left, right) => right - left);
  const keep = Math.max(1, Math.ceil(scores.length / 2));
  let total = 0;
  for (let index = 0; index < keep; index += 1) total += scores[index] ?? 0;
  return total / keep;
}

function edgeSummary(image: PixelImage, box: GuideBox): { count: number; average: number } {
  const sides = (["top", "bottom", "left", "right"] as const).map((side) => sideStrength(image, box, side));
  const average = sides.reduce((sum, score) => sum + score, 0) / sides.length;
  return { count: sides.filter((score) => score >= EDGE_PRESENT).length, average };
}

function chooseGuide(image: PixelImage): GuideBox {
  const landscape = guideRect(image.width, image.height);
  if (image.width >= image.height) return landscape;
  const portrait = guideForRatio(image.width, image.height, 1 / CARD_RATIO);
  const land = edgeSummary(image, landscape);
  const port = edgeSummary(image, portrait);
  if (port.count > land.count || (port.count === land.count && port.average > land.average + 4)) return portrait;
  return landscape;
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

export function interiorSharpness(image: PixelImage): number {
  return interiorScores(image, guideRect(image.width, image.height)).sharpness;
}

export function selectSharpestFrame<T extends PixelImage>(frames: readonly T[]): T | null {
  let best: T | null = null;
  let bestScore = -1;
  for (const frame of frames) {
    const box = chooseGuide(frame);
    const sharpness = interiorScores(frame, box).sharpness;
    const glare = glareRatio(frame, box);
    const weight = glare <= 0.08 ? 1 : 1 - Math.min(0.9, glare);
    const score = sharpness * weight;
    if (score > bestScore) {
      best = frame;
      bestScore = score;
    }
  }
  return best;
}

const COLS = 24;
const ROWS = 16;

export function glareRatio(image: PixelImage, box: GuideBox): number {
  const insetX = Math.round(box.width * 0.18);
  const insetY = Math.round(box.height * 0.18);
  const x0 = box.x + insetX;
  const y0 = box.y + insetY;
  const x1 = Math.max(x0 + 1, box.x + box.width - insetX);
  const y1 = Math.max(y0 + 1, box.y + box.height - insetY);
  let hot = 0;
  let count = 0;
  const step = 4;
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      count += 1;
      if (lumaAt(image, x, y) > 245) hot += 1;
    }
  }
  return count ? hot / count : 0;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value;
}

function sheenLuma(r: number, g: number, b: number): number {
  const y = (r * 77 + g * 150 + b * 29) >> 8;
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  if (max === 0 || y < 165) return y;
  const sat = (max - min) / max;
  if (sat < 0.22) return y;
  return clampByte(y + (((255 - y) * sat) | 0));
}

function scaleGray(image: PixelImage, bounds: GuideBox, maxWidth: number): { width: number; height: number; gray: Uint8Array } {
  const scale = Math.min(1, maxWidth / bounds.width);
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  const gray = new Uint8Array(width * height);
  if (bounds.x === 0 && bounds.y === 0 && bounds.width === image.width && bounds.height === image.height && width === image.width && height === image.height) {
    const src = image.data;
    const count = width * height;
    for (let pixel = 0, index = 0; pixel < count; pixel += 1, index += 4) {
      gray[pixel] = sheenLuma(src[index] ?? 0, src[index + 1] ?? 0, src[index + 2] ?? 0);
    }
    return { width, height, gray };
  }
  const src = image.data;
  const sourceWidth = image.width;
  for (let y = 0; y < height; y += 1) {
    const sy = bounds.y + ((y + 0.5) * bounds.height) / height - 0.5;
    const y0 = Math.max(0, Math.min(image.height - 1, Math.floor(sy)));
    const y1 = Math.min(image.height - 1, y0 + 1);
    const wy = sy <= y0 ? 0 : Math.min(1, sy - y0);
    const row0 = y0 * sourceWidth;
    const row1 = y1 * sourceWidth;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const sx = bounds.x + ((x + 0.5) * bounds.width) / width - 0.5;
      const x0 = Math.max(0, Math.min(sourceWidth - 1, Math.floor(sx)));
      const x1 = Math.min(sourceWidth - 1, x0 + 1);
      const wx = sx <= x0 ? 0 : Math.min(1, sx - x0);
      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;
      const l00 = sheenLuma(src[i00] ?? 0, src[i00 + 1] ?? 0, src[i00 + 2] ?? 0);
      const l10 = sheenLuma(src[i10] ?? 0, src[i10 + 1] ?? 0, src[i10 + 2] ?? 0);
      const l01 = sheenLuma(src[i01] ?? 0, src[i01 + 1] ?? 0, src[i01 + 2] ?? 0);
      const l11 = sheenLuma(src[i11] ?? 0, src[i11 + 1] ?? 0, src[i11 + 2] ?? 0);
      const top = l00 * (1 - wx) + l10 * wx;
      const bottom = l01 * (1 - wx) + l11 * wx;
      gray[row + x] = clampByte(Math.round(top * (1 - wy) + bottom * wy));
    }
  }
  return { width, height, gray };
}

function percentile(hist: Uint32Array, count: number, fraction: number): number {
  if (count <= 0) return 0;
  const target = Math.min(count - 1, Math.max(0, Math.floor(fraction * (count - 1))));
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += hist[value] ?? 0;
    if (seen > target) return value;
  }
  return 255;
}

function localContrast(gray: Uint8Array, width: number, height: number): Uint8Array {
  const lo = new Float32Array(TILE_COLS * TILE_ROWS);
  const hi = new Float32Array(TILE_COLS * TILE_ROWS);
  const hist = new Uint32Array(256);
  for (let ty = 0; ty < TILE_ROWS; ty += 1) {
    const y0 = Math.floor((ty * height) / TILE_ROWS);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / TILE_ROWS));
    for (let tx = 0; tx < TILE_COLS; tx += 1) {
      const x0 = Math.floor((tx * width) / TILE_COLS);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / TILE_COLS));
      hist.fill(0);
      let count = 0;
      for (let y = y0; y < y1 && y < height; y += 2) {
        const row = y * width;
        for (let x = x0; x < x1 && x < width; x += 2) {
          const value = gray[row + x] ?? 0;
          if (value >= 250) continue;
          hist[value] += 1;
          count += 1;
        }
      }
      const tile = ty * TILE_COLS + tx;
      if (count === 0) {
        lo[tile] = 0;
        hi[tile] = 255;
        continue;
      }
      const p2 = percentile(hist, count, 0.02);
      const p98 = percentile(hist, count, 0.98);
      let low = p2;
      let high = Math.max(p98, p2 + 1);
      const minSpan = 255 / CONTRAST_GAIN;
      if (high - low < minSpan) {
        const mid = (low + high) / 2;
        low = mid - minSpan / 2;
        high = mid + minSpan / 2;
      }
      lo[tile] = low;
      hi[tile] = high;
    }
  }
  const luts = new Uint8Array(TILE_COLS * TILE_ROWS * 256);
  for (let tile = 0; tile < lo.length; tile += 1) {
    const low = lo[tile];
    const span = Math.max(1, hi[tile] - low);
    const scale = 255 / span;
    const base = tile * 256;
    for (let value = 0; value < 256; value += 1) {
      let stretched = (value - low) * scale;
      if (stretched < 0) stretched = 0;
      else if (stretched > 255) stretched = 255;
      luts[base + value] = stretched + 0.5 | 0;
    }
  }
  const out = new Uint8Array(gray.length);
  const x0s = new Uint16Array(width);
  const x1s = new Uint16Array(width);
  const wxs = new Float32Array(width);
  const invTileW = TILE_COLS / width;
  for (let x = 0; x < width; x += 1) {
    const gx = (x + 0.5) * invTileW - 0.5;
    const x0 = gx <= 0 ? 0 : gx >= TILE_COLS - 1 ? TILE_COLS - 1 : gx | 0;
    const x1 = x0 < TILE_COLS - 1 ? x0 + 1 : x0;
    x0s[x] = x0 * 256;
    x1s[x] = x1 * 256;
    wxs[x] = x0 === x1 ? 0 : gx - x0;
  }
  const invTileH = TILE_ROWS / height;
  for (let y = 0; y < height; y += 1) {
    const gy = (y + 0.5) * invTileH - 0.5;
    const y0 = gy <= 0 ? 0 : gy >= TILE_ROWS - 1 ? TILE_ROWS - 1 : gy | 0;
    const y1 = y0 < TILE_ROWS - 1 ? y0 + 1 : y0;
    const wy = y0 === y1 ? 0 : gy - y0;
    const row0 = y0 * TILE_COLS * 256;
    const row1 = y1 * TILE_COLS * 256;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const value = gray[row + x];
      const wx = wxs[x];
      const topLeft = luts[row0 + x0s[x] + value];
      const topRight = luts[row0 + x1s[x] + value];
      const bottomLeft = luts[row1 + x0s[x] + value];
      const bottomRight = luts[row1 + x1s[x] + value];
      const top = topLeft + (topRight - topLeft) * wx;
      const bottom = bottomLeft + (bottomRight - bottomLeft) * wx;
      out[row + x] = (top + (bottom - top) * wy + 0.5) | 0;
    }
  }
  return out;
}

function sharpened(center: number, blurred: number, amount: number, limit: number): number {
  let delta = center - blurred;
  if (delta > limit) delta = limit;
  else if (delta < -limit) delta = -limit;
  let value = center + amount * delta;
  if (value < 0) value = 0;
  else if (value > 255) value = 255;
  return value + 0.5 | 0;
}

function writeSharpened(
  src: Uint8Array,
  width: number,
  height: number,
  radius: number,
  amount: number,
  limit: number,
  grayOut: Uint8Array | null,
  rgba: Uint8ClampedArray | null,
): void {
  const norm = radius * 2 + 1;
  const inv = 1 / norm;
  const horizontal = new Uint8Array(src.length);
  const last = width - 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let offset = -radius; offset <= radius; offset += 1) {
      const sample = offset < 0 ? 0 : offset > last ? last : offset;
      sum += src[row + sample];
    }
    horizontal[row] = (sum * inv + 0.5) | 0;
    const middle = width - radius;
    for (let x = 1; x <= radius && x < width; x += 1) {
      sum -= src[row];
      const add = x + radius;
      sum += src[row + (add > last ? last : add)];
      horizontal[row + x] = (sum * inv + 0.5) | 0;
    }
    for (let x = radius + 1; x < middle; x += 1) {
      sum += src[row + x + radius] - src[row + x - radius - 1];
      horizontal[row + x] = (sum * inv + 0.5) | 0;
    }
    for (let x = Math.max(middle, radius + 1); x < width; x += 1) {
      const remove = x - radius - 1;
      sum -= src[row + (remove < 0 ? 0 : remove)];
      sum += src[row + last];
      horizontal[row + x] = (sum * inv + 0.5) | 0;
    }
  }
  const acc = new Float64Array(width);
  for (let offset = -radius; offset <= radius; offset += 1) {
    const row = (offset < 0 ? 0 : offset >= height ? height - 1 : offset) * width;
    for (let x = 0; x < width; x += 1) acc[x] += horizontal[row + x];
  }
  const paintGray = (y: number): void => {
    const row = y * width;
    const out = grayOut;
    if (!out) return;
    for (let x = 0; x < width; x += 1) out[row + x] = sharpened(src[row + x], acc[x] * inv, amount, limit);
  };
  const paintRgba = (y: number): void => {
    const row = y * width;
    const out = rgba;
    if (!out) return;
    for (let x = 0; x < width; x += 1) {
      const byte = sharpened(src[row + x], acc[x] * inv, amount, limit);
      const offset = (row + x) * 4;
      out[offset] = byte;
      out[offset + 1] = byte;
      out[offset + 2] = byte;
      out[offset + 3] = 255;
    }
  };
  const paint = grayOut ? paintGray : paintRgba;
  paint(0);
  const lastRow = height - 1;
  const middleRow = height - radius;
  for (let y = 1; y <= radius && y < height; y += 1) {
    const add = y + radius;
    const addRow = (add > lastRow ? lastRow : add) * width;
    for (let x = 0; x < width; x += 1) acc[x] += horizontal[addRow + x] - horizontal[x];
    paint(y);
  }
  for (let y = radius + 1; y < middleRow; y += 1) {
    const addRow = (y + radius) * width;
    const removeRow = (y - radius - 1) * width;
    for (let x = 0; x < width; x += 1) acc[x] += horizontal[addRow + x] - horizontal[removeRow + x];
    paint(y);
  }
  for (let y = Math.max(middleRow, radius + 1); y < height; y += 1) {
    const remove = y - radius - 1;
    const removeRow = (remove < 0 ? 0 : remove) * width;
    const addRow = lastRow * width;
    for (let x = 0; x < width; x += 1) acc[x] += horizontal[addRow + x] - horizontal[removeRow + x];
    paint(y);
  }
  horizontal.fill(0);
  acc.fill(0);
}

function expandedGuide(image: PixelImage, box: GuideBox): GuideBox {
  const marginX = Math.round(box.width * 0.04);
  const marginY = Math.round(box.height * 0.04);
  const x = Math.max(0, box.x - marginX);
  const y = Math.max(0, box.y - marginY);
  const right = Math.min(image.width, box.x + box.width + marginX);
  const bottom = Math.min(image.height, box.y + box.height + marginY);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

export function prepareFrontPixels(image: PixelImage, options?: { cropped?: boolean }): PixelImage {
  const card = options?.cropped
    ? scaleGray(image, { x: 0, y: 0, width: image.width, height: image.height }, FRONT_CARD_MAX)
    : scaleGray(image, expandedGuide(image, chooseGuide(image)), FRONT_CARD_MAX);
  const stretched = localContrast(card.gray, card.width, card.height);
  card.gray.fill(0);
  const fine = new Uint8Array(stretched.length);
  writeSharpened(stretched, card.width, card.height, 1, 1.35, 64, fine, null);
  stretched.fill(0);
  const data = new Uint8ClampedArray(fine.length * 4);
  writeSharpened(fine, card.width, card.height, 2, 0.45, 32, null, data);
  fine.fill(0);
  return { width: card.width, height: card.height, data };
}

export class GuideTracker {
  private sample: Uint8Array | null = null;
  private skin: Uint8Array | null = null;
  private steadyCount = 0;

  reset(): void {
    this.sample = null;
    this.skin = null;
    this.steadyCount = 0;
  }

  push(image: PixelImage): GuideDecision {
    const box = chooseGuide(image);
    const summary = edgeSummary(image, box);
    const edges = summary.count >= 3 && summary.average >= EDGE_AVERAGE;
    const interior = interiorScores(image, box);
    const glare = glareRatio(image, box);
    const textClear = interior.sharpness >= TEXT_MIN && interior.brightness >= 48 && interior.brightness <= 235;
    const sample = new Uint8Array(COLS * ROWS);
    const skin = new Uint8Array(COLS * ROWS);
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        const x = Math.min(image.width - 1, box.x + Math.floor(((col + 0.5) * box.width) / COLS));
        const y = Math.min(image.height - 1, box.y + Math.floor(((row + 0.5) * box.height) / ROWS));
        const index = row * COLS + col;
        sample[index] = lumaAt(image, x, y);
        skin[index] = isSkinPixel(image, x, y) ? 1 : 0;
      }
    }
    let motion = Number.POSITIVE_INFINITY;
    if (this.sample && this.skin && this.sample.length === sample.length) {
      let diff = 0;
      let count = 0;
      let edgeDiff = 0;
      let edgeCount = 0;
      for (let row = 0; row < ROWS; row += 1) {
        for (let col = 0; col < COLS; col += 1) {
          const index = row * COLS + col;
          if ((skin[index] ?? 0) || (this.skin[index] ?? 0)) continue;
          const delta = Math.abs((sample[index] ?? 0) - (this.sample[index] ?? 0));
          const outer = row < 2 || row >= ROWS - 2 || col < 2 || col >= COLS - 2;
          if (outer) {
            edgeDiff += delta;
            edgeCount += 1;
          } else {
            diff += delta;
            count += 1;
          }
        }
      }
      const coreMotion = count ? diff / count : 0;
      const edgeMotion = edgeCount ? edgeDiff / edgeCount : 0;
      // A grip on the border is a large local change. Weight it below the inner card so a small wobble stays steady and a real slide does not.
      motion = Math.max(coreMotion, edgeMotion * 0.45);
    }
    const still = this.sample === null || motion <= MOTION_MAX;
    const glaring = glare > GLARE_MAX;
    const held = edges && textClear && still && !glaring;
    this.sample = sample;
    this.skin = skin;
    this.steadyCount = held ? this.steadyCount + 1 : Math.max(0, this.steadyCount - 1);
    const tone = this.steadyCount >= STEADY_FRAMES ? "green" : "grey";
    const hint = tone === "green" ? FRONT_HINT.capture : !edges ? FRONT_HINT.edges : glaring ? FRONT_HINT.glare : FRONT_HINT.text;
    return {
      tone,
      steady: this.steadyCount,
      brightness: interior.brightness,
      sharpness: interior.sharpness,
      edges,
      textClear,
      still,
      glare,
      hint,
    };
  }
}
