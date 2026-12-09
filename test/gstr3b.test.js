import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGstr3b, computeLiability } from '../src/documents/gstr3b.js';
import { computeInvoice } from '../src/domain/tax-engine.js';
import { generateGstin } from '../src/domain/gstin.js';

const SUPPLIER = generateGstin('27', 'AAGCB7383J');

test('set-off order uses IGST credit first, then CGST, then SGST', () => {
  const result = computeLiability({
    liability: { igst: 100, cgst: 50, sgst: 50, cess: 10 },
    credit: { igst: 120, cgst: 30, sgst: 30, cess: 0 },
  });
  assert.deepEqual(result.utilised, { igst: 100, cgst: 50, sgst: 30, cess: 0 });
  assert.deepEqual(result.cashPayable, { igst: 0, cgst: 0, sgst: 20, cess: 10 });
  assert.deepEqual(result.closingCredit, { igst: 0, cgst: 0, sgst: 0, cess: 0 });
  assert.equal(result.cashPayableTotal, 30);
});

test('CGST credit cannot be used against SGST liability', () => {
  const result = computeLiability({
    liability: { igst: 0, cgst: 100, sgst: 100, cess: 0 },
    credit: { igst: 0, cgst: 150, sgst: 0, cess: 0 },
  });
  assert.deepEqual(result.cashPayable, { igst: 0, cgst: 0, sgst: 100, cess: 0 });
  assert.deepEqual(result.closingCredit, { igst: 0, cgst: 50, sgst: 0, cess: 0 });
});

test('excess IGST credit spills to CGST then SGST', () => {
  const result = computeLiability({
    liability: { igst: 10, cgst: 20, sgst: 30, cess: 0 },
    credit: { igst: 100, cgst: 0, sgst: 0, cess: 0 },
  });
  assert.deepEqual(result.cashPayable, { igst: 0, cgst: 0, sgst: 0, cess: 0 });
  assert.deepEqual(result.closingCredit, { igst: 40, cgst: 0, sgst: 0, cess: 0 });
});

test('GSTR-3B derives 3.1(a) and 3.1(b) from invoices', () => {
  const taxable = computeInvoice({
    invoiceNumber: 'INV-1',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2C',
    supplierGstin: SUPPLIER,
    placeOfSupply: '27',
    lines: [{ unitPrice: '1000.00', rate: 18 }],
  });
  const zero = computeInvoice({
    invoiceNumber: 'INV-2',
    invoiceDate: '2026-07-10',
    invoiceType: 'EXPORT_WOP',
    supplierGstin: SUPPLIER,
    placeOfSupply: '96',
    lines: [{ unitPrice: '500.00', rate: 0 }],
  });
  const result = buildGstr3b({
    gstin: SUPPLIER,
    retPeriod: '072026',
    invoices: [taxable, zero],
    itc: { available: { cgst: 50, sgst: 50 } },
  });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const { osup_det, osup_zero } = result.document.sup_details;
  assert.equal(osup_det.txval, 1000);
  assert.equal(osup_det.camt, 90);
  assert.equal(osup_det.samt, 90);
  assert.equal(osup_zero.txval, 500);
  assert.deepEqual(result.document.itc_elg.itc_net, { iamt: 0, camt: 50, samt: 50, csamt: 0 });
  assert.equal(result.setOff.cashPayable.cgst, 40);
  assert.equal(result.setOff.cashPayable.sgst, 40);
});

test('inward reverse charge appears in 3.1(d) and in liability', () => {
  const result = buildGstr3b({
    gstin: SUPPLIER,
    retPeriod: '072026',
    inwardReverseCharge: { taxableValue: '1000.00', igst: '180.00' },
    itc: { available: { igst: 180 } },
  });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.document.sup_details.isup_rev.txval, 1000);
  assert.equal(result.document.sup_details.isup_rev.iamt, 180);
  assert.equal(result.setOff.cashPayable.igst, 0);
  assert.equal(result.setOff.closingCredit.igst, 0);
});

test('reversed ITC above available credit is rejected', () => {
  const result = buildGstr3b({
    gstin: SUPPLIER,
    retPeriod: '072026',
    itc: { available: { igst: 50 }, reversed: { igst: 100 } },
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'ITC_NEGATIVE'));
});

test('invalid GSTIN and return period are reported', () => {
  const result = buildGstr3b({ gstin: 'nope', retPeriod: '13-2026' });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'GSTIN'));
  assert.ok(result.errors.some((error) => error.code === 'RET_PERIOD'));
});

test('reverse-charge outward supply stays out of the self-assessed liability', () => {
  const rcm = computeInvoice({
    invoiceNumber: 'INV-RCM',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2B',
    supplierGstin: SUPPLIER,
    recipientGstin: generateGstin('29', 'AAACR5055K'),
    placeOfSupply: '29',
    reverseCharge: true,
    lines: [{ unitPrice: '1000.00', rate: 18 }],
  });
  const result = buildGstr3b({ gstin: SUPPLIER, retPeriod: '072026', invoices: [rcm] });
  assert.equal(result.document.sup_details.osup_det.txval, 1000);
  assert.equal(result.document.sup_details.osup_det.iamt, 0);
  assert.equal(result.setOff.cashPayableTotal, 0);
});
