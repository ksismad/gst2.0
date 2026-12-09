# Testing gst-forge

Two layers: the automated suite (no network, no credentials) and manual
end-to-end checks against the local mock NIC.

## 1. Automated suite

```bash
cd /workspaces/gst-forge
npm test
```

Expected: `55` tests pass, `0` fail, under about 2 seconds.

| File | Proves |
| --- | --- |
| `test/gstin.test.js` | checksum, state/PAN parsing, normalisation, error codes |
| `test/tax-engine.test.js` | intra/inter split, cess, discounts, tax-inclusive, round-off, place of supply, JSON-safe output |
| `test/gstr1.test.js` | b2b/b2cl/b2cs/exp/nil/cdnr/hsn, duplicate detection, tax-split validation, HSN requirement |
| `test/gstr3b.test.js` | 3.1 derivation, RCM, ITC reversal limits, s.49 set-off ordering |
| `test/providers.test.js` | e-invoice/EWB payloads, IRP generate/get/cancel, encrypted transport, EWB client |
| `test/api.test.js` | HTTP routes, 422/501/404 behaviour, due dates, round trips |

Run one file:

```bash
node --test test/tax-engine.test.js
```

The suite starts loopback servers on ephemeral ports and always closes them.

## 2. CLI checks

Valid GSTIN:

```bash
node src/cli.js gstin 27AAGCB7383J1Z8
```

Look for `"valid": true`, `"stateName": "Maharashtra"`, `"checksumOk": true`.

Tampered GSTIN (last character changed) must exit non-zero:

```bash
node src/cli.js gstin 27AAGCB7383J1Z9
echo "exit=$?"
```

Expect `"valid": false`, `"code": "CHECKSUM"`, `exit=1`.

Compute the example invoice:

```bash
node src/cli.js compute examples/invoice-b2b.json
```

Expect `valid: true`, `classification: "inter"`, taxable `1100`, IGST `198`,
grand total `1298`.

Build and re-validate GSTR-1:

```bash
node src/cli.js gstr1 examples/gstr1-input.json --raw > /tmp/gstr1.json
node src/cli.js gstr1-validate /tmp/gstr1.json
```

Expect `"valid": true` on both. The `--raw` output is the uploadable document.

Build GSTR-3B and the set-off:

```bash
node src/cli.js gstr3b examples/gstr3b-input.json
node src/cli.js itc-setoff examples/itc-setoff.json
node src/cli.js hsn 8471
node src/cli.js due-date GSTR3B 072026 1000000
```

Expect: 3B `valid: true`, outward taxable `2000`, cash payable `170`; set-off
cash `{ "igst": 0, "cgst": 0, "sgst": 20, "cess": 10 }`; HSN rate `18`;
due date `2026-08-20`.

## 3. HTTP API

Terminal 1:

```bash
node src/cli.js serve
```

Terminal 2:

```bash
curl -s localhost:8787/healthz
curl -s localhost:8787/api/v1/hsn/8471
curl -s localhost:8787/api/v1/gstin/validate \
  -H 'content-type: application/json' \
  -d '{"gstin":"27AAGCB7383J1Z8"}'
curl -s localhost:8787/api/v1/gstr1/build \
  -H 'content-type: application/json' \
  --data @examples/gstr1-input.json
```

Negative cases:

```bash
# Empty invoice -> 422 LINES_REQUIRED
curl -s -o /tmp/err.json -w '%{http_code}\n' localhost:8787/api/v1/tax/compute \
  -H 'content-type: application/json' \
  -d '{"invoice":{"invoiceType":"B2C","lines":[]}}'

# E-invoice without credentials -> 501 IRP_NOT_CONFIGURED
curl -s -o /tmp/err2.json -w '%{http_code}\n' localhost:8787/api/v1/einvoice/irn \
  -H 'content-type: application/json' \
  --data @examples/einvoice.json

# Unknown route -> 404
curl -s -o /dev/null -w '%{http_code}\n' localhost:8787/api/v1/nope
```

## 4. End-to-end e-invoice against the mock

The mock is a test double, not NIC. It validates payloads and supports
generate/get/cancel, including the encrypted envelope.

```bash
# terminal 1
node src/cli.js mock-nic --port 4100

# terminal 2
PORT=8788 \
GST_IRP_BASE_URL=http://127.0.0.1:4100 \
GST_IRP_CLIENT_ID=test-client \
GST_IRP_CLIENT_SECRET=test-secret \
GST_IRP_USERNAME=test \
GST_IRP_PASSWORD=test \
GST_IRP_APP_KEY=0123456789abcdef0123456789abcdef \
GST_IRP_ENCRYPTION=1 \
node src/server.js
```

Terminal 3:

```bash
curl -s -o /tmp/irn.json -w 'generate=%{http_code}\n' \
  localhost:8788/api/v1/einvoice/irn \
  -H 'content-type: application/json' --data @examples/einvoice.json

IRN=$(node -e "process.stdout.write(require('/tmp/irn.json').irn)")

curl -s -o /tmp/got.json -w 'get=%{http_code}\n' \
  "localhost:8788/api/v1/einvoice/$IRN"

curl -s -o /tmp/cancel.json -w 'cancel=%{http_code}\n' \
  localhost:8788/api/v1/einvoice/cancel \
  -H 'content-type: application/json' \
  -d "{\"irn\":\"$IRN\",\"reason\":\"4\",\"remark\":\"test\"}"
```

Expected: `generate=200`, `get=200`, `cancel=200`; status `ACT` then `CANC`.

The AppKey must be exactly 32 bytes. `GST_IRP_APP_KEY` above is the mock's
published test key; never reuse it for anything real.

## 5. End-to-end e-way bill against the mock

Same mock, add EWB environment variables to the server:

```bash
GST_EWB_BASE_URL=http://127.0.0.1:4100 \
GST_EWB_USERNAME=test \
GST_EWB_PASSWORD=test \
GST_EWB_APP_KEY=0123456789abcdef0123456789abcdef \
node src/server.js
```

```bash
curl -s localhost:8788/api/v1/ewaybill \
  -H 'content-type: application/json' \
  --data @examples/ewaybill.json
```

Expect a 12-digit `ewbNo` and a `validUpto` timestamp.

## 6. What this does not prove

- Passing tests do not prove GSTN will accept a document on upload. The portal
  applies rules that are not published as a schema.
- The mock is not NIC. It proves the adapter's shape and local validation, not
  production handshake, cipher or path behaviour.
- HSN rates are a sample. Import current CBIC data before relying on them.
- Nothing here tests filing, GSTR-9/9C, 2A/2B reconciliation, IMS or ISD,
  because those are not implemented.

For real sandbox verification, register with the NIC IRP/EWB sandbox, set the
environment variables, and start with payload validation
(`buildEInvoicePayload`) before issuing documents.
