import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGstr2b,
  normalizeInvoiceNumber,
  reconcile2b,
  planIms,
} from '../src/documents/recon.js';
import { parsePurchaseCsv } from '../src/documents/purchase-import.js';
import { generateGstin } from '../src/domain/gstin.js';

const supplier = generateGstin('27', 'AAGCB7383J');
const buyer = generateGstin('29', 'AAACR5055K');

const purchase = (invoiceNumber, unitPrice, date = '2026-07-10') => ({
  invoiceNumber,
  invoiceDate: date,
  invoiceType: 'B2B',
  supplierGstin: supplier,
  recipientGstin: buyer,
  placeOfSupply: '29',
  lines: [{ description: 'Widget', hsn: '8471', uqc: 'NOS', quantity: 1, unitPrice, rate: 18 }],
});

const gstr2b = {
  gstin: buyer,
  rtnprd: '072026',
  docdata: {
    b2b: [
      {
        ctin: supplier,
        inv: [
          {
            inum: 'INV/2026-27/0001',
            invdt: '10-07-2026',
            val: 1180,
            pos: '29',
            rchrg: 'N',
            itms: [{ itm_det: { rt: 18, txval: 1000, iamt: 180, camt: 0, samt: 0, csamt: 0 } }],
          },
          {
            inum: 'INV/2026-27/0002',
            invdt: '12-07-2026',
            val: 590,
            pos: '29',
            rchrg: 'N',
            itms: [{ itm_det: { rt: 18, txval: 500, iamt: 90, camt: 0, samt: 0, csamt: 0 } }],
          },
        ],
      },
    ],
  },
};

test('normalizeGstr2b flattens supplier and item facts', () => {
  const rows = normalizeGstr2b(gstr2b);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].supplierGstin, supplier);
  assert.equal(rows[0].invoiceDate, '2026-07-10');
  assert.equal(rows[0].igst, 180);
  assert.equal(rows[0].taxableValue, 1000);
});

test('reconcile2b classifies matched, missing and unmatched rows', () => {
  const result = reconcile2b({
    gstr2b,
    purchases: [purchase('INV/2026-27/0001', '1000.00'), purchase('INV/2026-27/0003', '500.00')],
  });
  assert.equal(result.valid, true);
  const byNumber = new Map(result.rows.map((row) => [row.invoiceNumber, row.status]));
  assert.equal(byNumber.get('INV/2026-27/0001'), 'MATCHED');
  assert.equal(byNumber.get('INV/2026-27/0002'), 'MISSING_IN_BOOKS');
  assert.equal(byNumber.get('INV/2026-27/0003'), 'MISSING_IN_2B');

  assert.equal(result.summary.matched, 1);
  assert.equal(result.summary.missingInBooks, 1);
  assert.equal(result.summary.missingIn2b, 1);
  assert.equal(result.summary.portalTax, 270);
  assert.equal(result.summary.bookTax, 270);
  assert.equal(result.summary.matchedTax, 180);
  assert.equal(result.summary.claimableItc, 180);
  assert.equal(result.summary.differenceTax, 0);
});

test('reconcile2b flags value and date mismatches', () => {
  const result = reconcile2b({
    gstr2b,
    purchases: [purchase('INV/2026-27/0001', '900.00', '2026-07-11')],
  });
  const row = result.rows.find((entry) => entry.invoiceNumber === 'INV/2026-27/0001');
  assert.equal(row.status, 'MISMATCH');
  assert.equal(row.differences.date, true);
  assert.ok(row.differences.tax > 1);
  assert.equal(result.summary.mismatched, 1);
  assert.equal(result.summary.claimableItc, 0);
});

test('reconcile2b detects duplicate book documents', () => {
  const result = reconcile2b({
    gstr2b,
    purchases: [purchase('INV/2026-27/0001', '1000.00'), purchase('INV/2026-27/0001', '1000.00')],
  });
  const duplicates = result.rows.filter((row) => row.status === 'DUPLICATE_BOOKS');
  assert.equal(duplicates.length, 2);
  assert.equal(result.summary.mismatched, 2);
});

test('planIms accepts matches and sends everything else for review', () => {
  const reconciliation = reconcile2b({
    gstr2b,
    purchases: [purchase('INV/2026-27/0001', '1000.00'), purchase('INV/2026-27/0003', '500.00')],
  });
  const actions = planIms(reconciliation);
  const byNumber = new Map(actions.map((row) => [row.invoiceNumber, row.action]));
  assert.equal(byNumber.get('INV/2026-27/0001'), 'ACCEPT');
  assert.equal(byNumber.get('INV/2026-27/0002'), 'REVIEW');
  assert.equal(byNumber.get('INV/2026-27/0003'), 'REVIEW');
});

test('invoice numbers normalise separators, leading zeros and non-ASCII digits', () => {
  const expected = 'INV202642';
  assert.equal(normalizeInvoiceNumber('INV/2026/0042'), expected);
  assert.equal(normalizeInvoiceNumber('inv-2026-42'), expected);
  assert.equal(normalizeInvoiceNumber('INV 2026 0042'), expected);
  assert.equal(normalizeInvoiceNumber('ＩＮＶ－００４２'), 'INV42');
  assert.equal(normalizeInvoiceNumber('INV-१२३'), 'INV123');
  assert.equal(normalizeInvoiceNumber(''), '');
});

test('a normalised invoice number matches only after the exact pass', () => {
  const result = reconcile2b({
    gstr2b,
    purchases: [purchase('inv-2026-27-1', '1000.00')],
  });
  const row = result.rows.find((entry) => entry.invoiceNumber === 'INV/2026-27/0001');
  assert.equal(row.status, 'MATCHED');
  assert.equal(row.matchedOn, 'normalized');
  assert.equal(result.summary.matchedNormalized, 1);
  assert.equal(result.summary.claimableItc, 180);
});

test('the real nested 2B envelope is unwrapped', () => {
  const rows = normalizeGstr2b({ data: { rtnprd: '072026', docdata: gstr2b.docdata } });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].statementPeriod, '072026');
  assert.equal(rows[0].itcAvailable, true);
});

test('credit notes are kept out of invoice totals and matched separately', () => {
  const withNote = {
    data: {
      docdata: {
        b2b: gstr2b.docdata.b2b,
        cdnr: [
          {
            ctin: supplier,
            nt: [
              {
                nt_num: 'CN/2026/1',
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
  const result = reconcile2b({
    gstr2b: withNote,
    purchases: [purchase('INV/2026-27/0001', '1000.00')],
  });
  assert.equal(result.summary.portalInvoices, 2);
  assert.equal(result.summary.portalNotes, 1);
  assert.equal(result.summary.portalTax, 270);
  assert.equal(result.notes.length, 1);
  assert.equal(result.notes[0].documentType, 'C');
  assert.equal(result.notes[0].status, 'MISSING_IN_BOOKS');
  assert.equal(result.summary.claimableItc, 180);
});

test('a matched invoice with blocked ITC is never claimable', () => {
  const blocked = {
    data: {
      docdata: {
        b2b: [
          {
            ctin: supplier,
            inv: [
              {
                inum: 'INV/2026-27/0001',
                invdt: '10-07-2026',
                val: 1180,
                itcavl: 'N',
                itcreason: 'POS mismatch',
                itms: [{ itm_det: { txval: 1000, iamt: 180 } }],
              },
            ],
          },
        ],
      },
    },
  };
  const result = reconcile2b({
    gstr2b: blocked,
    purchases: [purchase('INV/2026-27/0001', '1000.00')],
  });
  assert.equal(result.rows[0].status, 'MATCHED');
  assert.equal(result.rows[0].itcBlocked, true);
  assert.equal(result.summary.claimableItc, 0);
  assert.equal(result.summary.blockedItc, 180);
  const action = planIms(result).find((entry) => entry.invoiceNumber === 'INV/2026-27/0001');
  assert.equal(action.action, 'REVIEW');
  assert.match(action.reason, /ITC is not available/);
});

test('field differences are reported beside the headline delta', () => {
  const result = reconcile2b({
    gstr2b,
    purchases: [purchase('INV/2026-27/0001', '900.00')],
  });
  const row = result.rows.find((entry) => entry.status === 'MISMATCH');
  const taxable = row.differences.fields.find((entry) => entry.field === 'taxableValue');
  assert.equal(taxable.delta, 100);
  assert.equal(taxable.withinTolerance, false);
  assert.equal(row.differences.fields.length, 6);
});

test('a purchase register CSV feeds reconciliation without manual reshaping', () => {
  const csv = [
    'GSTIN of supplier,Supplier Invoice Number,Invoice Date,Taxable Value,Integrated Tax,Invoice Value',
    `${supplier},inv-2026-27-1,10-07-2026,1000,180,1180`,
    `${supplier},INV/2026-27/0009,12-07-2026,500,90,590`,
  ].join('\n');
  const parsed = parsePurchaseCsv(csv);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.count, 2);

  const result = reconcile2b({ gstr2b, purchases: parsed.rows });
  assert.equal(result.rows.find((entry) => entry.matchedOn === 'normalized').status, 'MATCHED');
  assert.equal(result.summary.missingIn2b, 1);
});

test('unmatched rows yield reviewable probable pairs, never matches', () => {
  const supplier = '27AAGCB7383J1Z8';
  const portal = {
    b2b: [
      {
        ctin: supplier,
        inv: [
          {
            inum: 'TS/45/26-27',
            invdt: '12-07-2026',
            val: 1180,
            itms: [{ itm_det: { txval: 1000, iamt: 180 } }],
          },
        ],
      },
    ],
  };
  const purchases = [
    {
      invoiceNumber: '45',
      invoiceDate: '2026-07-10',
      invoiceType: 'B2C',
      supplierGstin: supplier,
      placeOfSupply: '27',
      lines: [{ description: 'Widget', hsn: '8471', quantity: 1, unitPrice: '1000.00', rate: 18 }],
    },
  ];
  const result = reconcile2b({ gstr2b: portal, purchases });
  assert.equal(result.summary.matched, 0);
  assert.equal(result.summary.missingIn2b, 1);
  assert.equal(result.summary.missingInBooks, 1);
  assert.equal(result.suggestions.length, 1);
  const suggestion = result.suggestions[0];
  assert.equal(suggestion.confidence, 'review');
  assert.equal(suggestion.books.invoiceNumber, '45');
  assert.equal(suggestion.portal.invoiceNumber, 'TS/45/26-27');
  assert.ok(suggestion.reasons.length >= 3);
  assert.match(suggestion.note, /not a match/i);
});

test('checks report data-quality failures without changing a match', () => {
  const portal = { b2b: [] };
  const purchases = [
    {
      supplierGstin: '27NOTAGSTIN0000',
      invoiceNumber: '12/07/2026',
      invoiceDate: '2026-07-12',
      totals: { taxableValue: 1000, cgst: 90, sgst: 90, igst: 0, cess: 0, totalTax: 180, grandTotal: 1180 },
    },
  ];
  const result = reconcile2b({ gstr2b: portal, purchases });
  assert.equal(result.summary.matched, 0);
  const gstin = result.checks.find((check) => check.id === 'SUPPLIER_GSTIN');
  assert.equal(gstin.status, 'attention');
  assert.equal(gstin.affected, 1);
  const number = result.checks.find((check) => check.id === 'INVOICE_NUMBER');
  assert.equal(number.status, 'attention');
  assert.equal(result.summary.checksFailed, result.checks.filter((check) => check.status !== 'pass').length);
});
