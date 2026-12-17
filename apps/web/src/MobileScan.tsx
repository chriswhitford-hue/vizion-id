import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { prepareBarcodeReader, readBarcode } from "./vision/barcode.js";
import { attachStream, cameraErrorMessage, openRearCamera, stopStream } from "./vision/camera.js";
import { decodeBackBlob, readFrontBlob } from "./vision/decode.js";
import { frameFromVideo } from "./vision/image.js";
import { loadOcrWorker, recognizeText } from "./vision/ocr.js";
import { discardPixels, extractScanText, looksLikeMilitary } from "./vision/text.js";

type Step = "back" | "front" | "done";
type LiveMode = "back" | "front";

export function MobileScan({
  frontBlocked,
  busy,
  onVerify,
}: {
  frontBlocked: boolean;
  busy: boolean;
  onVerify: (payload: string, frontText?: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onVerifyRef = useRef(onVerify);
  const frontBlockedRef = useRef(frontBlocked);
  onVerifyRef.current = onVerify;
  frontBlockedRef.current = frontBlocked;
  const [step, setStep] = useState<Step>("back");
  const [live, setLive] = useState<LiveMode | null>(null);
  const [payload, setPayload] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const secure = typeof window === "undefined" || window.isSecureContext;

  useEffect(() => {
    if (!live) return;
    const mode = live;
    let stopped = false;
    let lastOcr = 0;
    const timer = { id: 0 };
    const canvas = document.createElement("canvas");

    const finishBack = (found: string) => {
      stopped = true;
      window.clearTimeout(timer.id);
      stopStream(videoRef.current);
      setPayload(found);
      setLive(null);
      setError("");
      setStatus(`Back read (${found.length} characters). The photo was discarded.`);
      if (frontBlockedRef.current || looksLikeMilitary(found)) {
        setStep("done");
        onVerifyRef.current(found);
        return;
      }
      setStep("front");
    };

    void (async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const video = videoRef.current;
      if (!video || stopped) return;
      try {
        setStatus("Loading the on-device reader…");
        await prepareBarcodeReader();
        if (mode === "front" || !frontBlockedRef.current) {
          try {
            await loadOcrWorker();
          } catch {
            if (mode === "front") throw new Error("The on-device text reader did not load. Use Take Photo after reloading, or skip the front.");
          }
        }
        if (stopped) return;
        const stream = await openRearCamera();
        if (stopped) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        await attachStream(video, stream);
        if (stopped) return;
        setStatus(mode === "back" ? "Point the rear camera at the PDF417 barcode or the MRZ." : "Fill the frame with the front of the ID, then capture.");
      } catch (cause) {
        if (!stopped) {
          setError(cameraErrorMessage(cause));
          setStatus("");
          setLive(null);
        }
        return;
      }

      if (mode !== "back") return;
      const tick = async () => {
        if (stopped || !videoRef.current) return;
        const frame = frameFromVideo(videoRef.current, canvas);
        if (frame) {
          try {
            const barcode = await readBarcode(frame);
            if (barcode && !stopped) {
              discardPixels(frame.data);
              finishBack(barcode);
              return;
            }
            const now = performance.now();
            if (!frontBlockedRef.current && !stopped && now - lastOcr > 2200) {
              lastOcr = now;
              setStatus("Looking for an MRZ on this frame…");
              const text = await recognizeText(frame);
              const scan = extractScanText(text);
              if (scan && !stopped) {
                discardPixels(frame.data);
                finishBack(scan);
                return;
              }
              if (!stopped) setStatus("Point the rear camera at the PDF417 barcode or the MRZ.");
            }
          } catch (cause) {
            if (!stopped) setError(cameraErrorMessage(cause));
          } finally {
            discardPixels(frame.data);
          }
        }
        if (!stopped) timer.id = window.setTimeout(() => void tick(), 350);
      };
      timer.id = window.setTimeout(() => void tick(), 400);
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer.id);
      stopStream(videoRef.current);
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [live]);

  function toggleLive(mode: LiveMode) {
    setError("");
    if (live === mode) {
      stopStream(videoRef.current);
      setLive(null);
      setStatus("");
      return;
    }
    stopStream(videoRef.current);
    setLive(mode);
  }

  async function onBackPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    stopStream(videoRef.current);
    setLive(null);
    setReading(true);
    setError("");
    setStatus("Reading the photo on this phone. It will be discarded.");
    try {
      const found = await decodeBackBlob(file, { barcodeOnly: frontBlocked });
      if (!found) {
        setStatus("");
        setError("No PDF417 or MRZ was found. Fill the frame with the barcode and take another photo. The picture was discarded.");
        return;
      }
      setPayload(found);
      setStatus(`Back read (${found.length} characters). The photo was discarded.`);
      if (frontBlocked || looksLikeMilitary(found)) {
        setStep("done");
        onVerify(found);
        return;
      }
      setStep("front");
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? `${cause.message} The photo was discarded.` : "The photo could not be read. It was discarded.");
    } finally {
      setReading(false);
    }
  }

  async function onFrontPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !payload) return;
    stopStream(videoRef.current);
    setLive(null);
    setReading(true);
    setError("");
    setStatus("Reading the front on this phone. The photo will be discarded.");
    try {
      const text = await readFrontBlob(file);
      if (!text) {
        setStatus("");
        setError("No printed text was found. Try another photo or skip the front. The picture was discarded.");
        return;
      }
      setStatus("Front text was read locally and the photo was discarded.");
      setStep("done");
      onVerify(payload, text);
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? `${cause.message} The photo was discarded.` : "The front could not be read. The photo was discarded.");
    } finally {
      setReading(false);
    }
  }

  async function captureFrontFrame() {
    const video = videoRef.current;
    if (!video || !payload) return;
    const canvas = document.createElement("canvas");
    const frame = frameFromVideo(video, canvas, 2000);
    stopStream(video);
    setLive(null);
    canvas.width = 0;
    canvas.height = 0;
    if (!frame) {
      setError("The camera frame was empty. Nothing was saved.");
      return;
    }
    setReading(true);
    setStatus("Reading the front on this phone. The photo will be discarded.");
    try {
      const text = (await recognizeText(frame)).trim();
      if (!text) {
        setStatus("");
        setError("No printed text was found. Try again or skip the front. The photo was discarded.");
        return;
      }
      setStatus("Front text was read locally and the photo was discarded.");
      setStep("done");
      onVerify(payload, text);
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? `${cause.message} The photo was discarded.` : "The front could not be read. The photo was discarded.");
    } finally {
      discardPixels(frame.data);
      setReading(false);
    }
  }

  const locked = busy || reading;

  return (
    <section className="camera-flow" id="camera" data-testid="camera-flow" data-step={step}>
      <h2>Mobile camera scan</h2>
      <p>Step 1 reads the back PDF417 or MRZ with the rear camera. Step 2 can read the front and compare it. Photos stay in memory only for that read, then are wiped.</p>
      <div className="camera-steps" data-testid="camera-step">
        <span data-current={step === "back" ? "true" : "false"}>1 · Back barcode</span>
        <span data-current={step === "front" ? "true" : "false"}>2 · Front cross-check</span>
      </div>
      {secure ? null : (
        <p data-testid="camera-https">
          Live camera needs HTTPS. This page is not a secure context, so use Take Photo. On iPhone, open the hosted https link.
        </p>
      )}
      {error ? <p className="note" data-testid="camera-error">{error}</p> : null}
      {status ? <p data-testid="camera-status">{status}</p> : null}
      {live ? (
        <video ref={videoRef} className="viewfinder" data-testid="camera-preview" playsInline muted autoPlay />
      ) : null}
      {step === "back" ? (
        <>
          <button type="button" className="camera-go" data-testid="back-camera" disabled={locked} onClick={() => toggleLive("back")}>
            {live === "back" ? "Stop camera" : "Use rear camera"}
          </button>
          <label className="camera-go camera-alt">
            Take photo of back barcode
            <input data-testid="back-photo" type="file" accept="image/*" capture="environment" disabled={locked} onChange={(event) => void onBackPhoto(event)} />
          </label>
        </>
      ) : null}
      {frontBlocked ? (
        <section className="notice" data-testid="camera-military-block">
          <h3>Front photo blocked</h3>
          <p>Front-photo capture is off for U.S. military identification. 18 U.S.C. § 701 prohibits photographing military IDs. Age is taken from the barcode only, and no image is stored.</p>
        </section>
      ) : step !== "back" ? (
        <>
          <button type="button" className="camera-go" data-testid="front-live" disabled={locked || !payload} onClick={() => toggleLive("front")}>
            {live === "front" ? "Stop camera" : "Scan front with rear camera"}
          </button>
          {live === "front" ? (
            <button type="button" className="camera-go" data-testid="front-capture" disabled={locked} onClick={() => void captureFrontFrame()}>
              Capture this frame
            </button>
          ) : null}
          <label className="camera-go camera-alt">
            Take photo of front
            <input data-testid="front-photo" type="file" accept="image/*" capture="environment" disabled={locked || !payload} onChange={(event) => void onFrontPhoto(event)} />
          </label>
          <button type="button" className="camera-alt" data-testid="front-skip" disabled={locked || !payload} onClick={() => { setStep("done"); onVerify(payload); }}>
            Skip front and verify
          </button>
        </>
      ) : null}
      {step === "done" ? (
        <button type="button" className="camera-alt" data-testid="camera-again" onClick={() => { setStep("back"); setPayload(""); setStatus(""); setError(""); }}>
          Scan another ID
        </button>
      ) : null}
    </section>
  );
}
