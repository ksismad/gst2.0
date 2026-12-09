import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';
import { generateGstin } from '../src/domain/gstin.js';

const SUPPLIER = generateGstin('27', 'AAGCB7383J');
const BUYER = generateGstin('29', 'AAACR5055K');

const rawInvoice = {
  invoiceNumber: 'INV-API-1',
  invoiceDate: '2026-07-10',
  invoiceType: 'B2B',
  supplierGstin: SUPPLIER,
  recipientGstin: BUYER,
  recipientName: 'Buyer',
  placeOfSupply: '29',
  lines: [{ description: 'Widget', hsn: '8471', quantity: 1, unitPrice: '1000.00', rate: 18 }],
};

test('HTTP API serves health, validation, computation and documents', async (t) => {
  const app = await startServer({ port: 0 });
  t.after(() => app.close());

  const ui = await fetch(`${app.url}/`);
  assert.match(ui.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await ui.text(), /gst-forge workbench/);

  const styles = await fetch(`${app.url}/ui/styles.css`);
  assert.equal(styles.status, 200);
  assert.match(styles.headers.get('content-type') ?? '', /text\/css/);

  const script = await fetch(`${app.url}/ui/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /javascript/);

  const health = await fetch(`${app.url}/healthz`).then((response) => response.json());
  assert.equal(health.status, 'ok');

  const gstin = await fetch(`${app.url}/api/v1/gstin/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstin: SUPPLIER }),
  }).then((response) => response.json());
  assert.equal(gstin.valid, true);
  assert.equal(gstin.stateName, 'Maharashtra');

  const hsnResponse = await fetch(`${app.url}/api/v1/hsn/8471`);
  assert.equal(hsnResponse.status, 200);
  const hsn = await hsnResponse.json();
  assert.equal(hsn.entry.rate, 18);

  const computed = await fetch(`${app.url}/api/v1/tax/compute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoice: rawInvoice }),
  }).then((response) => response.json());
  assert.equal(computed.totals.grandTotalPaise, '118000');

  const gstr1Response = await fetch(`${app.url}/api/v1/gstr1/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstin: SUPPLIER, fp: '072026', invoices: [rawInvoice] }),
  });
  assert.equal(gstr1Response.status, 200);
  const gstr1 = await gstr1Response.json();
  assert.equal(gstr1.valid, true);
  assert.equal(gstr1.document.b2b[0].inv[0].itms[0].itm_det.iamt, 180);

  const gstr3bResponse = await fetch(`${app.url}/api/v1/gstr3b/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gstin: SUPPLIER,
      retPeriod: '072026',
      invoices: [rawInvoice],
      itc: { available: { igst: 100 } },
    }),
  });
  const gstr3b = await gstr3bResponse.json();
  assert.equal(gstr3b.valid, true);
  assert.equal(gstr3b.document.sup_details.osup_det.txval, 1000);
  assert.equal(gstr3b.setOff.cashPayable.igst, 80);

  const setOff = await fetch(`${app.url}/api/v1/itc/setoff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ liability: { igst: 100 }, credit: { igst: 40 } }),
  }).then((response) => response.json());
  assert.equal(setOff.cashPayable.igst, 60);

  const notConfigured = await fetch(`${app.url}/api/v1/einvoice/irn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoice: rawInvoice }),
  });
  assert.equal(notConfigured.status, 501);
  const error = await notConfigured.json();
  assert.equal(error.error.code, 'IRP_NOT_CONFIGURED');

  const features = await fetch(`${app.url}/api/v1/features`).then((response) => response.json());
  assert.ok(features.implemented.gstr3b);
  assert.ok(features.implemented.gstr9);
  assert.ok(features.implemented.gstr9c);
  assert.ok(features.implemented.formsCatalog);
  assert.ok(features.notImplemented.filing);

  const due = await fetch(`${app.url}/api/v1/due-dates?kind=GSTR3B&fp=072026&turnover=1000000`).then((response) => response.json());
  assert.equal(due.dueDate, '2026-08-20');

  const qrmp = await fetch(`${app.url}/api/v1/due-dates?kind=GSTR1&fp=062026&qrmp=1`).then((response) => response.json());
  assert.equal(qrmp.dueDate, '2026-07-13');

  const cmp = await fetch(`${app.url}/api/v1/due-dates?kind=CMP08&fp=062026`).then((response) => response.json());
  assert.equal(cmp.dueDate, '2026-07-18');

  const missing = await fetch(`${app.url}/api/v1/nope`);
  assert.equal(missing.status, 404);

  const badJson = await fetch(`${app.url}/api/v1/gstin/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  });
  assert.equal(badJson.status, 400);
});

test('API exposes client master, register import and sales reports', async (t) => {
  const app = await startServer({ port: 0 });
  t.after(() => app.close());

  const party = await fetch(`${app.url}/api/v1/parties/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gstin: BUYER,
      legalName: 'Example Buyer Trading Pvt Ltd',
      pincode: '560001',
      email: 'buyer@example.test',
    }),
  }).then((response) => response.json());
  assert.equal(party.valid, true);
  assert.equal(party.party.stateName, 'Karnataka');
  assert.equal(party.party.pan, 'AAACR5055K');

  const importedParties = await fetch(`${app.url}/api/v1/parties/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ csv: `gstin,legalName,location\n${BUYER},Buyer Pvt Ltd,Bengaluru\n` }),
  }).then((response) => response.json());
  assert.equal(importedParties.count, 1);
  assert.equal(importedParties.parties[0].location, 'Bengaluru');

  const schema = await fetch(`${app.url}/api/v1/clients/schema`).then((response) => response.json());
  assert.ok(schema.statuses.includes('active'));
  assert.ok(schema.schemes.includes('composition'));

  const clientBody = {
    gstin: BUYER,
    legalName: 'Example Buyer Trading Pvt Ltd',
    constitution: 'private_limited',
    status: 'active',
    scheme: 'regular',
    registrationDate: '2021-04-01',
    aggregateTurnover: 35_000_000,
    addresses: [{ type: 'principal', line1: '5 Industrial Layout', city: 'Bengaluru', stateCode: '29', pincode: '560001' }],
    contacts: [{ name: 'Asha Rao', email: 'buyer@example.test', primary: true }],
    bankAccounts: [{ bankName: 'Example Bank', accountNumber: '123456789012', ifsc: 'EXAM0000123' }],
    signatories: [{ name: 'Asha Rao' }],
  };
  const client = await fetch(`${app.url}/api/v1/clients/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(clientBody),
  }).then((response) => response.json());
  assert.equal(client.valid, true);
  assert.equal(client.client.pan, 'AAACR5055K');
  assert.equal(client.client.stateName, 'Karnataka');

  const badClient = await fetch(`${app.url}/api/v1/clients/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...clientBody, gstin: '29AAACR5055K1Z4' }),
  });
  assert.equal(badClient.status, 422);

  const importedClients = await fetch(`${app.url}/api/v1/clients/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ csv: `gstin,legalName,city,pincode,contactName,email\n${BUYER},Buyer Pvt Ltd,Bengaluru,560001,Asha Rao,buyer@example.test\n` }),
  }).then((response) => response.json());
  assert.equal(importedClients.count, 1);
  assert.equal(importedClients.clients[0].addresses[0].city, 'Bengaluru');

  const exported = await fetch(`${app.url}/api/v1/clients/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clients: [client.client] }),
  });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /text\/csv/);
  assert.match(await exported.text(), new RegExp(BUYER));

  const dashboard = await fetch(`${app.url}/api/v1/clients/dashboard`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clients: [client.client], invoices: [], today: '2026-12-09' }),
  }).then((response) => response.json());
  assert.equal(dashboard.totals.clients, 1);
  assert.equal(dashboard.totals.active, 1);

  const dueDates = await fetch(`${app.url}/api/v1/clients/due-dates`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: client.client, from: '2026-12-09', days: 60 }),
  }).then((response) => response.json());
  assert.ok(dueDates.dueDates.some((entry) => entry.kind === 'GSTR3B'));

  const completeness = await fetch(`${app.url}/api/v1/clients/completeness`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: client.client }),
  }).then((response) => response.json());
  assert.equal(completeness.score, 100);

  const complianceSchema = await fetch(`${app.url}/api/v1/compliance/schema`).then((response) => response.json());
  assert.ok(complianceSchema.ledgerKinds.includes('credit'));
  assert.ok(complianceSchema.freshness.includes('never'));

  const partyComplianceResult = await fetch(`${app.url}/api/v1/compliance/party`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client: client.client,
      today: '2026-12-09',
      from: '2026-10-01',
      to: '2026-12-31',
      filings: [{ gstin: BUYER, returnType: 'GSTR-1', period: '102026', status: 'filed', filedAt: '2026-11-11' }],
      ledgers: [{ gstin: BUYER, kind: 'cash', asOf: '2026-12-01', cgst: 500 }],
      syncs: [{ gstin: BUYER, at: '2026-12-09T02:00:00Z', scope: 'returns' }],
    }),
  }).then((response) => response.json());
  assert.equal(partyComplianceResult.gstin, BUYER);
  assert.equal(partyComplianceResult.counts.filed, 1);
  assert.equal(partyComplianceResult.ledger.cash.total, 500);
  assert.equal(partyComplianceResult.sync.freshness, 'fresh');

  const missingClient = await fetch(`${app.url}/api/v1/compliance/party`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missingClient.status, 400);

  const partyDashboard = await fetch(`${app.url}/api/v1/compliance/dashboard`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clients: [client.client], today: '2026-12-09' }),
  }).then((response) => response.json());
  assert.equal(partyDashboard.totals.clients, 1);
  assert.equal(partyDashboard.parties[0].gstin, BUYER);

  const ledger = await fetch(`${app.url}/api/v1/compliance/ledger`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstin: BUYER, kind: 'credit', asOf: '2026-12-05', igst: '1200.50' }),
  }).then((response) => response.json());
  assert.equal(ledger.snapshot.total, 1200.5);

  const badLedger = await fetch(`${app.url}/api/v1/compliance/ledger`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstin: BUYER, kind: 'credit' }),
  });
  assert.equal(badLedger.status, 422);

  const notice = await fetch(`${app.url}/api/v1/compliance/notice`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstin: BUYER, reference: 'ASMT-10/2026/7', issuedAt: '2026-12-01', demand: '2500' }),
  }).then((response) => response.json());
  assert.equal(notice.notice.demand, 2500);

  const obligations = await fetch(`${app.url}/api/v1/compliance/obligations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: client.client, from: '2026-12-01', to: '2027-01-31' }),
  }).then((response) => response.json());
  assert.ok(obligations.obligations.some((entry) => entry.kind === 'GSTR3B'));

  const csv = `invoiceNumber,invoiceDate,invoiceType,supplierGstin,recipientGstin,placeOfSupply,description,hsn,uqc,quantity,unitPrice,rate
INV-CSV-1,2026-07-10,B2B,${SUPPLIER},${BUYER},29,Widget,8471,NOS,2,500.00,18
`;
  const register = await fetch(`${app.url}/api/v1/import/invoices/csv`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ csv }),
  }).then((response) => response.json());
  assert.equal(register.count, 1);
  assert.equal(register.errors.length, 0);
  assert.equal(register.invoices[0].computed.totals.igst, 180);

  const report = await fetch(`${app.url}/api/v1/reports/sales`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoices: register.invoices.map((entry) => entry.invoice) }),
  }).then((response) => response.json());
  assert.equal(report.invoiceCount, 1);
  assert.equal(report.totals.taxableValue, 1000);
  assert.equal(report.byHsn[0].hsn, '8471');

  const forms = await fetch(`${app.url}/api/v1/forms`).then((response) => response.json());
  assert.ok(forms.forms.length >= 20);
  assert.ok(forms.categories.length >= 5);
  const gstr9Form = await fetch(`${app.url}/api/v1/forms/gstr-9`).then((response) => response.json());
  assert.equal(gstr9Form.form.code, 'GSTR-9');
  const missingForm = await fetch(`${app.url}/api/v1/forms/nope`);
  assert.equal(missingForm.status, 404);

  const gstr9 = await fetch(`${app.url}/api/v1/forms/GSTR-9/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gstin: SUPPLIER,
      fy: '2024-25',
      gstr1: {
        gstin: SUPPLIER,
        fp: '032025',
        b2b: [{ ctin: BUYER, inv: [{ inum: 'A-1', idt: '10-03-2025', itms: [{ itm_det: { txval: 1000, iamt: 180 } }] }] }],
      },
      gstr3b: { gstin: SUPPLIER, sup_details: { osup_det: { txval: 1000, iamt: 180 } } },
      taxPaid: { igst: 180 },
    }),
  }).then((response) => response.json());
  assert.equal(gstr9.form, 'GSTR-9');
  assert.equal(gstr9.tables[4].find((entry) => entry.table === '4B').txval, 1000);

  const gstr4 = await fetch(`${app.url}/api/v1/forms/GSTR-4/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstin: SUPPLIER, fy: '2024-25', outward: { taxable: 10_00_000 }, taxPaid: { cgst: 5_000, sgst: 5_000 } }),
  }).then((response) => response.json());
  assert.equal(gstr4.document.table4.total, 10_00_000);

  const referenceOnly = await fetch(`${app.url}/api/v1/forms/GSTR-2A/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(referenceOnly.status, 501);

  const gsp = await fetch(`${app.url}/api/v1/gstn/session`);
  assert.equal(gsp.status, 501);
  const gspError = await gsp.json();
  assert.equal(gspError.error.code, 'GSP_NOT_CONFIGURED');
});

test('API rejects semantically invalid invoices with 422', async (t) => {
  const app = await startServer({ port: 0 });
  t.after(() => app.close());
  const response = await fetch(`${app.url}/api/v1/tax/compute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoice: { invoiceType: 'B2C', lines: [] } }),
  });
  assert.equal(response.status, 422);
  const body = await response.json();
  assert.equal(body.error.code, 'LINES_REQUIRED');
});

test('provider routes honour GST_API_TOKEN while public routes stay open', async (t) => {
  const previous = process.env.GST_API_TOKEN;
  process.env.GST_API_TOKEN = 'secret-token';
  const app = await startServer({ port: 0 });
  t.after(async () => {
    await app.close();
    if (previous === undefined) delete process.env.GST_API_TOKEN;
    else process.env.GST_API_TOKEN = previous;
  });

  const locked = await fetch(`${app.url}/api/v1/gstn/archive?gstin=${SUPPLIER}`);
  assert.equal(locked.status, 401);
  assert.equal((await locked.json()).error.code, 'API_TOKEN_REQUIRED');

  const unlocked = await fetch(`${app.url}/api/v1/gstn/archive?gstin=${SUPPLIER}`, {
    headers: { 'x-api-token': 'secret-token' },
  });
  assert.equal(unlocked.status, 200);

  const health = await fetch(`${app.url}/healthz`).then((response) => response.json());
  assert.equal(health.providerRoutesProtected, true);
});

test('API syncs returns through the GSP mock and archives them', async (t) => {
  const { startMockNic } = await import('../src/providers/mock/nic-mock.js');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const mock = await startMockNic();
  const archiveDir = await mkdtemp(join(tmpdir(), 'gst-api-archive-'));
  const previous = { ...process.env };
  Object.assign(process.env, {
    GST_GSP_BASE_URL: mock.url,
    GST_GSP_CLIENT_ID: 'test-client',
    GST_GSP_CLIENT_SECRET: 'test-secret',
    GST_ARCHIVE_DIR: archiveDir,
  });
  const app = await startServer({ port: 0 });
  t.after(async () => {
    await app.close();
    await mock.close();
    await rm(archiveDir, { recursive: true, force: true });
    for (const key of ['GST_GSP_BASE_URL', 'GST_GSP_CLIENT_ID', 'GST_GSP_CLIENT_SECRET', 'GST_ARCHIVE_DIR']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  const sync = await fetch(`${app.url}/api/v1/gstn/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gstin: SUPPLIER,
      from: '062026',
      to: '072026',
      returnTypes: ['GSTR1'],
      drafts: [{ returnType: 'GSTR1', period: '072026', document: { gstin: SUPPLIER, fp: '072026', b2b: [] } }],
    }),
  });
  assert.equal(sync.status, 200);
  const result = await sync.json();
  assert.equal(result.gstin, SUPPLIER);
  assert.equal(result.summary.uploaded, 1);
  assert.equal(result.summary.failed, 0);

  const archived = await fetch(`${app.url}/api/v1/gstn/archive?gstin=${SUPPLIER}`).then((response) => response.json());
  assert.ok(archived.count >= 1);
  assert.equal(archived.items[0].returnType, 'GSTR1');

  const document = await fetch(`${app.url}/api/v1/gstn/archive/GSTR1/072026?gstin=${SUPPLIER}`).then((response) => response.json());
  assert.equal(document.document.fp, '072026');
});

test('API imports a purchase register, reconciles 2B and extracts invoice text', async (t) => {
  const app = await startServer({ port: 0 });
  t.after(() => app.close());

  const purchaseCsv = [
    'GSTIN of supplier,Supplier Invoice Number,Invoice Date,Taxable Value,Integrated Tax,Invoice Value',
    `${SUPPLIER},inv-2026-27-1,10-07-2026,1000,180,1180`,
  ].join('\n');
  const imported = await fetch(`${app.url}/api/v1/import/purchases/csv`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ csv: purchaseCsv }),
  }).then((response) => response.json());
  assert.equal(imported.valid, true);
  assert.equal(imported.count, 1);

  const gstr2b = {
    data: {
      docdata: {
        b2b: [
          {
            ctin: SUPPLIER,
            inv: [
              {
                inum: 'INV/2026-27/0001',
                invdt: '10-07-2026',
                val: 1180,
                itcavl: 'Y',
                itms: [{ itm_det: { txval: 1000, iamt: 180 } }],
              },
            ],
          },
        ],
        cdnr: [
          {
            ctin: SUPPLIER,
            nt: [
              {
                nt_num: 'CN/1',
                nt_dt: '15-07-2026',
                typ: 'C',
                val: 118,
                itms: [{ itm_det: { txval: 100, iamt: 18 } }],
              },
            ],
          },
        ],
      },
    },
  };
  const reconciled = await fetch(`${app.url}/api/v1/recon/2b`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gstr2b, purchaseRegisterCsv: purchaseCsv }),
  }).then((response) => response.json());
  assert.equal(reconciled.summary.matched, 1);
  assert.equal(reconciled.summary.matchedNormalized, 1);
  assert.equal(reconciled.summary.claimableItc, 180);
  assert.equal(reconciled.notes.length, 1);
  assert.equal(reconciled.ims.length, 2);

  const extraction = await fetch(`${app.url}/api/v1/extract/invoice-text`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: `GSTIN: ${SUPPLIER}\nInvoice No: A-1\nInvoice Date: 10/07/2026\nGrand Total 1,180.00`,
    }),
  }).then((response) => response.json());
  assert.equal(extraction.fields.supplierGstin.value, SUPPLIER);
  assert.equal(extraction.fields.invoiceNumber.value, 'A-1');
  assert.equal(extraction.fields.totalValue.value, 1180);

  const missingText = await fetch(`${app.url}/api/v1/extract/invoice-text`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missingText.status, 400);

  const badRegister = await fetch(`${app.url}/api/v1/import/purchases/csv`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ csv: 'Nothing useful\n1,2' }),
  });
  assert.equal(badRegister.status, 422);
});

test('API estimates late fee and validates e-invoice arithmetic', async (t) => {
  const app = await startServer({ port: 0 });
  t.after(() => app.close());

  const exposure = await fetch(`${app.url}/api/v1/compliance/exposure`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      asOf: '2026-12-09',
      returns: [
        {
          kind: 'GSTR3B',
          dueDate: '2026-11-20',
          filedAt: '2026-12-01',
          paidAt: '2026-12-01',
          cashPayable: { igst: 0, cgst: 5000, sgst: 5000, cess: 0 },
        },
      ],
    }),
  }).then((response) => response.json());
  assert.equal(exposure.totals.lateFee, 550);
  assert.equal(exposure.totals.interest, 54.25);
  assert.equal(exposure.rows[0].status, 'filed_late');
  assert.ok(exposure.sources.some((source) => source.code === 'LATE_FEE'));

  const payload = {
    Version: '1.1',
    TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N' },
    DocDtls: { Typ: 'INV', No: 'A-1', Dt: '10/07/2026' },
    SellerDtls: { Gstin: SUPPLIER, Stcd: '27' },
    BuyerDtls: { Gstin: BUYER, Pos: '29' },
    ItemList: [
      {
        AssAmt: 1000,
        GstRt: 18,
        IgstAmt: 180,
        CgstAmt: 0,
        SgstAmt: 0,
        CesAmt: 0,
        StateCesAmt: 0,
        OthChrg: 0,
        TotItemVal: 1180,
      },
    ],
    ValDtls: {
      AssVal: 1000,
      CgstVal: 0,
      SgstVal: 0,
      IgstVal: 180,
      CesVal: 0,
      StCesVal: 0,
      RndOffAmt: 0,
      TotInvVal: 1180,
    },
  };
  const checked = await fetch(`${app.url}/api/v1/einvoice/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ payload }),
  }).then((response) => response.json());
  assert.equal(checked.valid, true, JSON.stringify(checked.errors));

  payload.ValDtls.CgstVal = 90;
  const split = await fetch(`${app.url}/api/v1/einvoice/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ payload }),
  }).then((response) => response.json());
  assert.equal(split.valid, false);
  assert.ok(split.errors.some((error) => error.check === 'tax_split'));

  const missing = await fetch(`${app.url}/api/v1/compliance/exposure`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missing.status, 400);
});

test('API reads a downloaded GSTR-1 JSON without contacting a portal', async (t) => {
  const app = await startServer({ port: 0 });
  t.after(() => app.close());

  const document = {
    gstin: SUPPLIER,
    fp: '072026',
    version: 'GSTR1-1.1',
    hash: 'sample',
    gstr1: {
      b2b: [
        {
          ctin: BUYER,
          inv: [
            {
              inum: 'INV/1',
              idt: '10-07-2026',
              val: 1180,
              pos: '29',
              rchrg: 'N',
              inv_typ: 'R',
              itms: [{ itm_det: { txval: 1000, rt: 18, iamt: 180, camt: 0, samt: 0, csamt: 0 } }],
            },
          ],
        },
      ],
      b2cs: [{ pos: '27', txval: 10000, rt: 18, iamt: 0, camt: 900, samt: 900, csamt: 0, sply_ty: 'INTRA' }],
      hsn: { data: [{ num: 1, hsn_sc: '8471', uqc: 'NOS', qty: 2, txval: 11000, iamt: 180, camt: 900, samt: 900, csamt: 0 }] },
    },
  };

  const response = await fetch(`${app.url}/api/v1/gstr1/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.valid, true, JSON.stringify(body.errors));
  assert.equal(body.period, 'July 2026');
  assert.equal(body.totals.taxable, 11000);
  assert.equal(body.totals.tax, 1980);
  assert.equal(body.sections.b2b.count, 1);

  const bad = await fetch(`${app.url}/api/v1/gstr1/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: { gstin: SUPPLIER } }),
  });
  assert.equal(bad.status, 422);
  const failure = await bad.json();
  assert.ok(failure.errors.some((error) => error.code === 'SECTIONS'));
});
