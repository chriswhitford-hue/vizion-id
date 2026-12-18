import { FRONT_CARD_MAX, cardSampleRect } from "./frame.js";

function drawBitmap(bitmap: ImageBitmap, maxEdge: number): ImageData {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser cannot read a photo.");
  context.drawImage(bitmap, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height);
  context.clearRect(0, 0, width, height);
  canvas.width = 0;
  canvas.height = 0;
  return data;
}

export async function imageDataFromBlob(blob: Blob, maxEdge: number): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  try {
    return drawBitmap(bitmap, maxEdge);
  } finally {
    bitmap.close();
  }
}

export function downscaleImageData(image: ImageData, maxEdge: number): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return image;
  context.putImageData(image, 0, 0);
  const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const smaller = document.createElement("canvas");
  smaller.width = width;
  smaller.height = height;
  const next = smaller.getContext("2d", { willReadFrequently: true });
  if (!next) return image;
  next.drawImage(canvas, 0, 0, width, height);
  const data = next.getImageData(0, 0, width, height);
  context.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
  smaller.width = 0;
  smaller.height = 0;
  return data;
}

export function frameFromVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement, maxEdge = 1920): ImageData | null {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight || video.readyState < 2) return null;
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(video, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

function drawCrop(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvas: HTMLCanvasElement,
  maxWidth: number,
): ImageData | null {
  const crop = cardSampleRect(sourceWidth, sourceHeight);
  const scale = Math.min(1, maxWidth / crop.width);
  const width = Math.max(1, Math.round(crop.width * scale));
  const height = Math.max(1, Math.round(crop.height * scale));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height);
  context.clearRect(0, 0, width, height);
  return data;
}

export function frontFrameFromVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement, maxWidth = FRONT_CARD_MAX): ImageData | null {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight || video.readyState < 2) return null;
  return drawCrop(video, sourceWidth, sourceHeight, canvas, maxWidth);
}

export async function frontImageFromBlob(blob: Blob, maxWidth = FRONT_CARD_MAX): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  try {
    const data = drawCrop(bitmap, bitmap.width, bitmap.height, canvas, maxWidth);
    if (!data) throw new Error("This browser cannot read a photo.");
    return data;
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
