import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInvoiceText } from '../src/documents/extract.js';

const supplier = '27AAGCB7383J1Z8';
const buyer = '29AAACR5055K1Z3';

const invoiceText = `TAX INVOICE
M/S Example Supplier Pvt Ltd
GSTIN: ${supplier}
Invoice No: INV/2026-27/0100
Invoice Date: 10/07/2026
Buyer: Example Buyer Trading Pvt Ltd
GSTIN: ${buyer}
Description Qty Rate Amount
Industrial widget 2 500.00 1,000.00
Taxable Value 1,000.00
CGST @ 9% 90.00
SGST @ 9% 90.00
Grand Total 1,180.00`;

test('extracts the facts of a plain intra-state invoice with evidence', () => {
  const result = extractInvoiceText(invoiceText);
  assert.equal(result.valid, true);
  assert.equal(result.complete, true);
  assert.equal(result.confidence, 'high');
  assert.equal(result.fields.supplierGstin.value, supplier);
  assert.equal(result.fields.supplierGstin.stateName, 'Maharashtra');
  assert.equal(result.fields.invoiceNumber.value, 'INV/2026-27/0100');
  assert.equal(result.fields.invoiceDate.value, '2026-07-10');
  assert.equal(result.fields.taxableValue.value, 1000);
  assert.equal(result.fields.cgst.value, 90);
  assert.equal(result.fields.sgst.value, 90);
  assert.equal(result.fields.totalValue.value, 1180);
  assert.equal(result.fields.cgst.evidence.line, 11);
  assert.equal(result.gstinCandidates.length, 2);
  assert.ok(result.warnings.some((warning) => warning.code === 'MULTIPLE_GSTINS'));
});

test('unreadable fields stay null rather than being invented', () => {
  const result = extractInvoiceText('TAX INVOICE\nTotal 100.00');
  assert.equal(result.fields.supplierGstin, null);
  assert.equal(result.fields.invoiceNumber, null);
  assert.equal(result.fields.invoiceDate, null);
  assert.equal(result.fields.totalValue.value, 100);
  assert.ok(result.missing.includes('supplierGstin'));
  assert.ok(result.missing.includes('invoiceNumber'));
  assert.ok(result.warnings.some((warning) => warning.code === 'NO_GSTIN'));
});

test('a due date is not mistaken for the invoice date', () => {
  const result = extractInvoiceText(`Invoice No: A-1
Due Date: 31/07/2026
Invoice Date: 10/07/2026
Total 118.00`);
  assert.equal(result.fields.invoiceDate.value, '2026-07-10');
});

test('an inter-state invoice reads IGST and flags a total that does not add up', () => {
  const result = extractInvoiceText(`Tax Invoice
GSTIN 27AAGCB7383J1Z8
Bill No: B-22
Dated 10 Jul 2026
Taxable Amount 1,000.00
IGST 18% 180.00
Invoice Total 1,300.00`);
  assert.equal(result.fields.igst.value, 180);
  assert.equal(result.fields.totalValue.value, 1300);
  assert.ok(result.warnings.some((warning) => warning.code === 'TOTAL_MISMATCH'));
});

test('a checksum-invalid GSTIN is surfaced as a warning, not trusted silently', () => {
  const result = extractInvoiceText('GSTIN: 27AAGCB7383J1Z9\nInvoice No: X-1\nTotal 100');
  assert.equal(result.fields.supplierGstin.confidence, 'low');
  assert.ok(result.warnings.some((warning) => warning.code === 'INVALID_GSTIN'));
});

test('an empty paste is a clear failure', () => {
  const result = extractInvoiceText('   ');
  assert.equal(result.valid, false);
  assert.equal(result.warnings[0].code, 'EMPTY');
});
