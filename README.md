# VIZION ID

Offline age and document verification for POS VIZION, BOSS VIZION, BOSS Tablet POS, and BOSS BOOKS. Carolina Data Systems (CDS Group, Inc.) enables it per ABC board and per store. The engine parses the scan on the register. It does not call the network at verification time, and it does not store ID images.

Proprietary software of CDS Group, Inc.

## Run it

```bash
npm install
npm test
npm run dev
```

`npm run dev` starts the local API on `0.0.0.0:8787` and the cashier UI on `0.0.0.0:5173`. The UI proxies `/api` to the API.

Production is one Node process. Build the UI, then start the server. It binds to `0.0.0.0` on `PORT` (or `8787`) and serves the cashier UI, `/embed`, and `/api/v1/*`.

```bash
npm run build
npm start
```

`GET /health` returns `200` and `{ "ok": true, "status": "ok", "product": "vizion-id" }`. Open `http://<store-server>:8787/` or `http://<store-server>:8787/embed`.

`npm run typecheck` checks the engine, the API, and the UI.

## What a scan returns

`PASS`, `REVIEW`, or `FAIL`, with confidence, calculated age, the 21+ result, expiration, document type, jurisdiction, and one line per check. A failed check never auto-accuses the customer. The cashier message tells the register to rescan or hold the sale for a manager.

The engine covers AAMVA PDF417 versions 1–10 for all 50 states, DC, U.S. territories, and Canadian provinces and territories, ICAO 9303 TD1/TD2/TD3, U.S. military CAC/USID barcodes, and Mexico INE/IFE and matrícula consular.

## Front of the card

The cashier can enter front fields, paste local OCR text, or take a camera snapshot. The snapshot is read in memory and discarded. Nothing is written to disk, the audit log, or the request log. Critical mismatches on date of birth, document number, expiration, last name, or jurisdiction fail the scan. OCR look-alikes and address formatting stay a review.

Selecting or detecting a U.S. military ID disables front-photo capture and shows the 18 U.S.C. § 701 notice. Any front image on that request is dropped before matching.

## Phone camera

On a phone, sign-in opens a Scan ID screen. The test bench, paste box, document picker, and Rules / Audit / Stores tabs stay behind Menu. A wider window still shows the full bench.

Scan ID opens the rear camera (`facingMode: environment`, inline playback, 1920×1080 when the phone allows it). A card-shaped frame stays grey until the barcode or MRZ is in view, then turns green and captures on its own. PDF417 is decoded with `zxing-wasm` in the browser. iOS Safari has no `BarcodeDetector`, so the decoder does not depend on it. Take photo uses the native camera (`capture="environment"`) when glare makes the live picture hard to read. The document type and issuing jurisdiction are detected from that scan. There is no document-type picker on the phone.

The front step uses the same frame. It stays grey until all four card edges sit in the guide and the printed text is sharp, then turns green, reads the print with `tesseract.js`, and compares it to the barcode. Rescan Back Barcode returns to the barcode camera in one tap. The pixels are wiped as soon as the text is read. Nothing is uploaded to an OCR service. The WASM, worker, and English traineddata are served from `/vision/` on this same host.

A U.S. military barcode skips the front camera and shows the 18 U.S.C. § 701 notice. Live camera requires HTTPS. If permission is denied, or the page is not a secure context, the screen explains how to allow the camera in Safari and keeps Take Photo available.

## API

All routes are local. A store with the module turned off receives `403` and `MODULE_DISABLED`.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/verify` | Verify a barcode or MRZ. Optional `front` or `frontText`. |
| `POST` | `/api/v1/verify/override` | Record a manager id and reason. The original verdict stays. |
| `POST` | `/api/v1/verify/skip` | Record a skipped check for VIZION EYE. |
| `GET` | `/api/v1/rules` | Active rules pack. |
| `POST` | `/api/v1/rules/import` | Replace the pack when the JSON validates. |
| `GET` | `/api/v1/audit` | Privacy log: verdict, age bracket, issuer, document type, time, cashier, store. |
| `GET` | `/api/v1/stores` | Boards and the module switch. |
| `PUT` | `/api/v1/stores/:id` | `{ "moduleEnabled": true }` |
| `GET` | `/health` | Public process check. `200` and `{ "ok": true, "product": "vizion-id" }`. |
| `GET` | `/api/v1/health` | `{ "product": "vizion-id", "offline": true }` |
| `POST` | `/api/v1/auth/login` | Start a signed session. |
| `POST` | `/api/v1/auth/logout` | Clear the session cookie. |
| `GET` | `/api/v1/auth/me` | Whether this register requires a sign-in. |
| `POST` | `/IDCheckWS/IDCheckWS.asmx` | POS VIZION Intellicheck SOAP 1.1 `ProcessData`. |
| `POST` | `/IDCheckWS.asmx` | Same SOAP call, on the short path. |

## Sign-in

Leave `VIZION_ID_AUTH_ENABLED` unset or set it to `0` on a store register. The cashier screen opens without a password, which is the offline and local mode.

Set `VIZION_ID_AUTH_ENABLED` to `1` on the hosted deployment. The server then requires `VIZION_ID_ADMIN_USER`, `VIZION_ID_ADMIN_PASSWORD`, and `VIZION_ID_SESSION_SECRET`. The session secret must be at least 16 characters. Put those values only in the host environment. If any of them is missing, every `/api/v1/*` route returns `503` and the page explains that sign-in is not ready. `GET /health` stays public so the platform can check the process.

Any other value of `VIZION_ID_AUTH_ENABLED` is also a configuration error. A signed `HttpOnly` `SameSite=Lax` cookie is issued only after the username and password match. The cookie is marked `Secure` when the request arrives as HTTPS, including behind a proxy that sets `X-Forwarded-Proto`. The password is not written to the cookie, the audit log, or the response.

`POST /api/v1/verify` also returns a `vizion-eye.v1` event. Repeated failures, overrides, and skipped checks get their own event types. The process does not transmit those events.

Browser origins are reflected only for localhost and private LAN hosts.

## POS VIZION Intellicheck

POS VIZION does not need a code change. In `POS Setup > Intellicheck`, change only the API key and the endpoint URL.

- **API Key:** one value from `VIZION_ID_INTELLICHECK_API_KEYS`
- **Endpoint URL:** `https://<host>/IDCheckWS/IDCheckWS.asmx`

On the hosted service that URL is `https://vizion-id.onrender.com/IDCheckWS/IDCheckWS.asmx`. `POST /IDCheckWS.asmx` accepts the same call. The register sends `Content-Type: text/xml; charset=utf-8` and `SOAPAction: http://icmobil.com/IDCheckWS/ProcessData`. The key travels in `<apiKey>`. This path does not use the cashier sign-in cookie.

`VIZION_ID_INTELLICHECK_API_KEYS` is a comma-separated list in the host environment. If it is unset, or the key does not match, the service returns HTTP 401 and POS treats the scan as failed. A recognized license returns `DocumentProcessOK` with `Expired` of `Yes` or `No`. A corrupt or truncated barcode returns `DocumentProcessBadRead`. A readable barcode that is not an ID, such as a product code or a URL, returns `DocumentProcessUnknown`.

Do not put a real API key in the repository, the blueprint, or this document. The service does not write the API key, the barcode, or the SOAP response to the log.

## Rules pack

`rules/manifest.json`, `rules/jurisdictions.json`, `rules/aamva-version-windows.json`, and `rules/counterfeit-signatures.json` are the source of truth. `rules/pack.json` is the combined export the import endpoint accepts. Every example must match its pattern. The API watches `rules/` and `data/rules/` and keeps the previous pack if a file fails validation.

## POS embed

The register embeds `http://<store-server>:8787/embed`. That page is served by the same Node process as the API. A USB keyboard-wedge scanner types into the scan box and submits on Enter. The same page includes the synthetic cases used by the test bench.

On Render, `render.yaml` builds with `npm ci --include=dev && npm run build` and starts with `npm start` in Virginia. The health check path is `/health`. There is no database. The Blueprint turns sign-in on and leaves the username and password for the dashboard; Render generates the session secret. Do not put those values in the repository, a `.env` file, or this document.
