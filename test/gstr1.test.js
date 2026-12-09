import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInvoice } from '../src/domain/tax-engine.js';
import { generateGstin } from '../src/domain/gstin.js';
import { buildGstr1, validateGstr1 } from '../src/documents/gstr1.js';

const SUPPLIER = generateGstin('27', 'AAGCB7383J');
const BUYER_OUT = generateGstin('29', 'AAACR5055K');
const BUYER_IN = generateGstin('27', 'AAACR5055K');

function makeInvoice(overrides = {}) {
  return computeInvoice({
    invoiceNumber: 'INV-001',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2B',
    supplierGstin: SUPPLIER,
    recipientGstin: BUYER_OUT,
    recipientName: 'Buyer Pvt Ltd',
    placeOfSupply: '29',
    lines: [{ description: 'Widget', hsn: '8471', quantity: 1, unitPrice: '1000.00', rate: 18 }],
    ...overrides,
  });
}

const build = (invoices, extra = {}) =>
  buildGstr1({ gstin: SUPPLIER, fp: '072026', invoices, ...extra });

test('inter-state B2B invoice lands in b2b with IGST items', () => {
  const result = build([makeInvoice()]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const entry = result.document.b2b[0];
  assert.equal(entry.ctin, BUYER_OUT);
  assert.equal(entry.inv[0].pos, '29');
  assert.equal(entry.inv[0].rchrg, 'N');
  assert.equal(entry.inv[0].inv_typ, 'R');
  assert.equal(entry.inv[0].itms[0].itm_det.iamt, 180);
  assert.equal(entry.inv[0].itms[0].itm_det.camt, 0);
  assert.equal(result.document.hash.length, 64);
});

test('intra-state B2B invoice lands in b2b with CGST and SGST items', () => {
  const result = build([makeInvoice({ recipientGstin: BUYER_IN, placeOfSupply: '27' })]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const detail = result.document.b2b[0].inv[0].itms[0].itm_det;
  assert.equal(detail.camt, 90);
  assert.equal(detail.samt, 90);
  assert.equal(detail.iamt, 0);
});

test('large inter-state B2C invoices go to b2cl above ₹2.5 lakh', () => {
  const invoice = makeInvoice({
    invoiceNumber: 'INV-B2CL',
    invoiceType: 'B2C',
    recipientGstin: null,
    recipientName: null,
    lines: [{ description: 'Machine', hsn: '8471', quantity: 1, unitPrice: '300000.00', rate: 18 }],
  });
  const result = build([invoice]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.b2cl.length, 1);
  assert.equal(result.document.b2cl[0].inv[0].val, 354000);
  assert.equal(result.document.b2cs, undefined);
});

test('small B2C invoices aggregate into b2cs by place and rate', () => {
  const a = makeInvoice({
    invoiceNumber: 'INV-B2C-1',
    invoiceType: 'B2C',
    recipientGstin: null,
    recipientName: null,
    placeOfSupply: '27',
    lines: [{ description: 'Item', hsn: '6109', quantity: 1, unitPrice: '1000.00', rate: 5 }],
  });
  const b = makeInvoice({
    invoiceNumber: 'INV-B2C-2',
    invoiceType: 'B2C',
    recipientGstin: null,
    recipientName: null,
    placeOfSupply: '27',
    lines: [{ description: 'Item', hsn: '6109', quantity: 1, unitPrice: '1000.00', rate: 5 }],
  });
  const result = build([a, b]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.b2cs.length, 1);
  assert.equal(result.document.b2cs[0].sply_ty, 'INTRA');
  assert.equal(result.document.b2cs[0].txval, 2000);
  assert.equal(result.document.b2cs[0].camt, 50);
});

test('exports use the exp section and a zero-rated rate', () => {
  const invoice = makeInvoice({
    invoiceNumber: 'INV-EXP',
    invoiceType: 'EXPORT_WP',
    recipientGstin: null,
    recipientName: 'Overseas Buyer',
    placeOfSupply: '96',
    lines: [{ description: 'Goods', hsn: '8471', quantity: 1, unitPrice: '1000.00', rate: 0 }],
  });
  const result = build([invoice]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.exp[0].exp_typ, 'WPAY');
});

test('nil and exempt supplies aggregate in the nil section', () => {
  const invoice = makeInvoice({
    invoiceNumber: 'INV-NIL',
    invoiceType: 'NIL',
    recipientGstin: null,
    recipientName: null,
    placeOfSupply: '27',
    nilType: 'EXEMPT',
    lines: [{ description: 'Exempt goods', hsn: '0401', quantity: 1, unitPrice: '500.00', rate: 0 }],
  });
  const result = build([invoice]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.nil.inv[0].sply_ty, 'INTRB2C');
  assert.equal(result.document.nil.inv[0].expt_amt, 500);
});

test('HSN summary is aggregated from invoice lines', () => {
  const result = build([makeInvoice(), makeInvoice({ invoiceNumber: 'INV-002' })]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.hsn.num, 1);
  assert.equal(result.document.hsn.data[0].hsn_sc, '8471');
  assert.equal(result.document.hsn.data[0].txval, 2000);
  assert.equal(result.document.hsn.data[0].qty, 2);
});

test('validator rejects a tax split that contradicts the place of supply', () => {
  const result = build([makeInvoice({ recipientGstin: BUYER_IN, placeOfSupply: '27' })]);
  const document = structuredClone(result.document);
  document.b2b[0].inv[0].itms[0].itm_det.iamt = 90;
  const validation = validateGstr1(document);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((error) => error.code === 'TAX_SPLIT'));
});

test('validator rejects duplicate invoice numbers', () => {
  const result = build([makeInvoice(), makeInvoice()]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'DUPLICATE_INVOICE'));
});

test('turnover above ₹5 crore requires HSN on every line', () => {
  const invoice = makeInvoice({
    lines: [{ description: 'No HSN', quantity: 1, unitPrice: '1000.00', rate: 18 }],
  });
  const result = build([invoice], { turnoverAbove5Cr: true });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'HSN_REQUIRED'));
});

test('invalid recipient GSTIN blocks a B2B invoice', () => {
  const invoice = makeInvoice();
  invoice.recipientGstin = '29AAACR5055K1Z0';
  const result = build([invoice]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'CTIN'));
});

test('invoice dates outside the return period produce a warning', () => {
  const result = build([makeInvoice({ invoiceNumber: 'INV-OUT', invoiceDate: '2026-08-02' })], { fp: '072026' });
  assert.ok(result.warnings.some((warning) => warning.code === 'DATE_OUTSIDE_PERIOD'));
});

test('credit notes for registered buyers land in cdnr', () => {
  const note = makeInvoice({ invoiceNumber: 'CN-001' });
  note.noteNumber = 'CN-001';
  note.noteDate = '2026-07-12';
  const result = buildGstr1({ gstin: SUPPLIER, fp: '072026', invoices: [makeInvoice()], creditNotes: [note] });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.cdnr[0].ctin, BUYER_OUT);
  assert.equal(result.document.cdnr[0].nt[0].ntty, 'C');
  assert.equal(result.document.cdnr[0].nt[0].nt_num, 'CN-001');
  assert.equal(result.document.cdnr[0].nt[0].itms[0].itm_det.iamt, 180);
});

test('builder accepts raw invoices and computes them', () => {
  const raw = {
    invoiceNumber: 'INV-RAW',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2B',
    supplierGstin: SUPPLIER,
    recipientGstin: BUYER_OUT,
    recipientName: 'Buyer',
    placeOfSupply: '29',
    lines: [{ description: 'Widget', hsn: '8471', quantity: 1, unitPrice: '1000.00', rate: 18 }],
  };
  const result = build([raw]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.b2b[0].inv[0].val, 1180);
});
