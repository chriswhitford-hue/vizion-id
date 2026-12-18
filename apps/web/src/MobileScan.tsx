import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { prepareBarcodeReader, readBarcode } from "./vision/barcode.js";
import { attachStream, cameraErrorMessage, openRearCamera, setCameraTorch, stopStream, torchAvailable } from "./vision/camera.js";
import { decodeBackBlob, frontOcrImage, readFrontBlob } from "./vision/decode.js";
import { FRONT_HINT, GuideTracker } from "./vision/frame.js";
import { frameFromVideo } from "./vision/image.js";
import { loadOcrWorker, recognizeText } from "./vision/ocr.js";
import { discardPixels, extractScanText, looksLikeMilitary } from "./vision/text.js";

type Step = "back" | "front" | "done";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function MobileScan({
  frontBlocked,
  busy,
  onVerify,
  onRescan,
}: {
  frontBlocked: boolean;
  busy: boolean;
  onVerify: (payload: string, frontText?: string) => void;
  onRescan?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onVerifyRef = useRef(onVerify);
  const stepRef = useRef<Step>("back");
  const payloadRef = useRef("");
  const lockRef = useRef(false);
  onVerifyRef.current = onVerify;
  const [step, setStep] = useState<Step>("back");
  const [cameraOn, setCameraOn] = useState(false);
  const [tone, setTone] = useState<"grey" | "green">("grey");
  const [frontHint, setFrontHint] = useState<string>(FRONT_HINT.edges);
  const [militaryHit, setMilitaryHit] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchReady, setTorchReady] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const toneRef = useRef(tone);
  const hintRef = useRef(frontHint);
  const onRescanRef = useRef(onRescan);
  onRescanRef.current = onRescan;
  const secure = typeof window === "undefined" || window.isSecureContext;
  stepRef.current = step;

  function paintTone(next: "grey" | "green") {
    if (toneRef.current === next) return;
    toneRef.current = next;
    setTone(next);
  }

  function paintHint(next: string) {
    if (hintRef.current === next) return;
    hintRef.current = next;
    setFrontHint(next);
  }

  function showMilitaryNotice(found: string) {
    setMilitaryHit(true);
    setStep("done");
    stepRef.current = "done";
    setStatus("U.S. military ID. The front photo was skipped and nothing was stored.");
    onVerifyRef.current(found);
  }

  function commitBack(found: string) {
    payloadRef.current = found;
    setError("");
    if (looksLikeMilitary(found)) {
      showMilitaryNotice(found);
      return;
    }
    setMilitaryHit(false);
    setStep("front");
    stepRef.current = "front";
    setStatus("Back read. Flip the card and hold the front in the frame.");
    onVerifyRef.current(found);
  }

  useEffect(() => {
    if (!cameraOn) return;
    let stopped = false;
    let lastOcr = 0;
    const timer = { id: 0 };
    const canvas = document.createElement("canvas");
    const tracker = new GuideTracker();
    let armFrontAt = 0;
    const toneNow = { value: "grey" as "grey" | "green" };

    const mark = (next: "grey" | "green") => {
      if (toneNow.value === next) return;
      toneNow.value = next;
      paintTone(next);
    };

    void (async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const video = videoRef.current;
      if (!video || stopped) return;
      try {
        setStatus("Loading the on-device reader…");
        await prepareBarcodeReader();
        if (stopped) return;
        const stream = await openRearCamera();
        if (stopped) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        await attachStream(video, stream);
        if (stopped) return;
        streamRef.current = stream;
        setTorchReady(torchAvailable(stream));
        setTorchOn(false);
        mark("grey");
        setStatus("");
      } catch (cause) {
        if (!stopped) {
          setError(cameraErrorMessage(cause));
          setStatus("");
          setCameraOn(false);
        }
        return;
      }

      const tick = async () => {
        if (stopped || lockRef.current || !videoRef.current) return;
        const frame = frameFromVideo(videoRef.current, canvas, stepRef.current === "front" ? 1600 : 1920);
        if (!frame) {
          if (!stopped) timer.id = window.setTimeout(() => void tick(), 200);
          return;
        }
        try {
          if (stepRef.current === "back") {
            mark("grey");
            const barcode = await readBarcode(frame);
            const now = performance.now();
            let found = barcode;
            if (!found && !stopped && now - lastOcr > 2200) {
              lastOcr = now;
              found = extractScanText(await recognizeText(frame));
            }
            if (found && !stopped) {
              mark("green");
              await wait(220);
              if (stopped) return;
              if (looksLikeMilitary(found)) {
                stopped = true;
                window.clearTimeout(timer.id);
                stopStream(videoRef.current);
                setCameraOn(false);
                commitBack(found);
                return;
              }
              tracker.reset();
              armFrontAt = performance.now() + 700;
              mark("grey");
              paintHint(FRONT_HINT.edges);
              commitBack(found);
            }
          } else if (stepRef.current === "front") {
            if (performance.now() < armFrontAt) {
              mark("grey");
              paintHint(FRONT_HINT.edges);
            } else {
              const decision = tracker.push(frame);
              mark(decision.tone);
              paintHint(decision.hint);
              if (decision.tone === "green" && !stopped && !lockRef.current) {
                lockRef.current = true;
                try {
                  await wait(220);
                  const text = (await recognizeText(frontOcrImage(frame))).trim();
                  if (!text || stopped) {
                    mark("grey");
                    tracker.reset();
                    paintHint(FRONT_HINT.text);
                    if (!stopped) setError("No printed text was found. Hold the front steady in the frame, or take a photo. The picture was discarded.");
                  } else {
                    stopped = true;
                    window.clearTimeout(timer.id);
                    stopStream(videoRef.current);
                    setCameraOn(false);
                    setStatus("Front text was read locally and the photo was discarded.");
                    setStep("done");
                    stepRef.current = "done";
                    onVerifyRef.current(payloadRef.current, text);
                    return;
                  }
                } finally {
                  lockRef.current = false;
                }
              }
            }
          }
        } catch (cause) {
          if (!stopped) setError(cameraErrorMessage(cause));
        } finally {
          discardPixels(frame.data);
        }
        if (!stopped) timer.id = window.setTimeout(() => void tick(), stepRef.current === "front" ? 180 : 320);
      };
      timer.id = window.setTimeout(() => void tick(), 280);
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer.id);
      streamRef.current = null;
      setTorchReady(false);
      stopStream(videoRef.current);
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [cameraOn]);

  function startCamera(next: Step) {
    setError("");
    paintTone("grey");
    paintHint(FRONT_HINT.edges);
    setStep(next);
    stepRef.current = next;
    if (next === "back") {
      payloadRef.current = "";
      setMilitaryHit(false);
    }
    setCameraOn(true);
  }

  function rescanBack() {
    onRescanRef.current?.();
    payloadRef.current = "";
    setMilitaryHit(false);
    setError("");
    setStatus("");
    paintTone("grey");
    paintHint(FRONT_HINT.edges);
    setStep("back");
    stepRef.current = "back";
    if (!cameraOn) setCameraOn(true);
  }

  function stopCamera() {
    stopStream(videoRef.current);
    setCameraOn(false);
    paintTone("grey");
    setStatus("");
  }

  async function onBackPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    stopCamera();
    setReading(true);
    setError("");
    setStatus("Reading the photo on this phone. It will be discarded.");
    try {
      const found = await decodeBackBlob(file);
      if (!found) {
        setStatus("");
        setError("No PDF417 or MRZ was found. Fill the frame with the barcode and take another photo. The picture was discarded.");
        return;
      }
      setStatus(`Back read (${found.length} characters). The photo was discarded.`);
      commitBack(found);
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
    if (!file || !payloadRef.current) return;
    stopCamera();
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
      stepRef.current = "done";
      onVerify(payloadRef.current, text);
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? `${cause.message} The photo was discarded.` : "The front could not be read. The photo was discarded.");
    } finally {
      setReading(false);
    }
  }

  async function captureNow() {
    const video = videoRef.current;
    if (!video || lockRef.current) return;
    lockRef.current = true;
    const canvas = document.createElement("canvas");
    const frame = frameFromVideo(video, canvas, stepRef.current === "front" ? 2000 : 1920);
    canvas.width = 0;
    canvas.height = 0;
    if (!frame) {
      lockRef.current = false;
      setError("The camera frame was empty. Nothing was saved.");
      return;
    }
    setReading(true);
    paintTone("green");
    try {
      if (stepRef.current === "front") {
        const text = (await recognizeText(stepRef.current === "front" ? frontOcrImage(frame) : frame)).trim();
        if (!text) {
          paintTone("grey");
          setError("No printed text was found. Hold the front steady, or take a photo. The picture was discarded.");
          return;
        }
        stopCamera();
        setStatus("Front text was read locally and the photo was discarded.");
        setStep("done");
        stepRef.current = "done";
        onVerify(payloadRef.current, text);
        return;
      }
      const barcode = await readBarcode(frame);
      const found = barcode ?? extractScanText(await recognizeText(frame));
      if (!found) {
        paintTone("grey");
        setError("Nothing readable was in the frame. Hold the barcode inside the guides, or take a photo. The picture was discarded.");
        return;
      }
      stopCamera();
      setStatus(`Back read (${found.length} characters). The photo was discarded.`);
      commitBack(found);
    } catch (cause) {
      paintTone("grey");
      setError(cause instanceof Error ? `${cause.message} The photo was discarded.` : "That frame could not be read. It was discarded.");
    } finally {
      discardPixels(frame.data);
      lockRef.current = false;
      setReading(false);
    }
  }

  const locked = busy || reading;
  const showMilitary = militaryHit || frontBlocked;
  const prompt = step === "front" ? frontHint : "Place back of ID in frame";

  return (
    <section className="camera-flow" id="camera" data-testid="camera-flow" data-step={step}>
      <h2>Scan ID</h2>
      <p className="lead">The rear camera reads the barcode or MRZ, then the front. The document type is detected from the scan. Photos are wiped after they are read.</p>
      <div className="camera-steps" data-testid="camera-step">
        <span data-current={step === "back" ? "true" : "false"}>1 · Back</span>
        <span data-current={step === "front" ? "true" : "false"}>2 · Front</span>
      </div>
      {secure ? null : (
        <p data-testid="camera-https">
          Live camera needs HTTPS. This page is not a secure context, so use Take Photo. On iPhone, open the hosted https link.
        </p>
      )}
      {error ? <p className="note" data-testid="camera-error">{error}</p> : null}
      {status ? <p data-testid="camera-status">{status}</p> : null}
      {cameraOn ? (
        <div className="viewfinder-wrap">
          <video ref={videoRef} className="viewfinder" data-testid="camera-preview" playsInline muted autoPlay />
          <div className="guide" data-testid="viewfinder-frame" data-state={tone}>
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
            <p data-testid="viewfinder-prompt">{prompt}</p>
          </div>
        </div>
      ) : null}
      {step === "back" && !cameraOn ? (
        <button type="button" className="camera-go" data-testid="back-camera" disabled={locked} onClick={() => startCamera("back")}>
          Scan ID
        </button>
      ) : null}
      {step === "front" && !cameraOn && !showMilitary ? (
        <button type="button" className="camera-go" data-testid="front-live" disabled={locked || !payloadRef.current} onClick={() => startCamera("front")}>
          Scan front of ID
        </button>
      ) : null}
      {cameraOn ? (
        <>
          <button type="button" className="camera-go camera-quiet" data-testid={step === "front" ? "front-capture" : "capture-now"} disabled={locked} onClick={() => void captureNow()}>
            Tap to capture
          </button>
          {torchReady ? (
            <button
              type="button"
              className="camera-quiet"
              data-testid="torch-toggle"
              onClick={() => {
                const next = !torchOn;
                void setCameraTorch(streamRef.current, next).then((ok) => {
                  if (ok) setTorchOn(next);
                });
              }}
            >
              {torchOn ? "Turn flashlight off" : "Turn flashlight on"}
            </button>
          ) : null}
          <button type="button" className="camera-quiet" data-testid="stop-camera" onClick={stopCamera}>Stop camera</button>
        </>
      ) : null}
      {step === "back" ? (
        <label className="camera-go camera-alt camera-quiet">
          Take photo
          <input data-testid="back-photo" type="file" accept="image/*" capture="environment" disabled={locked} onChange={(event) => void onBackPhoto(event)} />
        </label>
      ) : null}
      {showMilitary ? (
        <section className="notice" data-testid="camera-military-block">
          <h3>Front photo blocked</h3>
          <p>Front-photo capture is off for U.S. military identification. 18 U.S.C. § 701 prohibits photographing military IDs. Age is taken from the barcode only, and no image is stored.</p>
        </section>
      ) : step === "front" ? (
        <>
          <button type="button" className="camera-go camera-alt" data-testid="rescan-back" disabled={locked} onClick={rescanBack}>
            Rescan Back Barcode
          </button>
          <label className="camera-go camera-alt camera-quiet">
            Take photo
            <input data-testid="front-photo" type="file" accept="image/*" capture="environment" disabled={locked || !payloadRef.current} onChange={(event) => void onFrontPhoto(event)} />
          </label>
          <button type="button" className="camera-alt camera-quiet" data-testid="front-skip" disabled={locked || !payloadRef.current} onClick={() => { setStep("done"); stepRef.current = "done"; onVerify(payloadRef.current); }}>
            Skip front and verify
          </button>
        </>
      ) : null}
      {step === "done" ? (
        <div className="scan-actions">
          <button type="button" className="camera-alt" data-testid="rescan-back" onClick={rescanBack}>
            Rescan Back Barcode
          </button>
          <button type="button" className="camera-alt" data-testid="camera-again" onClick={() => { onRescanRef.current?.(); setStep("back"); stepRef.current = "back"; payloadRef.current = ""; setMilitaryHit(false); setStatus(""); setError(""); paintTone("grey"); }}>
            Scan Next ID
          </button>
        </div>
      ) : null}
    </section>
  );
}
