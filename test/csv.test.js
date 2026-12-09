import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseInvoiceCsv, invoicesToCsv } from '../src/documents/csv.js';
import { computeInvoice } from '../src/domain/tax-engine.js';
import { generateGstin } from '../src/domain/gstin.js';

const supplier = generateGstin('27', 'AAGCB7383J');
const buyer = generateGstin('29', 'AAACR5055K');

test('parseCsv handles quoted commas, quotes and newlines', () => {
  const rows = parseCsv('a,b\n"x, y","he said ""hi"""\n"line\nbreak",z\n');
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['x, y', 'he said "hi"'],
    ['line\nbreak', 'z'],
  ]);
});

test('parseInvoiceCsv groups rows into one invoice with multiple lines', () => {
  const csv = `invoiceNumber,invoiceDate,invoiceType,supplierGstin,recipientGstin,placeOfSupply,description,hsn,uqc,quantity,unitPrice,rate
INV-1,2026-07-10,B2B,${supplier},${buyer},29,Widget,8471,NOS,2,500.00,18
INV-1,2026-07-10,B2B,${supplier},${buyer},29,Freight,9965,OTH,1,100.00,18
`;
  const result = parseInvoiceCsv(csv);
  assert.equal(result.errors.length, 0);
  assert.equal(result.invoices.length, 1);
  assert.equal(result.invoices[0].lines.length, 2);
  assert.equal(result.invoices[0].lines[1].description, 'Freight');

  const computed = computeInvoice(result.invoices[0]);
  assert.equal(computed.valid, true);
  assert.equal(computed.totals.taxableValue, 1100);
  assert.equal(computed.totals.igst, 198);
});

test('parseInvoiceCsv reports missing headers and missing rates', () => {
  const missingHeader = parseInvoiceCsv('invoiceNumber,unitPrice\nINV-1,10\n');
  assert.equal(missingHeader.errors[0].code, 'HEADER');

  const missingRate = parseInvoiceCsv(`invoiceNumber,invoiceDate,description,unitPrice,rate
INV-1,2026-07-10,Widget,10.00,
`);
  assert.equal(missingRate.invoices.length, 0);
  assert.equal(missingRate.errors[0].code, 'RATE');
});

test('invoicesToCsv round-trips a computed invoice', () => {
  const invoice = computeInvoice({
    invoiceNumber: 'INV-ROUND',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2B',
    supplierGstin: supplier,
    recipientGstin: buyer,
    placeOfSupply: '29',
    lines: [{ description: 'Widget', hsn: '8471', uqc: 'NOS', quantity: 2, unitPrice: '500.00', rate: 18 }],
  });
  const csv = invoicesToCsv([invoice]);
  const parsed = parseInvoiceCsv(csv);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.invoices.length, 1);
  const again = computeInvoice(parsed.invoices[0]);
  assert.equal(again.totals.grandTotal, invoice.totals.grandTotal);
});
