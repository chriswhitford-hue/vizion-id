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

`npm start` builds the UI and serves it from the API. Open `http://<store-server>:8787/embed` in the POS WebView2 or browser on that machine or the store LAN.

`npm run typecheck` checks the engine, the API, and the UI.

## What a scan returns

`PASS`, `REVIEW`, or `FAIL`, with confidence, calculated age, the 21+ result, expiration, document type, jurisdiction, and one line per check. A failed check never auto-accuses the customer. The cashier message tells the register to rescan or hold the sale for a manager.

The engine covers AAMVA PDF417 versions 1–10 for all 50 states, DC, U.S. territories, and Canadian provinces and territories, ICAO 9303 TD1/TD2/TD3, U.S. military CAC/USID barcodes, and Mexico INE/IFE and matrícula consular.

## Front of the card

The cashier can enter front fields, paste local OCR text, or take a camera snapshot. The snapshot is read in memory and discarded. Nothing is written to disk, the audit log, or the request log. Critical mismatches on date of birth, document number, expiration, last name, or jurisdiction fail the scan. OCR look-alikes and address formatting stay a review.

Selecting or detecting a U.S. military ID disables front-photo capture and shows the 18 U.S.C. § 701 notice. Any front image on that request is dropped before matching.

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
| `GET` | `/api/v1/health` | `{ "product": "vizion-id", "offline": true }` |

`POST /api/v1/verify` also returns a `vizion-eye.v1` event. Repeated failures, overrides, and skipped checks get their own event types. The process does not transmit those events.

Browser origins are reflected only for localhost and private LAN hosts.

## Rules pack

`rules/manifest.json`, `rules/jurisdictions.json`, `rules/aamva-version-windows.json`, and `rules/counterfeit-signatures.json` are the source of truth. `rules/pack.json` is the combined export the import endpoint accepts. Every example must match its pattern. The API watches `rules/` and `data/rules/` and keeps the previous pack if a file fails validation.

## POS embed

The register embeds `http://<store-server>:8787/embed`. That page is served by the store API. A USB keyboard-wedge scanner types into the scan box and submits on Enter. The same page includes the synthetic cases used by the test bench.
