function errorName(error: unknown): string {
  if (error && typeof error === "object" && "name" in error && typeof error.name === "string") return error.name;
  return "";
}

export function cameraErrorMessage(error: unknown): string {
  const name = errorName(error);
  const secure = typeof window === "undefined" ? true : window.isSecureContext;
  if (!secure || name === "SecurityError") {
    return "Live camera needs a secure HTTPS page. Open this app over HTTPS, or use Take Photo so the phone camera can capture the barcode. The photo is discarded after it is read.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera permission was blocked. On iPhone, open Settings, then Safari, then Camera, and choose Allow. Reload this page, or use Take Photo, which opens the camera without a live preview.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
    return "No rear camera was found. Use Take Photo, or connect a camera and try again. Nothing was saved.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "The camera is in use by another app. Close that app and try again, or use Take Photo. Nothing was saved.";
  }
  if (name === "NotSupportedError") {
    return "This browser cannot open a live camera. Use Take Photo of the barcode instead. The photo is discarded after it is read.";
  }
  const detail = error instanceof Error && error.message ? error.message : "";
  return `The camera could not start${detail ? `: ${detail}` : ""}. Use Take Photo. The picture is kept only long enough to read it.`;
}

export async function openRearCamera(): Promise<MediaStream> {
  if (typeof window !== "undefined" && window.isSecureContext === false) {
    throw new DOMException("Live camera requires HTTPS.", "SecurityError");
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException("This browser has no camera API.", "NotSupportedError");
  }
  const attempts: MediaStreamConstraints[] = [
    {
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { min: 1280, ideal: 3840 },
        height: { min: 720, ideal: 2160 },
      },
    },
    {
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    },
    { audio: false, video: { facingMode: { ideal: "environment" } } },
    { audio: false, video: true },
  ];
  let last: unknown;
  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      await preferContinuousFocus(stream);
      return stream;
    } catch (error) {
      last = error;
      const name = errorName(error);
      if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") throw error;
    }
  }
  throw last instanceof Error ? last : new DOMException("The camera could not be opened.", "NotReadableError");
}

export async function attachStream(video: HTMLVideoElement, stream: MediaStream): Promise<void> {
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute("playsinline", "true");
  video.setAttribute("webkit-playsinline", "true");
  video.srcObject = stream;
  await video.play();
}

interface RearCameraCapabilities {
  focusMode?: string[];
  exposureMode?: string[];
  sharpness?: { min?: number; max?: number };
  zoom?: { min?: number; max?: number };
}

export async function preferContinuousFocus(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track?.applyConstraints || !track.getCapabilities) return;
  const capabilities = track.getCapabilities() as RearCameraCapabilities;
  const advanced: MediaTrackConstraintSet[] = [];
  if (capabilities.focusMode?.includes("continuous")) advanced.push({ focusMode: "continuous" } as MediaTrackConstraintSet);
  if (capabilities.exposureMode?.includes("continuous")) advanced.push({ exposureMode: "continuous" } as MediaTrackConstraintSet);
  if (typeof capabilities.sharpness?.max === "number") advanced.push({ sharpness: capabilities.sharpness.max } as MediaTrackConstraintSet);
  if (typeof capabilities.zoom?.min === "number") advanced.push({ zoom: capabilities.zoom.min } as MediaTrackConstraintSet);
  if (!advanced.length) return;
  try {
    await track.applyConstraints({ advanced });
  } catch {
    for (const constraint of advanced) {
      try {
        await track.applyConstraints({ advanced: [constraint] });
      } catch {
        // The preview is already open. Sharpening hints are optional.
      }
    }
  }
}

export function torchAvailable(stream: MediaStream | null): boolean {
  const track = stream?.getVideoTracks()[0];
  const capabilities = track?.getCapabilities?.() as { torch?: boolean } | undefined;
  return capabilities?.torch === true;
}

export async function setCameraTorch(stream: MediaStream | null, enabled: boolean): Promise<boolean> {
  const track = stream?.getVideoTracks()[0];
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: enabled } as MediaTrackConstraintSet] });
    return true;
  } catch {
    return false;
  }
}

export function stopStream(video: HTMLVideoElement | null): void {
  const stream = video?.srcObject;
  if (stream instanceof MediaStream) {
    for (const track of stream.getTracks()) track.stop();
  }
  if (video) {
    video.pause();
    video.srcObject = null;
    video.removeAttribute("src");
  }
}
