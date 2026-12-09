import test from 'node:test';
import assert from 'node:assert/strict';
import { salesReport } from '../src/documents/reports.js';
import { computeInvoice } from '../src/domain/tax-engine.js';
import { generateGstin } from '../src/domain/gstin.js';

const supplier = generateGstin('27', 'AAGCB7383J');
const buyer = generateGstin('29', 'AAACR5055K');

const invoices = [
  {
    invoiceNumber: 'INV-B2B',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2B',
    supplierGstin: supplier,
    recipientGstin: buyer,
    recipientName: 'Buyer',
    placeOfSupply: '29',
    lines: [{ description: 'Widget', hsn: '8471', uqc: 'NOS', quantity: 2, unitPrice: '500.00', rate: 18 }],
  },
  {
    invoiceNumber: 'INV-B2C',
    invoiceDate: '2026-07-18',
    invoiceType: 'B2C',
    supplierGstin: supplier,
    placeOfSupply: '27',
    lines: [{ description: 'T-shirt', hsn: '6109', uqc: 'NOS', quantity: 10, unitPrice: '100.00', rate: 5 }],
  },
];

test('salesReport aggregates totals, rates, HSN, party, type and month', () => {
  const report = salesReport(invoices);
  assert.equal(report.valid, true);
  assert.equal(report.invoiceCount, 2);
  assert.equal(report.lineCount, 2);
  assert.equal(report.totals.taxableValue, 2000);
  assert.equal(report.totals.igst, 180);
  assert.equal(report.totals.cgst, 25);
  assert.equal(report.totals.sgst, 25);
  assert.equal(report.totals.totalTax, 230);
  assert.equal(report.totals.invoiceValue, 2230);

  assert.deepEqual(report.byRate.map((row) => row.rate), [5, 18]);
  assert.equal(report.byHsn.length, 2);
  assert.equal(report.byParty.length, 2);
  assert.equal(report.byType.length, 2);
  assert.equal(report.byMonth[0].month, '2026-07');
  assert.equal(report.byMonth[0].count, 2);
});

test('salesReport keeps going when one invoice is invalid', () => {
  const report = salesReport([...invoices, { invoiceType: 'B2B', lines: [] }]);
  assert.equal(report.valid, false);
  assert.equal(report.invoiceCount, 2);
  assert.equal(report.errors.length, 1);
  assert.equal(report.errors[0].code, 'COMPUTE');
});

test('salesReport accepts already-computed invoices', () => {
  const computed = invoices.map((invoice) => computeInvoice(invoice));
  const report = salesReport(computed);
  assert.equal(report.invoiceCount, 2);
  assert.equal(report.totals.taxableValue, 2000);
  assert.equal(report.totals.totalTax, 230);
});
