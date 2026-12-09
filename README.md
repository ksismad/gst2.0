# gst-forge

A free, local GST toolkit for India. Zero dependencies, Node 20+, MIT licensed.

It computes GST exactly, validates GSTINs, builds GSTR-1 and GSTR-3B JSON,
calculates the GSTR-3B ITC set-off, keeps a client master, imports sales
registers and produces reports, and talks to the NIC e-invoice and e-way bill
APIs using **your own** credentials.

It also ships a browser workbench at `/` with invoice entry, client master,
reports and import/export. A licensed GSP/ASP API can sync returns through a
token session; there is no portal-password or CAPTCHA automation.

It does not file returns. You generate the JSON and upload it on
[gst.gov.in](https://www.gst.gov.in), which is free for every taxpayer.

---

## What this is not

- **Not affiliated with ClearTax.** No ClearTax code, endpoints, private data
  or scraped responses are used. Nothing here was extracted from their app.
- **Not a clone of a paid service.** Feature coverage below was mapped from
  ClearTax's *public* product page and help content plus public GST law and
  NIC's published schemas.
- **Not a filing intermediary.** No GSTN/GSP account, no reselling of access,
  no bypassing anyone's paywall.
- **Not tax advice.** Validate output before filing. Rates and due dates change
  by notification.

The reason is simple: GST computation is statutory, and the government APIs
are free. A free tool is buildable from public sources. Reproducing a vendor's
private API surface is not.

---

## Feature coverage

Mapped against the feature list on ClearTax's public GST product page.

| Capability | Status here | Notes |
| --- | --- | --- |
| GSTIN validation | ✅ | state code, PAN structure, base-36 check digit, structured errors |
| GSTIN generation | ✅ | checksum-valid values for tests and sandboxes |
| HSN/SAC + rate lookup | ✅ | longest-prefix lookup; import current CBIC data |
| Invoice tax computation | ✅ | intra/inter split, cess, discounts, tax-inclusive prices, s.170 round-off |
| Place of supply | ⚠️ | common goods/services rules with the legal basis returned; not every notification |
| GSTR-1 | ⚠️ | b2b, b2cl, b2cs, exp, cdnr, cdnur, nil, hsn, doc_issue |
| GSTR-3B | ✅ | 3.1(a)-(e), 4A/4B/4C, 5, plus set-off |
| ITC set-off (Table 4) | ✅ | s.49 / rule 88A ordering, CGST↔SGST blocked |
| E-invoice / IRN | ✅ | schema 1.1 payload builder + IRP client; local validation |
| E-way bill | ✅ | road payload builder + EWB client |
| Reverse charge | ✅ | invoice flag, 3.1(a)/3.1(d) handling |
| Multi-GSTIN operation | ✅ | stateless library; one call per GSTIN |
| Client / party master | ✅ | GSTIN-validated clients, profile/compliance fields, dashboard, CSV/JSON import/export, browser storage |
| Sales register CSV import | ✅ | one row per line; rows grouped by invoice number |
| Reports | ✅ | sales, rate-wise, HSN, party, type and month summaries |
| Workbench / dashboard | ✅ | `/` serves the browser UI and workspace totals |
| Portal session / return sync | ✅ | licensed GSP token API; bulk period sync and archive |
| Uploading / filing | ⚠️ | GSP draft upload + verify; final filing stays with the portal/provider |
| GSTR-2A/2B reconciliation | ✅ | 2B vs books matching, tolerance, duplicates, IMS plan |
| IMS actions | ⚠️ | action plan only; no IMS API calls |
| GSTR-9 / 9C | ✅ | preparation tables 4–9, 14, 18 and a 9C reconciliation workpaper |
| GSTR-4 / 6 / 7 / 8 | ✅ | composition, ISD, TDS and TCS preparation builders |
| ITC-04 / PMT-06 / DRC-03 | ✅ | job-work statement, challan and voluntary-payment workpapers |
| Form catalog | ✅ | 38 public forms with who/when/purpose and support flags |
| GL/ERP streaming | ❌ | not built |
| Deploy anywhere | ✅ | single Node server, Vercel function adapter, GitHub Actions |

Everything listed as ✅ is covered by the test suite.

---

## Quick start

No install step, no dependencies:

```bash
cd gst-forge

# Validate a GSTIN
node src/cli.js gstin 27AAGCB7383J1Z8

# Compute an invoice (prints exact paise facts and rupee totals)
node src/cli.js compute examples/invoice-b2b.json

# Build GSTR-1 JSON (--raw prints only the uploadable document)
node src/cli.js gstr1 examples/gstr1-input.json --raw > /tmp/gstr1.json

# Build GSTR-3B JSON plus the ITC set-off
node src/cli.js gstr3b examples/gstr3b-input.json

# Start the local HTTP API and workbench
node src/cli.js serve
# open http://127.0.0.1:8787/
```

The workbench has tabs for invoices, GSTR-1, GSTR-3B, ITC set-off, clients,
reports, import/export, GSTIN, HSN and the GSP portal session. Saved invoices
and clients stay in this browser's localStorage; nothing is uploaded.

Run the tests:

```bash
npm test
```

See [TESTING.md](TESTING.md) for CLI, API, mock IRP and e-way bill checks,
including negative cases and what the tests do not prove.

All amounts are integer paise internally (`BigInt`), so `19.99 × 18%` never
drifts. Documents expose rupee numbers with two decimals.

---

## Invoice input model

Any command that needs invoices accepts this shape. `computeInvoice()` returns
the same object with `lines[]`, `totals`, `placeOfSupply` and paise facts added.

```json
{
  "invoiceNumber": "INV/2026-27/0001",
  "invoiceDate": "2026-07-10",
  "invoiceType": "B2B",
  "supplierGstin": "27AAGCB7383J1Z8",
  "recipientGstin": "29AAACR5055K1Z3",
  "recipientName": "Example Buyer Trading Pvt Ltd",
  "placeOfSupply": "29",
  "reverseCharge": false,
  "lines": [
    {
      "description": "Industrial widget",
      "hsn": "8471",
      "uqc": "NOS",
      "quantity": 2,
      "unitPrice": "500.00",
      "discount": "0",
      "discountType": "amount",
      "rate": 18,
      "cessRate": 0
    }
  ]
}
```

- `invoiceType`: `B2B`, `B2C`, `EXPORT_WP`, `EXPORT_WOP`, `NIL`, `NONGST`.
- `placeOfSupply` accepts a GST state code (`"29"`), name or alias. If omitted,
  it is derived from the facts; if it cannot be derived the call fails instead
  of guessing.
- `quantity` allows three decimals; money allows two.
- `taxIncluded: true` backs the taxable value out of an inclusive price.
- There is no client-chosen "tax" field. Tax is always derived from rate and
  taxable value.
- Paise facts are `BigInt`. In your own code, call `jsonSafe(value)` before
  `JSON.stringify`; the CLI and HTTP API already do this.

Credit notes use the same shape plus `noteNumber`, `noteDate` and
`recipientGstin`, passed in `creditNotes` to `buildGstr1`.

---

## HTTP API

`node src/cli.js serve` binds `127.0.0.1:8787` by default.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/healthz` | liveness and provider configuration |
| GET | `/api/v1/features` | implemented / not implemented matrix |
| GET | `/api/v1/states` | GST state codes |
| GET | `/api/v1/hsn/:code` | HSN/SAC lookup |
| POST | `/api/v1/gstin/validate` | `{ "gstin": "..." }` |
| POST | `/api/v1/gstin/generate` | `{ "stateCode": "27", "pan": "AAGCB7383J" }` |
| POST | `/api/v1/tax/compute` | `{ "invoice": { ... } }` |
| POST | `/api/v1/gstr1/build` | `{ "gstin": "...", "fp": "072026", "invoices": [...] }` |
| POST | `/api/v1/gstr1/validate` | `{ "document": { ... } }` |
| POST | `/api/v1/gstr3b/build` | invoices, ITC, inward RCM |
| POST | `/api/v1/itc/setoff` | liability and credit heads |
| GET | `/api/v1/forms` | form catalog, support flags and preparable list |
| GET | `/api/v1/forms/:code` | one form with its builder name |
| POST | `/api/v1/forms/:code/build` | prepare GSTR-4, 6, 7, 8, 9, 9C, CMP-08, ITC-04, PMT-06 or DRC-03 |
| POST | `/api/v1/gstr9/build` | GSTR-9 preparation alias |
| POST | `/api/v1/gstr9c/reconcile` | GSTR-9C reconciliation alias |
| POST | `/api/v1/parties/validate` | `{ "gstin": "...", "legalName": "..." }` |
| POST | `/api/v1/parties/import` | `{ "csv": "gstin,legalName,..." }` |
| GET | `/api/v1/clients/schema` | client enums and completeness fields |
| POST | `/api/v1/clients/validate` | normalize and validate one client record |
| POST | `/api/v1/clients/import` | import a client-master CSV |
| POST | `/api/v1/clients/export` | render clients as CSV |
| POST | `/api/v1/clients/dashboard` | portfolio KPIs, per-client book totals, due calendar |
| POST | `/api/v1/clients/due-dates` | scheme-aware statutory dates for one client |
| POST | `/api/v1/clients/completeness` | score one record and list missing fields |
| POST | `/api/v1/import/invoices/csv` | `{ "csv": "invoiceNumber,..." }` |
| POST | `/api/v1/reports/sales` | `{ "invoices": [...] }` |
| GET | `/api/v1/gstn/session` | current GSP session |
| POST | `/api/v1/gstn/session` | `{ "gstin": "..." }` through a licensed GSP |
| DELETE | `/api/v1/gstn/session` | close the GSP session |
| GET | `/api/v1/gstn/returns/:type/:period` | download a return through the GSP |
| POST | `/api/v1/gstn/returns/:type/:period` | upload a prepared document |
| POST | `/api/v1/einvoice/irn` | generate IRN through configured IRP |
| POST | `/api/v1/einvoice/cancel` | cancel an IRN |
| GET | `/api/v1/einvoice/:irn` | fetch IRN details |
| POST | `/api/v1/ewaybill` | generate an e-way bill |
| GET | `/api/v1/due-dates?kind=GSTR3B&fp=072026` | general-scheme due date |

Example:

```bash
curl -s localhost:8787/api/v1/gstin/validate \
  -H 'content-type: application/json' \
  -d '{"gstin":"27AAGCB7383J1Z8"}'
```

Errors are `{ "error": { "code", "message", "details?" } }`. Semantic failures
return `422`; missing provider configuration returns `501` with remediation.

---

## E-invoice and e-way bill

Both adapters need credentials that belong to the taxpayer. Get them from the
NIC sandbox first, then production after onboarding.

```bash
export GST_IRP_BASE_URL=https://einv-apisandbox.nic.in
export GST_IRP_CLIENT_ID=...
export GST_IRP_CLIENT_SECRET=...
export GST_IRP_USERNAME=...
export GST_IRP_PASSWORD=...
export GST_IRP_APP_KEY=...          # exactly 32 bytes
export GST_IRP_ENCRYPTION=1         # optional

export GST_EWB_BASE_URL=https://ewb.gst.gov.in
export GST_EWB_USERNAME=...
export GST_EWB_PASSWORD=...
export GST_EWB_APP_KEY=...
```

Credentials are read from the environment per process and are never written
to disk.

The e-invoice **payload builder** follows the published schema 1.1 and is
safe to validate offline. The **transport encryption** is a documented
`aes-256-gcm-v1` envelope implemented in `src/providers/crypto.js`; NIC
versions its handshake and cipher per rollout, so confirm the current spec and
put the right envelope in place before pointing at production. Base URL and
paths are configuration for exactly this reason.

Test the whole flow without NIC access:

```bash
node src/cli.js mock-nic --port 4100
```

The mock is a test double, not NIC. It shares field names and validates
payloads so the adapters can be exercised end to end, including encryption.

---

## Clients, registers and reports

The client master is a local record, not a portal scrape. A client is one GSTIN
with its registration profile, constitution and filing scheme, contacts,
places of business, bank accounts, authorised signatories and notes.
`buildClient()` checks the GSTIN, derives state and PAN, and keeps missing
facts explicit instead of guessing them. The workbench shows the client book as
a dashboard: portfolio KPIs, a searchable master list, a profile/compliance/
records/people/notes detail panel, completeness scoring, a portfolio filing
calendar, and CSV/JSON import and export. Existing GSTINs merge instead of
duplicating. Store clients in the browser workbench or import a CSV:

```csv
gstin,legalName,tradeName,constitution,status,scheme,aggregateTurnover,registrationDate,address1,city,stateCode,pincode,contactName,email,phone,tags
29AAACR5055K1Z3,Example Buyer Trading Pvt Ltd,Example Buyer,private_limited,active,regular,35000000,2021-04-01,5 Industrial Layout,Bengaluru,29,560001,Asha Rao,buyer@example.test,+91 80 1234 5678,buyer|priority
```

Completeness is weighted across legal name, constitution, registration date,
principal address, a reachable contact, turnover, bank account, signatory and
scheme. Due dates follow the recorded scheme: monthly GSTR-1/3B, QRMP IFF and
quarterly returns, CMP-08 and GSTR-4 for composition, and the annual return.
They are general statutory dates, so confirm extensions on the portal.

A sales register is one row per invoice line. Rows sharing an invoice number are
grouped into one invoice:

```csv
invoiceNumber,invoiceDate,invoiceType,supplierGstin,recipientGstin,placeOfSupply,description,hsn,uqc,quantity,unitPrice,rate
INV/2026-27/0100,2026-07-10,B2B,27AAGCB7383J1Z8,29AAACR5055K1Z3,29,Industrial widget,8471,NOS,2,500.00,18
```

`POST /api/v1/import/invoices/csv` returns the raw invoices plus their computed
form. `POST /api/v1/reports/sales` returns totals, rate-wise, HSN-wise,
party-wise, type-wise and month-wise rows. The workbench can export any report
or the whole workspace as CSV/JSON.

## Annual and special returns

The workbench catalogues the public GST form set and prepares the forms that
can be computed from figures you already keep. `GET /api/v1/forms` returns
each form with who files it, its frequency, purpose, due date, and whether this
tool can build, download or upload it.

```bash
# GSTR-9 from a year of GSTR-1 and GSTR-3B documents
curl -s localhost:8787/api/v1/gstr9/build \
  -H 'content-type: application/json' \
  -d '{"gstin":"27AAGCB7383J1Z8","fy":"2024-25","gstr1":{...},"gstr3b":{...},"taxPaid":{"igst":180}}'

# GSTR-4, CMP-08, GSTR-6/7/8, ITC-04, PMT-06 or DRC-03
curl -s localhost:8787/api/v1/forms/GSTR-4/build \
  -H 'content-type: application/json' \
  -d '{"gstin":"27AAGCB7383J1Z8","fy":"2024-25","outward":{"taxable":1000000}}'
```

Each builder returns a table-by-table preparation document with `valid`,
`errors`, `warnings`, `summary` and `notes`. GSTR-9 accepts `portalDocument`
to pass an existing offline-utility file through unchanged. GSTR-9C
reconciles audited turnover, tax and ITC with the GSTR-9 figures and records
differences and reasons; certification still needs a CA or CMA. The portal or
the licensed GSP owns the final upload schema.

## Portal sessions (GSP)

Automating a portal login with a taxpayer password and a CAPTCHA is not built:
that bypasses gst.gov.in's access control and would mean handling taxpayer
secrets. ClearTax can offer it because it is a licensed GSP/ASP with an
official GSTN API contract.

The lawful equivalent is implemented in `src/providers/gstn.js`: a token
session against a licensed provider. The taxpayer authorises the connection at
the provider; this tool receives a scoped token and never a portal password.

```bash
export GST_GSP_BASE_URL=https://your-gsp.example/api
export GST_GSP_CLIENT_ID=...
export GST_GSP_CLIENT_SECRET=...
```

```bash
curl -s -X POST localhost:8787/api/v1/gstn/session \
  -H 'content-type: application/json' -d '{"gstin":"27AAGCB7383J1Z8"}'

curl -s localhost:8787/api/v1/gstn/returns/GSTR1/072026

curl -s -X POST localhost:8787/api/v1/gstn/returns/GSTR1/072026 \
  -H 'content-type: application/json' \
  -d '{"document":{"gstin":"27AAGCB7383J1Z8","fp":"072026"}}'
```

The bundled mock exposes `/gsp/v1/token`, `/gsp/v1/sessions` and
`/gsp/v1/returns/...` so the flow can be exercised offline. It is a test double,
not a GSP or GSTN. Without a provider, the routes return `501` and the workbench
tells you to import portal downloads manually.

### Automated sync

Manual JSON round-trips are the fallback. Once a GSP session is configured, one
call walks a period range and does the boring part for you:

```bash
curl -s -X POST localhost:8787/api/v1/gstn/sync \
  -H 'content-type: application/json' \
  -d '{
    "gstin": "27AAGCB7383J1Z8",
    "from": "042026",
    "to": "072026",
    "returnTypes": ["GSTR1", "GSTR3B"]
  }'
```

Each item reports `DOWNLOADED`, `EMPTY`, `UPLOADED` or `FAILED`. Documents are
archived under `data/gstn/<gstin>/<TYPE>/<MMYYYY>.json`, and
`GET /api/v1/gstn/archive?gstin=...` lists them. To upload the draft built in the
workbench and verify it, add a single period and the document:

```bash
curl -s -X POST localhost:8787/api/v1/gstn/sync \
  -H 'content-type: application/json' \
  -d '{
    "gstin": "27AAGCB7383J1Z8",
    "from": "072026",
    "to": "072026",
    "returnTypes": ["GSTR1"],
    "drafts": [{"returnType":"GSTR1","period":"072026","document":{"gstin":"27AAGCB7383J1Z8","fp":"072026","b2b":[]}}]
  }'
```

The workbench exposes the same flow on the **Portal** tab. A sync copies what the
provider returns; filing status and legal validity stay the provider/portal
record.

### Endpoint overrides

Every GSP versions its paths, so the client accepts a JSON override instead of
requiring a code change:

```bash
export GST_GSP_PATHS='{"token":"/oauth/token","sessions":"/taxpayer/sessions","sessionById":"/taxpayer/sessions/{id}","returnByPeriod":"/returns/{type}/{period}"}'
```

Authentication style still has to match the provider's contract. If it does not,
add a provider adapter next to `src/providers/gstn.js`; do not put
provider-specific branches into the tax engine.

## Deploy on Vercel

The whole API is one request handler, so `api/index.js` plus `vercel.json` runs it
as a Node function and serves the workbench from the same origin.

```bash
npm i -g vercel          # or use the dashboard
vercel                    # preview deployment
vercel --prod             # production
```

Set these in **Project → Settings → Environment Variables**:

| Variable | Purpose |
| --- | --- |
| `GST_GSP_BASE_URL`, `GST_GSP_CLIENT_ID`, `GST_GSP_CLIENT_SECRET` | licensed provider credentials |
| `GST_GSP_PATHS` | optional endpoint templates |
| `GST_API_TOKEN` | protects provider routes on a public deployment |
| `GST_ARCHIVE_DIR` | writable mount for the archive; leave unset on Vercel |
| `GST_ARCHIVE_DISABLE` | `1` to return documents inline without archiving |

Two serverless facts matter:

1. **Sessions do not persist between invocations.** Send `gstin` with download,
   upload and sync requests; the handler opens a short session when needed.
2. **The filesystem is read-only and ephemeral.** On Vercel the sync returns
   documents inline and skips the disk archive. For a durable archive, mount a
   writable volume or write to object storage from `src/storage/archive.js`.

The function entry is side-effect free: `src/server.js` exports `dispatch` and
`startServer`, while `src/cli.js serve` starts the long-running server. Bundled
files resolve from `src/` relative to the module in normal ESM, and from
`process.cwd()` in the serverless bundle; set `GST_ROOT` if you start the server
from a different directory.

Git integration is the "realtime update" path: push to `main`, Vercel builds and
deploys, and `npm test` runs as the `vercel-build` script so a failing push does
not go live. To add GitHub Actions as a second check, grant the pushing account
the `workflow` scope and commit a workflow that runs `npm test`; the OAuth app
used for the current pushes cannot create workflow files.

Provider IP allow-lists are common — if your GSP requires one, add Vercel's
egress ranges or run the API on a host with a fixed IP instead.

## HSN / rate data

`src/data/hsn-sample.json` is a **small sample** so the tool runs offline. It
is not authoritative and will go stale. Import current CBIC data before filing:

```js
import { loadHsnFile } from './src/index.js';
const index = loadHsnFile('./rates.csv');
```

CSV columns: `hsn,description,rate,cessRate,unit`. Use JSON for descriptions
containing commas. Lookup matches the longest code prefix (2/4/6/8 digits).

---

## What is enforced

- GSTIN structure, state code and check digit.
- Place-of-supply consistency: intra-state cannot carry IGST; inter-state
  cannot carry CGST/SGST.
- B2CL threshold of ₹2,50,000 for inter-state B2C.
- Tax arithmetic within ₹1 per item, and invoice totals including round-off.
- Duplicate invoice numbers, missing HSN above ₹5 crore turnover, dates outside
  the return period.
- E-invoice: seller/buyer GSTINs, 4/6/8-digit HSN, 1,000-item limit, PoS, totals.
- E-way bill: vehicle and distance for road, PIN codes, transporter GSTIN, HSN.
- ITC: reversal cannot exceed available credit; CGST credit never offsets SGST.

## Known limits

- GSTR-1 does not emit `at`, `txp`, `ecom` or `imp` sections yet.
- GSTR-9, 9C, 2A/2B reconciliation, IMS and ISD are not built.
- Portal sync needs a licensed GSP/ASP. There is no password or CAPTCHA
  automation, no credential store and no screen scraping.
- Place of supply covers the common rules, not every special notification;
  the returned `basis` tells you which rule fired and `confident: false` means
  facts were missing.
- Due dates are the general monthly/QRMP scheme, not extension notifications.
- No filing, no GSTN login, no credential storage, no telemetry.
- The HTTP API has no authentication because it is loopback-only. If you expose
  it beyond localhost, put your own auth and TLS in front of it.

---

## Design notes

- `src/domain/` owns tax facts: money, GSTIN, parties, rates, place of supply, engine.
- `src/documents/` owns return shapes, CSV registers, validation and reports.
- `src/providers/` owns NIC/GSP transport, crypto and the mock.
- `src/public/` is the browser workbench; it stores invoices and clients locally.
- `src/server.js` and `src/cli.js` are thin adapters over the same functions.

Parse boundary facts once, keep identity separate from display, and fail with a
code rather than a guess.

## License

MIT. See [LICENSE](LICENSE).
