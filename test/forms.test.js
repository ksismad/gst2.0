import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GST_FORMS,
  FORM_CATEGORIES,
  findForm,
  groupedForms,
  UPLOADABLE_RETURN_TYPES,
  DOWNLOADABLE_RETURN_TYPES,
} from '../src/documents/catalog.js';
import { buildGstr9, reconcileGstr9c } from '../src/documents/annual.js';
import {
  buildGstr4,
  buildCmp08,
  buildGstr6,
  buildGstr7,
  buildGstr8,
  buildItc04,
  buildPmt06,
  buildDrc03,
  SPECIAL_BUILDERS,
} from '../src/documents/special.js';

const GSTIN = '27AAGCB7383J1Z8';

function gstr1Document() {
  return {
    gstin: GSTIN,
    fp: '032025',
    b2b: [
      {
        ctin: '29AAACR5055K1Z3',
        inv: [
          {
            inum: 'INV-1',
            idt: '10-03-2025',
            val: 1180,
            itms: [
              { itm_det: { txval: 600, iamt: 108 } },
              { itm_det: { txval: 400, iamt: 72 } },
            ],
          },
        ],
      },
    ],
    b2cs: [{ txval: 500, iamt: 90 }],
    nil: { inv: [{ nil_amt: 100 }] },
    hsn: { data: [{ hsn_sc: '8471', uqc: 'NOS', qty: 2, txval: 1000, iamt: 180 }] },
  };
}

function gstr3bDocument() {
  return {
    gstin: GSTIN,
    ret_period: '032025',
    sup_details: { osup_det: { txval: 1000, iamt: 180 } },
    itc_elg: {
      itc_avl: [{ ty: 'IMPG', iamt: 100, camt: 50, samt: 50 }],
      itc_rev: [],
      itc_inelg: [],
    },
  };
}

const rowOf = (tables, table, code) => (tables[table] ?? []).find((entry) => entry.table === code);

test('catalog resolves codes and groups the form set', () => {
  assert.equal(findForm('gstr 3b').code, 'GSTR-3B');
  assert.equal(findForm('GSTR3B').code, 'GSTR-3B');
  assert.equal(findForm('itc04').code, 'ITC-04');
  assert.equal(findForm('nope'), null);
  const groups = groupedForms();
  assert.equal(groups.length, FORM_CATEGORIES.length);
  assert.equal(groups.reduce((sum, group) => sum + group.forms.length, 0), GST_FORMS.length);
  assert.ok(UPLOADABLE_RETURN_TYPES.includes('GSTR-1'));
  assert.ok(!UPLOADABLE_RETURN_TYPES.includes('IRN'));
  assert.ok(DOWNLOADABLE_RETURN_TYPES.includes('GSTR-2B'));
  assert.ok(!DOWNLOADABLE_RETURN_TYPES.includes('EWB'));
});

test('GSTR-9 aggregates GSTR-1 and GSTR-3B into annual tables', () => {
  const result = buildGstr9({ gstin: GSTIN, fy: '2024-25', gstr1: gstr1Document(), gstr3b: gstr3bDocument() });
  assert.equal(result.valid, true);
  assert.equal(result.form, 'GSTR-9');

  const t4b = rowOf(result.tables, 4, '4B');
  assert.equal(t4b.txval, 1000);
  assert.equal(t4b.iamt, 180);

  const t4a = rowOf(result.tables, 4, '4A');
  assert.equal(t4a.txval, 500);

  const t4n = rowOf(result.tables, 4, '4N');
  assert.equal(t4n.txval, 1500);
  assert.equal(t4n.iamt, 270);

  const t6n = rowOf(result.tables, 6, '6N');
  assert.equal(t6n.txval, 0);
  assert.equal(t6n.iamt, 100);
  assert.equal(t6n.camt, 50);

  assert.equal(result.summary.taxPayable.igst, 270);
  assert.equal(result.summary.itcPortal, 0);
  assert.equal(result.tables[18].length, 1);
  assert.ok(result.notes.some((note) => note.includes('portal')));
});

test('GSTR-9 flags missing tax paid and accepts a provider document unchanged', () => {
  const result = buildGstr9({ gstin: GSTIN, fy: '2024-25', gstr1: gstr1Document() });
  assert.ok(result.warnings.some((warning) => warning.includes('table 9')));

  const portal = { gstin: GSTIN, any: 'utility-shape' };
  const passthrough = buildGstr9({ gstin: GSTIN, fy: '2024-25', portalDocument: portal });
  assert.equal(passthrough.format, 'portal');
  assert.deepEqual(passthrough.document, portal);
});

test('GSTR-9 rejects an invalid GSTIN and financial year', () => {
  const result = buildGstr9({ gstin: '27AAGCB7383J1Z9', fy: '2024' });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'GSTIN'));
  assert.ok(result.errors.some((error) => error.code === 'FY'));
});

test('GSTR-9C reports turnover, tax and ITC differences with reasons', () => {
  const gstr9 = buildGstr9({ gstin: GSTIN, fy: '2024-25', gstr1: gstr1Document(), gstr3b: gstr3bDocument() });
  const result = reconcileGstr9c({
    gstr9,
    audited: { turnover: 1600, taxPayable: 280, itcAvailed: 210 },
    reasons: { tax: 'Rate difference on one invoice', itc: 'Credit note received after cut-off' },
  });
  assert.equal(result.form, 'GSTR-9C');
  assert.equal(result.rows.find((row) => row.table === '5').difference, 0);
  assert.equal(result.rows.find((row) => row.table === '7').difference, 10);
  assert.equal(result.rows.find((row) => row.table === '8').difference, 10);
  assert.equal(result.rows.find((row) => row.table === '7').reason, 'Rate difference on one invoice');
  assert.equal(result.summary.additionalCashPayable, 10);
});

test('GSTR-4 consolidates composition turnover, reverse charge and ITC', () => {
  const result = buildGstr4({
    gstin: GSTIN,
    fy: '2024-25',
    turnover: 12_00_000,
    outward: { taxable: 10_00_000, nilExempt: 50_000, nonGst: 1_50_000 },
    inwardReverseCharge: { cgst: 9_000, sgst: 9_000 },
    itc: { availed: { igst: 5_000 }, reversed: { igst: 1_000 } },
    taxPaid: { cgst: 9_000, sgst: 9_000, interest: 100 },
  });
  assert.equal(result.valid, true);
  assert.equal(result.document.table4.total, 12_00_000);
  assert.equal(result.document.table5.total, 18_000);
  assert.equal(result.document.table6.netItc.igst, 4_000);
  assert.equal(result.summary.taxPayable, 18_000);
  assert.equal(result.summary.taxPaid, 18_000);
  assert.equal(result.summary.interest, 100);
});

test('CMP-08 totals the quarter and warns when payment is missing', () => {
  const result = buildCmp08({
    gstin: GSTIN,
    fp: '062026',
    outward: { taxable: 3_00_000 },
    taxPayable: { cgst: 3_000, sgst: 3_000 },
  });
  assert.equal(result.document.table4.total, 6_000);
  assert.ok(result.warnings.some((warning) => warning.includes('no payment')));
});

test('GSTR-6 distributes ISD credit and validates recipients', () => {
  const result = buildGstr6({
    gstin: GSTIN,
    fp: '072026',
    itcAvailable: { igst: 1_000 },
    distributions: [
      { recipientGstin: '29AAACR5055K1Z3', documentNumber: 'ISD-1', igst: 400 },
      { recipientGstin: '', igst: 100 },
    ],
  });
  assert.equal(result.valid, false);
  assert.equal(result.document.table3.length, 1);
  assert.equal(result.summary.creditDistributed, 400);
});

test('GSTR-7 totals TDS and reports pending deposit', () => {
  const result = buildGstr7({
    gstin: GSTIN,
    fp: '072026',
    deductions: [
      { deducteeGstin: '29AAACR5055K1Z3', invoiceNumber: 'TDS-1', taxableValue: 1_00_000, igst: 1_000, deposited: 600 },
      { deducteeGstin: '29AAACR5055K1Z3', invoiceNumber: 'TDS-2', taxableValue: 1_00_000, igst: 2_000, deposited: 2_000 },
    ],
  });
  assert.equal(result.valid, true);
  assert.equal(result.summary.taxDeducted, 3_000);
  assert.equal(result.summary.deposited, 2_600);
  assert.equal(result.summary.pending, 400);
});

test('GSTR-8 totals TCS on net supplies', () => {
  const result = buildGstr8({
    gstin: GSTIN,
    fp: '072026',
    supplies: [{ supplierGstin: '29AAACR5055K1Z3', netSupplies: 1_00_000, igst: 500 }],
  });
  assert.equal(result.summary.netSupplies, 1_00_000);
  assert.equal(result.summary.tcsCollected, 500);
});

test('ITC-04 summarises job-work movements by direction and type', () => {
  const result = buildItc04({
    gstin: GSTIN,
    fy: '2026-27',
    quarter: 'Q1',
    entries: [
      { challanNumber: 'C-1', jobWorkerGstin: '29AAACR5055K1Z3', direction: 'sent', type: 'input', quantity: 10, taxableValue: 5_000 },
      { challanNumber: 'C-2', jobWorkerGstin: '29AAACR5055K1Z3', direction: 'receivedBack', type: 'input', quantity: 8, taxableValue: 4_000 },
      { challanNumber: 'C-3', jobWorkerGstin: '29AAACR5055K1Z3', direction: 'sent', type: 'capital', quantity: 1, taxableValue: 50_000 },
    ],
  });
  assert.equal(result.valid, true);
  assert.equal(result.document.table4.inputsSent.quantity, 10);
  assert.equal(result.document.table4.capitalSent.taxableValue, 50_000);
  assert.equal(result.document.table5.inputsReceivedBack.taxableValue, 4_000);
  assert.equal(result.summary.entries, 3);
});

test('PMT-06 and DRC-03 total payment heads and warn on missing cause', () => {
  const challan = buildPmt06({ gstin: GSTIN, period: '072026', heads: { igst: 1_000, interest: 100, lateFee: 50 } });
  assert.equal(challan.summary.total, 1_150);

  const drc = buildDrc03({ gstin: GSTIN, heads: { cgst: 500 }, interest: 25 });
  assert.equal(drc.summary.total, 525);
  assert.ok(drc.warnings.some((warning) => warning.includes('cause')));
});

test('each special builder is exposed by code and rejects a bad GSTIN', () => {
  for (const [code, builder] of Object.entries(SPECIAL_BUILDERS)) {
    const result = builder({ gstin: 'bad' });
    assert.equal(result.valid, false, code);
    assert.ok(result.errors.some((error) => error.code === 'GSTIN'), code);
  }
});
