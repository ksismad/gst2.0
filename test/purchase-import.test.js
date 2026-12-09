import test from 'node:test';
import assert from 'node:assert/strict';
import { mapPurchaseHeaders, parsePurchaseCsv } from '../src/documents/purchase-import.js';

const supplier = '27AAGCB7383J1Z8';

test('maps Tally-style purchase register headings to one canonical shape', () => {
  const csv = [
    'GSTIN/UIN,Party Name,Voucher Ref. No.,Voucher Ref. Date,Taxable Value,INPUT CGST,INPUT SGST,INPUT IGST,Value,Reverse Charge',
    `${supplier},Example Supplier,PUR/2026/1,10-07-2026,1000,90,90,0,1180,Y`,
  ].join('\n');
  const result = parsePurchaseCsv(csv);
  assert.equal(result.valid, true);
  assert.equal(result.count, 1);
  const row = result.rows[0];
  assert.equal(row.supplierGstin, supplier);
  assert.equal(row.supplierName, 'Example Supplier');
  assert.equal(row.invoiceNumber, 'PUR/2026/1');
  assert.equal(row.invoiceDate, '2026-07-10');
  assert.equal(row.taxableValue, 1000);
  assert.equal(row.cgst, 90);
  assert.equal(row.sgst, 90);
  assert.equal(row.igst, 0);
  assert.equal(row.invoiceValue, 1180);
  assert.equal(row.reverseCharge, true);
  assert.equal(row.sourceRow, 2);
  assert.equal(row.totals.grandTotal, 1180);
});

test('accepts portal-style headings, rupee symbols and Excel serial dates', () => {
  const csv = [
    'GSTIN of supplier,Supplier Invoice Number,Invoice Date,Taxable Value (₹),Central Tax(₹),State/UT Tax(₹),Integrated Tax(₹),Invoice Value (₹),ITC Availability',
    `${supplier},INV/1,46213,"1,000.00",90,90,0,"1,180.00",No`,
  ].join('\n');
  const result = parsePurchaseCsv(csv);
  assert.equal(result.valid, true);
  assert.equal(result.rows[0].invoiceDate, '2026-07-10');
  assert.equal(result.rows[0].taxableValue, 1000);
  assert.equal(result.rows[0].invoiceValue, 1180);
  assert.equal(result.rows[0].itcAvailable, false);
});

test('derives the invoice value only when the register has no value column', () => {
  const csv = [
    'GSTIN,Invoice No,Invoice Date,Taxable Value,IGST',
    `${supplier},A-1,2026-07-10,1000,180`,
  ].join('\n');
  const result = parsePurchaseCsv(csv);
  assert.equal(result.rows[0].invoiceValue, 1180);
});

test('rejects an invalid GSTIN and a blank invoice number per row', () => {
  const csv = [
    'GSTIN of supplier,Invoice number,Invoice Date,Taxable Value',
    `27AAGCB7383J1Z9,A-1,2026-07-10,1000`,
    `${supplier},,2026-07-10,500`,
  ].join('\n');
  const result = parsePurchaseCsv(csv);
  assert.equal(result.valid, false);
  assert.equal(result.count, 0);
  assert.deepEqual(result.errors.map((error) => error.code), ['GSTIN', 'INVOICE_NUMBER_REQUIRED']);
});

test('refuses a register without the columns reconciliation needs', () => {
  const result = parsePurchaseCsv('Particulars,Amount\nSomething,100');
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'HEADER'));
  assert.equal(result.headers.recognised.supplierGstin, undefined);
});

test('refuses an oversized column set before reading rows', () => {
  const headers = Array.from({ length: 101 }, (_, index) => `Column ${index}`).join(',');
  const result = parsePurchaseCsv(`${headers}\n${'x,'.repeat(100)}x`);
  assert.equal(result.valid, false);
  assert.equal(result.errors[0].code, 'TOO_MANY_COLUMNS');
});

test('header mapping reports duplicate and ignored columns', () => {
  const mapped = mapPurchaseHeaders(['GSTIN', 'GSTIN', 'Random note']);
  assert.equal(mapped.columns.supplierGstin, 0);
  assert.equal(mapped.ignored.length, 2);
  assert.equal(mapped.ignored[0].reason, 'duplicate supplierGstin');
});
