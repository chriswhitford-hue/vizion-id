import { extractFrontFromImage, listActiveChecks, todayIso, type Check, type DocumentHint, type FrontFields } from "@cds/id-verify-core";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { getState, importRules, overrideScan, skipScan, subscribe, toggleStore, transportLabel, verifyScan, type AuditRecord, type VerifyOutcome } from "./client.js";
import { buildScenarios, type Scenario } from "./samples.js";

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
  return (
    <section className={`banner ${result.verdict.toLowerCase()}`} data-audit={result.auditId ?? ""}>
      <p className="kicker">{result.documentTypeLabel}</p>
      <h2 data-testid="verdict">{result.verdict}</h2>
      <p data-testid="cashier-message">{result.cashierMessage}</p>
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
  const fileRef = useRef<HTMLInputElement>(null);

  async function takePhoto() {
    setNote("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setNote("This register has no camera. Enter the front fields or paste OCR text. Nothing was saved.");
      return;
    }
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const video = document.createElement("video");
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const context = canvas.getContext("2d");
      context?.drawImage(video, 0, 0);
      const pixels = context?.getImageData(0, 0, canvas.width, canvas.height);
      if (pixels) {
        const extracted = await extractFrontFromImage(pixels.data, canvas.width, canvas.height);
        pixels.data.fill(0);
        context?.clearRect(0, 0, canvas.width, canvas.height);
        if (extracted.text) onText(extracted.text);
        setNote(extracted.text ? "Front text was read locally and the snapshot was discarded." : "The snapshot was discarded. No local OCR engine is registered, so nothing was read and nothing was saved.");
      }
    } catch {
      setNote("The camera could not be opened. Enter the front fields instead. Nothing was saved.");
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
    }
  }

  async function onFile(file: File) {
    setNote("");
    if (file.type.startsWith("text") || file.name.toLowerCase().endsWith(".txt")) {
      onText(await file.text());
      setNote("OCR text loaded. The file was not stored.");
      return;
    }
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context?.drawImage(bitmap, 0, 0);
    const pixels = context?.getImageData(0, 0, canvas.width, canvas.height);
    bitmap.close();
    if (pixels) {
      const extracted = await extractFrontFromImage(pixels.data, canvas.width, canvas.height);
      pixels.data.fill(0);
      context?.clearRect(0, 0, canvas.width, canvas.height);
      if (extracted.text) onText(extracted.text);
      setNote(extracted.text ? "Front text was read locally and the image was discarded." : "The image was discarded. No local OCR engine is registered, so nothing was read and nothing was saved.");
    }
    if (fileRef.current) fileRef.current.value = "";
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
      <div className="row">
        <button type="button" data-testid="front-camera" onClick={() => void takePhoto()}>Camera snapshot</button>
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

  function chooseStore(id: string) {
    setStoreId(id);
    sessionStorage.setItem("vizion-id-store", id);
  }

  async function execute(next?: { payload: string; front?: FrontFields; frontText?: string; hint: DocumentHint; blocked: boolean }) {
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
      front: current.blocked ? undefined : compactFront(current.front),
      frontText: current.blocked || !current.frontText?.trim() ? undefined : current.frontText,
      documentHint: current.hint,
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
    result, gate, gateCode, busy, overrideNote, managerId, setManagerId, reason, setReason, applyScenario, execute, onScanKey, recordOverride,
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
  return (
    <div className={embed ? "embed-grid" : "desk"}>
      <div className="capture">
        <div className="meta">
          <StoreSelect storeId={desk.storeId} onChange={desk.chooseStore} stores={desk.session.stores} />
          <label>Cashier<input data-testid="cashier-id" value={desk.cashierId} onChange={(event) => desk.setCashierId(event.target.value)} /></label>
          <label>Register<input data-testid="register-id" value={desk.registerId} onChange={(event) => desk.setRegisterId(event.target.value)} /></label>
          <label>
            Document
            <select value={desk.hint} onChange={(event) => {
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
        <FrontCapture blocked={desk.blocked || desk.hint === "military" || !!desk.result?.frontCaptureBlocked} front={desk.front} frontText={desk.frontText} onFront={desk.setFront} onText={desk.setFrontText} />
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
      <div className="decision">
        <Verdict result={desk.gate ? null : desk.result} gate={desk.gate} gateCode={desk.gateCode} />
        <Checks checks={desk.result?.checks ?? []} />
        <Override result={desk.result} note={desk.overrideNote} managerId={desk.managerId} reason={desk.reason} onManager={desk.setManagerId} onReason={desk.setReason} onSubmit={() => void desk.recordOverride()} />
        {embed ? null : <Skip storeId={desk.storeId} cashierId={desk.cashierId} registerId={desk.registerId} />}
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
        </div>
      </header>
      <div className="frame">
        <nav>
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
  if (path === "/embed") {
    return (
      <div className="embed-app">
        <header className="top">
          <Wordmark />
          <div className="top-meta">
            <Transport />
            <a href="/">Full console</a>
          </div>
        </header>
        <main><Desk embed /></main>
      </div>
    );
  }
  const page = path === "/rules" ? <RulesPage /> : path === "/audit" ? <AuditPage /> : path === "/stores" ? <StoresPage /> : <Desk embed={false} />;
  return <Shell>{page}</Shell>;
}

function Transport() {
  const session = useSession();
  return <span data-testid="transport">{transportLabel(session.mode)}</span>;
}
