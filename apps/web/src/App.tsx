import { listActiveChecks, todayIso, type Check, type DocumentHint, type FrontFields } from "@cds/id-verify-core";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { getState, importRules, login, logout, overrideScan, skipScan, subscribe, toggleStore, transportLabel, verifyScan, type AuditRecord, type VerifyOutcome } from "./client.js";
import { MobileScan } from "./MobileScan.js";
import { buildScenarios, type Scenario } from "./samples.js";
import { attachStream, cameraErrorMessage, openRearCamera, stopStream } from "./vision/camera.js";
import { frameFromVideo, imageDataFromBlob } from "./vision/image.js";
import { recognizeText } from "./vision/ocr.js";
import { discardPixels, looksLikeMilitary } from "./vision/text.js";

type ScanResult = NonNullable<VerifyOutcome["result"]>;

function useSession() {
  return useSyncExternalStore(subscribe, getState, getState);
}

function usePath(): string {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return path;
}

function compactFront(fields: FrontFields | undefined): FrontFields | undefined {
  if (!fields) return undefined;
  const next: FrontFields = {};
  for (const [key, value] of Object.entries(fields) as [keyof FrontFields, string | undefined][]) {
    if (typeof value === "string" && value.trim()) next[key] = value.trim();
  }
  return Object.keys(next).length ? next : undefined;
}

function Wordmark() {
  return (
    <span className="brand">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="4" fill="#a56b2a" />
        <path d="M7 24 L16 7 L25 24 H21 L16 14 L11 24 Z" fill="#10283d" />
      </svg>
      <span>
        <strong>VIZION ID</strong>
        <small>CDS Group, Inc.</small>
      </span>
    </span>
  );
}

function Verdict({ result, gate, gateCode }: { result: ScanResult | null; gate: string; gateCode: string }) {
  if (gate) {
    const blocked = gateCode === "MODULE_DISABLED";
    return (
      <section className="banner fail" data-testid={blocked ? "module-gate" : "desk-error"}>
        <p className="kicker">{blocked ? "Module off" : "Check"}</p>
        <h2>{blocked ? "NOT ENABLED" : "HOLD"}</h2>
        <p data-testid="cashier-message">{gate}</p>
      </section>
    );
  }
  if (!result) {
    return (
      <section className="banner idle">
        <p className="kicker">Waiting for a scan</p>
        <h2>READY</h2>
        <p>Scan the back barcode or MRZ. VIZION ID does not capture or store ID images.</p>
      </section>
    );
  }
  const flagged = result.verdict === "PASS" ? [] : result.checks.filter((check) => check.status !== "pass");
  return (
    <>
      <section className={`banner ${result.verdict.toLowerCase()}`} data-audit={result.auditId ?? ""}>
        <p className="kicker">Detected</p>
        <p className="detected" data-testid="detected-document">{result.documentTypeLabel}</p>
        <p className="detected-jurisdiction" data-testid="detected-jurisdiction">{result.jurisdiction ? `${result.jurisdiction.name} · ${result.jurisdiction.code}` : "Issuing jurisdiction was not read"}</p>
        <h2 data-testid="verdict">{result.verdict}</h2>
        <p data-testid="cashier-message">{result.cashierMessage}</p>
        {result.checks.some((check) => check.id === "back-only") ? (
          <p data-testid="back-only-note">Back of ID only. No front photo was required.</p>
        ) : null}
        {flagged.length ? (
          <ol className="flagged-checks" data-testid="flagged-checks">
            {flagged.map((check) => (
              <li key={check.id} data-status={check.status} data-testid={`flagged-${check.id}`}>
                <strong>{check.title}</strong>
                <p>{check.detail}</p>
              </li>
            ))}
          </ol>
        ) : null}
        <dl className="facts">
          <div><dt>Age</dt><dd>{result.age ?? "—"}</dd></div>
          <div><dt>{result.ageThreshold}+</dt><dd>{result.meetsAgeRequirement == null ? "—" : result.meetsAgeRequirement ? "Yes" : "No"}</dd></div>
          <div><dt>Expiration</dt><dd>{result.expiration}</dd></div>
          <div><dt>Confidence</dt><dd>{result.confidence}</dd></div>
          <div><dt>Issuer</dt><dd>{result.jurisdiction?.name ?? "—"}</dd></div>
          <div><dt>Document</dt><dd>{result.summary.documentNumber || "—"}</dd></div>
        </dl>
        <p className="privacy">Match the person to the photo on the card. VIZION ID does not capture or store ID images.</p>
      </section>
    </>
  );
}

function Checks({ checks }: { checks: Check[] }) {
  if (!checks.length) return null;
  return (
    <ol className="checks">
      {checks.map((check) => (
        <li key={check.id} data-testid={`check-${check.id}`} data-status={check.status}>
          <span>{check.status}</span>
          <div>
            <strong>{check.title}</strong>
            <p>{check.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function FrontCapture({
  blocked,
  front,
  frontText,
  onFront,
  onText,
}: {
  blocked: boolean;
  front: FrontFields;
  frontText: string;
  onFront: (front: FrontFields) => void;
  onText: (text: string) => void;
}) {
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!preview) return;
    let cancelled = false;
    void (async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const video = videoRef.current;
      if (!video || cancelled) return;
      try {
        const stream = await openRearCamera();
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        await attachStream(video, stream);
      } catch (cause) {
        if (!cancelled) {
          setNote(cameraErrorMessage(cause));
          setPreview(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      stopStream(videoRef.current);
    };
  }, [preview]);

  async function takePhoto() {
    setNote("");
    if (preview) {
      stopStream(videoRef.current);
      setPreview(false);
      return;
    }
    setPreview(true);
  }

  async function snapFront() {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    const frame = frameFromVideo(video, canvas, 2000);
    stopStream(video);
    setPreview(false);
    canvas.width = 0;
    canvas.height = 0;
    if (!frame) {
      setNote("The camera frame was empty. Nothing was saved.");
      return;
    }
    try {
      const text = (await recognizeText(frame)).trim();
      if (text) onText(text);
      setNote(text ? "Front text was read locally and the snapshot was discarded." : "The snapshot was discarded. The on-device reader did not find printed text, and nothing was saved.");
    } catch {
      setNote("The on-device reader could not read that frame. The snapshot was discarded.");
    } finally {
      discardPixels(frame.data);
    }
  }

  async function onFile(file: File) {
    setNote("");
    try {
      if (file.type.startsWith("text") || file.name.toLowerCase().endsWith(".txt")) {
        onText(await file.text());
        setNote("OCR text loaded. The file was not stored.");
        return;
      }
      const pixels = await imageDataFromBlob(file, 2000);
      try {
        const text = (await recognizeText(pixels)).trim();
        if (text) onText(text);
        setNote(text ? "Front text was read locally and the image was discarded." : "The image was discarded. The on-device reader did not find printed text, and nothing was saved.");
      } finally {
        discardPixels(pixels.data);
      }
    } catch {
      setNote("That image could not be read. It was discarded.");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  if (blocked) {
    return (
      <section className="notice" data-testid="military-block">
        <h3>Front photo blocked</h3>
        <p>Front-photo capture is off for U.S. military identification. 18 U.S.C. § 701 prohibits photographing military IDs. Age is taken from the barcode only, and no image is stored.</p>
      </section>
    );
  }

  const field = (key: keyof FrontFields, label: string) => (
    <label>
      {label}
      <input value={front[key] ?? ""} onChange={(event) => onFront({ ...front, [key]: event.target.value })} />
    </label>
  );

  return (
    <section className="front">
      <header>
        <h3>Front of card</h3>
        <p>Optional. Compared with the barcode, then discarded. Images are never written to disk, the audit log, or this page.</p>
      </header>
      <div className="front-grid">
        {field("firstName", "First")}
        {field("middleName", "Middle")}
        {field("lastName", "Last")}
        {field("dateOfBirth", "Date of birth")}
        {field("expirationDate", "Expiration")}
        {field("issueDate", "Issue date")}
        {field("documentNumber", "DL / document number")}
        {field("jurisdiction", "State")}
        {field("address", "Address")}
        {field("sex", "Sex")}
        {field("height", "Height")}
        {field("eyeColor", "Eyes")}
      </div>
      <label>
        OCR text
        <textarea data-testid="front-text" value={frontText} onChange={(event) => onText(event.target.value)} placeholder={"LAST: Fellworth\nDOB: 04/02/1990\nDL: 506918473"} />
      </label>
      {preview ? (
        <>
          <video ref={videoRef} className="viewfinder" data-testid="front-preview" playsInline muted autoPlay />
          <button type="button" data-testid="front-capture-manual" onClick={() => void snapFront()}>Capture this frame</button>
        </>
      ) : null}
      <div className="row">
        <button type="button" data-testid="front-camera" onClick={() => void takePhoto()}>{preview ? "Stop camera" : "Camera snapshot"}</button>
        <label className="file">
          Upload image or text
          <input ref={fileRef} data-testid="front-file" type="file" accept="image/*,.txt,text/plain" onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void onFile(file);
          }} />
        </label>
      </div>
      {note ? <p className="note" data-testid="front-image-note">{note}</p> : null}
    </section>
  );
}

function useDesk(asOf: string) {
  const session = useSession();
  const scenarios = useMemo(() => buildScenarios(asOf), [asOf]);
  const [storeId, setStoreId] = useState(() => sessionStorage.getItem("vizion-id-store") || "cds-nc-charlotte");
  const storeRef = useRef(storeId);
  storeRef.current = storeId;
  const [cashierId, setCashierId] = useState("cashier-1");
  const [registerId, setRegisterId] = useState("reg-1");
  const [payload, setPayload] = useState("");
  const [frontText, setFrontText] = useState("");
  const [front, setFront] = useState<FrontFields>({});
  const [hint, setHint] = useState<DocumentHint>("auto");
  const [blocked, setBlocked] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [gate, setGate] = useState("");
  const [gateCode, setGateCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [overrideNote, setOverrideNote] = useState("");
  const [managerId, setManagerId] = useState("");
  const [reason, setReason] = useState("");
  const lastKey = useRef(0);
  const burst = useRef(false);

  function clearScan() {
    setPayload("");
    setFront({});
    setFrontText("");
    setHint("auto");
    setBlocked(false);
    setResult(null);
    setGate("");
    setGateCode("");
    setOverrideNote("");
  }

  function chooseStore(id: string) {
    setStoreId(id);
    sessionStorage.setItem("vizion-id-store", id);
  }

  async function execute(next?: { payload: string; front?: FrontFields; frontText?: string; hint: DocumentHint; blocked: boolean; scanScope?: "full" | "back" }) {
    const current = next ?? { payload, front, frontText, hint, blocked };
    if (!current.payload.trim()) {
      setGate("Scan a barcode or MRZ first.");
      setGateCode("EMPTY");
      setResult(null);
      return;
    }
    setBusy(true);
    setGate("");
    setGateCode("");
    const outcome = await verifyScan({
      storeId: storeRef.current,
      cashierId,
      registerId,
      asOf,
      payload: current.payload,
      front: current.blocked || current.scanScope === "back" ? undefined : compactFront(current.front),
      frontText: current.blocked || current.scanScope === "back" || !current.frontText?.trim() ? undefined : current.frontText,
      documentHint: current.hint,
      scanScope: current.scanScope,
    });
    setBusy(false);
    if (!outcome.ok || !outcome.result) {
      setResult(null);
      setOverrideNote("");
      setGateCode(outcome.code ?? "ERROR");
      setGate(outcome.error ?? "The scan could not be verified.");
      return;
    }
    setResult(outcome.result);
    setOverrideNote("");
    if (outcome.result.frontCaptureBlocked) setBlocked(true);
    requestAnimationFrame(() => {
      document.querySelector("[data-testid='verdict'], [data-testid='module-gate'], [data-testid='desk-error']")?.scrollIntoView({ block: "nearest" });
    });
  }

  function applyScenario(scenario: Scenario) {
    setPayload(scenario.payload);
    setFront(scenario.front ?? {});
    setFrontText(scenario.frontText ?? "");
    setHint(scenario.hint);
    setBlocked(scenario.blocksFrontPhoto);
    void execute({
      payload: scenario.payload,
      front: scenario.front,
      frontText: scenario.frontText,
      hint: scenario.hint,
      blocked: scenario.blocksFrontPhoto,
    });
  }

  function onScanKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    const now = performance.now();
    const gap = now - lastKey.current;
    lastKey.current = now;
    if (gap < 40) burst.current = true;
    if (gap > 80) burst.current = false;
    if (event.key === "Enter" && burst.current) {
      event.preventDefault();
      burst.current = false;
      void execute();
    }
  }

  async function recordOverride() {
    if (!result?.auditId) return;
    const saved = await overrideScan(result.auditId, managerId, reason);
    setOverrideNote(saved.ok ? `Override recorded. The original verdict stays ${result.verdict}.` : saved.error ?? "Override was not recorded.");
  }

  return {
    session, scenarios, storeId, chooseStore, cashierId, setCashierId, registerId, setRegisterId,
    payload, setPayload, frontText, setFrontText, front, setFront, hint, setHint, blocked, setBlocked,
    result, gate, gateCode, busy, overrideNote, managerId, setManagerId, reason, setReason, applyScenario, execute, onScanKey, recordOverride, clearScan,
  };
}

function StoreSelect({ storeId, onChange, stores }: { storeId: string; onChange: (id: string) => void; stores: { id: string; name: string; moduleEnabled: boolean }[] }) {
  return (
    <label>
      Store
      <select data-testid="store-select" value={storeId} onChange={(event) => onChange(event.target.value)}>
        {stores.map((store) => (
          <option key={store.id} value={store.id}>{store.name}{store.moduleEnabled ? "" : " (off)"}</option>
        ))}
      </select>
    </label>
  );
}

function Desk({ embed }: { embed: boolean }) {
  const asOf = useMemo(() => todayIso(), []);
  const desk = useDesk(asOf);
  const groups = [...new Set(desk.scenarios.map((scenario) => scenario.group))];
  const frontBlocked = desk.blocked || desk.hint === "military" || !!desk.result?.frontCaptureBlocked;
  return (
    <div className={embed ? "embed-grid" : "desk"}>
      <div className="capture">
        <MobileScan
          frontBlocked={frontBlocked}
          busy={desk.busy}
          onRescan={desk.clearScan}
          onVerify={(payload, frontText, scanScope) => {
            const military = looksLikeMilitary(payload);
            const backOnly = scanScope === "back";
            desk.setPayload(payload);
            desk.setHint(military ? "military" : "auto");
            desk.setBlocked(military);
            if (military || backOnly) {
              desk.setFront({});
              desk.setFrontText("");
            } else if (frontText !== undefined) {
              desk.setFrontText(frontText);
            }
            void desk.execute({
              payload,
              front: military || backOnly || frontText === undefined ? undefined : desk.front,
              frontText: military || backOnly || frontText === undefined ? undefined : frontText,
              hint: military ? "military" : "auto",
              blocked: military,
              scanScope: backOnly ? "back" : "full",
            });
          }}
        />
        <div className="bench-only">
        <div className="meta">
          <StoreSelect storeId={desk.storeId} onChange={desk.chooseStore} stores={desk.session.stores} />
          <label>Cashier<input data-testid="cashier-id" value={desk.cashierId} onChange={(event) => desk.setCashierId(event.target.value)} /></label>
          <label>Register<input data-testid="register-id" value={desk.registerId} onChange={(event) => desk.setRegisterId(event.target.value)} /></label>
          <label>
            Document
            <select data-testid="document-hint" value={desk.hint} onChange={(event) => {
              const next = event.target.value as DocumentHint;
              desk.setHint(next);
              if (next === "military") {
                desk.setBlocked(true);
                desk.setFront({});
                desk.setFrontText("");
              } else desk.setBlocked(false);
            }}>
              <option value="auto">Auto</option>
              <option value="aamva">Driver license barcode</option>
              <option value="mrz">Passport MRZ</option>
              <option value="military">U.S. military ID</option>
              <option value="mexico">Mexico INE</option>
            </select>
          </label>
        </div>
        {embed ? (
          <label>
            Synthetic scan
            <select data-testid="embed-samples" defaultValue="" onChange={(event) => {
              const scenario = desk.scenarios.find((item) => item.id === event.target.value);
              if (scenario) desk.applyScenario(scenario);
            }}>
              <option value="" disabled>Choose a test scan</option>
              {desk.scenarios.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenario.label}</option>)}
            </select>
          </label>
        ) : null}
        <label>
          Scanner wedge
          <textarea data-testid="scan-input" value={desk.payload} onChange={(event) => desk.setPayload(event.target.value)} onKeyDown={desk.onScanKey} placeholder="Focus here and scan the PDF417 or MRZ. Enter from a wedge submits." />
        </label>
        <div className="row">
          <button type="button" data-testid="verify-button" onClick={() => void desk.execute()} disabled={desk.busy}>{desk.busy ? "Checking" : "Verify"}</button>
          <button type="button" onClick={() => { desk.setPayload(""); desk.setFront({}); desk.setFrontText(""); desk.setBlocked(desk.hint === "military"); }}>Clear</button>
        </div>
        <FrontCapture blocked={frontBlocked} front={desk.front} frontText={desk.frontText} onFront={desk.setFront} onText={desk.setFrontText} />
        {!embed ? (
          <div className="samples">
            {groups.map((group) => (
              <section key={group}>
                <h3>{group}</h3>
                <div className="chips">
                  {desk.scenarios.filter((scenario) => scenario.group === group).map((scenario) => (
                    <button type="button" key={scenario.id} data-testid={`sample-${scenario.id}`} onClick={() => desk.applyScenario(scenario)}>{scenario.label}</button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : null}
        </div>
      </div>
      <div className="decision">
        <Verdict result={desk.gate ? null : desk.result} gate={desk.gate} gateCode={desk.gateCode} />
        <div className="bench-only">
          <Checks checks={desk.result?.checks ?? []} />
          <Override result={desk.result} note={desk.overrideNote} managerId={desk.managerId} reason={desk.reason} onManager={desk.setManagerId} onReason={desk.setReason} onSubmit={() => void desk.recordOverride()} />
          {embed ? null : <Skip storeId={desk.storeId} cashierId={desk.cashierId} registerId={desk.registerId} />}
        </div>
      </div>
    </div>
  );
}

function Override({ result, note, managerId, reason, onManager, onReason, onSubmit }: { result: ScanResult | null; note: string; managerId: string; reason: string; onManager: (value: string) => void; onReason: (value: string) => void; onSubmit: () => void }) {
  if (!result?.auditId) return null;
  return (
    <section className="override">
      <h3>Manager override</h3>
      <p>The original {result.verdict} stays on the audit row. This records who accepted the exception and why.</p>
      <div className="row">
        <label>Manager<input data-testid="manager-id" value={managerId} onChange={(event) => onManager(event.target.value)} /></label>
        <label>Reason<input data-testid="override-reason" value={reason} onChange={(event) => onReason(event.target.value)} /></label>
        <button type="button" data-testid="override-submit" onClick={onSubmit}>Record override</button>
      </div>
      {note ? <p data-testid="override-recorded">{note}</p> : null}
    </section>
  );
}

function Skip({ storeId, cashierId, registerId }: { storeId: string; cashierId: string; registerId: string }) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  return (
    <section className="override">
      <h3>Skipped check</h3>
      <div className="row">
        <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <button type="button" data-testid="skip-check" onClick={() => void skipScan(storeId, cashierId, registerId, reason).then((saved) => setNote(saved.ok ? "Skip recorded for VIZION EYE." : saved.error ?? "Skip was not recorded."))}>Record skip</button>
      </div>
      {note ? <p>{note}</p> : null}
    </section>
  );
}

function RulesPage() {
  const session = useSession();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const needle = query.trim().toLowerCase();
  const rows = session.rules.jurisdictions.filter((row) => {
    if (!needle) return true;
    return [row.code, row.name, row.country, row.kind, ...row.iins, row.documentNumber.description].join(" ").toLowerCase().includes(needle);
  });
  const checks = listActiveChecks(session.rules);
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h2>Rules pack {session.rules.manifest.version}</h2>
          <p>Jurisdiction numbers, document patterns, and counterfeit checks. Editing the JSON and importing it reloads the engine without a code change.</p>
        </div>
        <div className="row">
          <button type="button" data-testid="rules-export" onClick={() => download("vizion-id-rules.json", JSON.stringify(session.rules, null, 2))}>Export JSON</button>
          <label className="file">
            Import JSON
            <input data-testid="rules-import" type="file" accept="application/json,.json" onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void file.text().then(async (text) => {
                const saved = await importRules(JSON.parse(text));
                setMessage(saved.ok ? "Rules pack imported." : saved.error ?? "Rules pack was rejected.");
              }).catch(() => setMessage("That file is not JSON."));
            }} />
          </label>
        </div>
      </header>
      {message ? <p className="note">{message}</p> : null}
      <label className="search">
        Search jurisdictions
        <input data-testid="rules-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="California, 636014, passport" />
      </label>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Jurisdiction</th><th>IIN</th><th>Document number</th><th>Front photo</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.code} data-testid={`jurisdiction-${row.code}`}>
                <td>{row.code}</td>
                <td>{row.name}<small>{row.country} · {row.kind}</small></td>
                <td>{row.iins.join(", ") || "—"}</td>
                <td>{row.documentNumber.description}<small>{row.documentNumber.patterns.join(" ")}</small></td>
                <td>{row.frontPhotoAllowed ? "Allowed" : "Blocked"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Active checks</h3>
      <ul className="signatures" data-testid="signature-list">
        {checks.map((check) => <li key={`${check.source}-${check.id}`}><strong>{check.id}</strong> {check.summary}</li>)}
      </ul>
    </div>
  );
}

function AuditPage() {
  const session = useSession();
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h2>Compliance audit</h2>
          <p>Verdict, age bracket, issuer, and document type only. Names, dates of birth, document numbers, addresses, and images are not written here.</p>
        </div>
      </header>
      <div className="table-wrap">
        <table data-testid="audit-table">
          <thead><tr><th>When</th><th>Store</th><th>Verdict</th><th>Age</th><th>Issuer</th><th>Document</th><th>Flags</th><th>Override</th></tr></thead>
          <tbody>
            {session.audit.map((row) => <AuditRow key={row.id} row={row} />)}
          </tbody>
        </table>
        {session.audit.length ? null : <p className="empty">No scans in this session yet.</p>}
      </div>
    </div>
  );
}

function AuditRow({ row }: { row: AuditRecord }) {
  return (
    <tr data-testid="audit-row">
      <td>{row.at.replace("T", " ").slice(0, 19)}</td>
      <td>{row.storeId}<small>{row.cashierId} · {row.registerId}</small></td>
      <td>{row.verdict}</td>
      <td>{row.ageBracket}</td>
      <td>{row.issuer}</td>
      <td>{row.documentType}</td>
      <td>{row.flagIds.join(", ") || "—"}</td>
      <td>{row.override ? `${row.override.managerId}: ${row.override.reason}` : "—"}</td>
    </tr>
  );
}

function StoresPage() {
  const session = useSession();
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h2>Board and store activation</h2>
          <p>Each ABC board turns the module on for its own stores. A disabled store cannot verify an ID.</p>
        </div>
      </header>
      <div className="store-grid">
        {session.stores.map((store) => (
          <article key={store.id}>
            <p className="kicker">{store.boardId}</p>
            <h3>{store.name}</h3>
            <p data-testid={`store-status-${store.id}`}>{store.moduleEnabled ? "Enabled" : "Disabled"} · age {store.ageThreshold}+</p>
            <button type="button" data-testid={`store-toggle-${store.id}`} onClick={() => void toggleStore(store.id, !store.moduleEnabled)}>
              {store.moduleEnabled ? "Turn module off" : "Turn module on"}
            </button>
          </article>
        ))}
      </div>
    </div>
  );
}

function download(name: string, contents: string) {
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function Shell({ children }: { children: ReactNode }) {
  const session = useSession();
  const path = usePath();
  return (
    <>
      <header className="top">
        <Wordmark />
        <div className="top-meta">
          <span data-testid="transport">{transportLabel(session.mode)}</span>
          <span data-testid="rules-version">{session.rules.manifest.version}</span>
          <BenchToggle />
          <SignOut />
        </div>
      </header>
      <div className="frame">
        <nav>
          <a href="/#camera">Camera</a>
          <a href="/" aria-current={path === "/" ? "page" : undefined}>Test bench</a>
          <a href="/embed" aria-current={path === "/embed" ? "page" : undefined}>POS embed</a>
          <a href="/rules" aria-current={path === "/rules" ? "page" : undefined}>Rules</a>
          <a href="/audit" aria-current={path === "/audit" ? "page" : undefined}>Audit</a>
          <a href="/stores" aria-current={path === "/stores" ? "page" : undefined}>Stores</a>
        </nav>
        <main>{children}</main>
      </div>
    </>
  );
}

export function App() {
  const path = usePath();
  useEffect(() => {
    document.body.dataset.screen = path === "/embed" ? "embed" : "console";
  }, [path]);
  const page = path === "/rules" ? <RulesPage /> : path === "/audit" ? <AuditPage /> : path === "/stores" ? <StoresPage /> : <Desk embed={false} />;
  const screen = path === "/embed" ? (
    <div className="embed-app">
      <header className="top">
        <Wordmark />
          <div className="top-meta">
            <Transport />
            <BenchToggle />
            <SignOut />
            <a href="/">Full console</a>
          </div>
      </header>
      <main><Desk embed /></main>
    </div>
  ) : <Shell>{page}</Shell>;
  return <AuthGate embed={path === "/embed"}>{screen}</AuthGate>;
}

function Transport() {
  const session = useSession();
  return <span data-testid="transport">{transportLabel(session.mode)}</span>;
}

function BenchToggle() {
  const [open, setOpen] = useState(false);
  const path = usePath();
  useEffect(() => {
    document.body.dataset.bench = open ? "open" : "scan";
  }, [open]);
  return (
    <button
      type="button"
      className="bench-toggle"
      data-testid="bench-toggle"
      aria-expanded={open}
      onClick={() => {
        if (open) {
          setOpen(false);
          if (path !== "/" && path !== "/embed") {
            window.history.pushState({}, "", "/");
            window.dispatchEvent(new PopStateEvent("popstate"));
          }
        } else setOpen(true);
      }}
    >
      {open ? "Scan ID" : "Menu"}
    </button>
  );
}

function SignOut() {
  const session = useSession();
  if (session.auth !== "signed-in") return null;
  return <button type="button" data-testid="sign-out" onClick={() => void logout()}>Sign out</button>;
}

function LoginScreen() {
  const session = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (session.auth === "checking") {
    return (
      <section className="login-card" data-testid="login-checking">
        <Wordmark />
        <p>Checking sign-in…</p>
      </section>
    );
  }
  if (session.auth === "misconfigured") {
    return (
      <section className="login-card" data-testid="login-misconfigured">
        <Wordmark />
        <h2>Sign-in is not ready</h2>
        <p>Sign-in is turned on, but this server is missing its login settings. An operator needs to set them in the host environment. Nothing was stored.</p>
      </section>
    );
  }

  async function submit() {
    setBusy(true);
    setError("");
    const result = await login(username, password);
    setPassword("");
    setBusy(false);
    if (!result.ok) setError(result.error ?? "Those credentials were not accepted.");
  }

  return (
    <section className="login-card" data-testid="login-form">
      <Wordmark />
      <h2>Sign in</h2>
      <p>This register is locked until you sign in. Scans and photos are still discarded after they are read.</p>
      <label>
        Username
        <input data-testid="login-user" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} />
      </label>
      <label>
        Password
        <input data-testid="login-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void submit(); }} />
      </label>
      {error ? <p className="note" data-testid="login-error">{error}</p> : null}
      <button type="button" className="camera-go" data-testid="login-submit" disabled={busy} onClick={() => void submit()}>{busy ? "Checking" : "Sign in"}</button>
    </section>
  );
}

function AuthGate({ embed, children }: { embed: boolean; children: ReactNode }) {
  const session = useSession();
  if (session.auth === "open" || session.auth === "signed-in") return <>{children}</>;
  return (
    <div className={embed ? "embed-app" : "login-wrap"}>
      <LoginScreen />
    </div>
  );
}
