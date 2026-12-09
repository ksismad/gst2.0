import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGstr2b, reconcile2b, planIms } from '../src/documents/recon.js';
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
