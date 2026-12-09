import test from 'node:test';
import assert from 'node:assert/strict';
import { importGstr1 } from '../src/documents/gstr1-import.js';

const SUPPLIER = '27AAGCB7383J1Z8';
const BUYER = '29AAACR5055K1Z3';

function portalDocument() {
  return {
    gstin: SUPPLIER,
    fp: '072026',
    version: 'GSTR1-1.1',
    hash: 'abc123',
    gstr1: {
      b2b: [
        {
          ctin: BUYER,
          inv: [
            {
              inum: 'INV/1',
              invdt: '10-07-2026',
              val: 1180,
              pos: '29',
              rchrg: 'N',
              inv_typ: 'R',
              itms: [{ itm_det: { txval: 1000, rt: 18, iamt: 180, camt: 0, samt: 0, csamt: 0 } }],
            },
          ],
        },
      ],
      b2cl: [
        {
          pos: '29',
          inv: [
            {
              inum: 'B2C/1',
              invdt: '11-07-2026',
              val: 295000,
              pos: '29',
              itms: [{ itm_det: { txval: 250000, rt: 18, iamt: 45000 } }],
            },
          ],
        },
      ],
      b2cs: [{ pos: '27', txval: 10000, rt: 18, camt: 900, samt: 900, sply_ty: 'INTRA' }],
      exp: [
        {
          exp_typ: 'WOPAY',
          inv: [
            {
              inum: 'EXP/1',
              invdt: '12-07-2026',
              val: 5000,
              itms: [{ itm_det: { txval: 5000, rt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 } }],
            },
          ],
        },
      ],
      cdnr: [
        {
          ctin: BUYER,
          nt: [
            {
              ntty: 'C',
              nt_num: 'CN/1',
              nt_dt: '13-07-2026',
              val: 590,
              pos: '29',
              itms: [{ itm_det: { txval: 500, rt: 18, iamt: 90 } }],
            },
          ],
        },
      ],
      nil: { inv: [{ nil_amt: 1000, expt_amt: 2000, ngsup_amt: 0, sply_ty: 'INTRB2C' }] },
      hsn: {
        data: [
          { num: 1, hsn_sc: '8471', uqc: 'NOS', qty: 1, txval: 268500, iamt: 45090, camt: 900, samt: 900, csamt: 0 },
        ],
      },
      doc_issue: { doc_det: [{ docs: [{ num: 1, from: '1', to: '2', tot: 2, dec: 'N' }] }] },
    },
  };
}

test('a downloaded GSTR-1 envelope is summarised by section', () => {
  const result = importGstr1(portalDocument());
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.gstin, SUPPLIER);
  assert.equal(result.fp, '072026');
  assert.equal(result.period, 'July 2026');
  assert.equal(result.hashPresent, true);
  assert.equal(result.sections.b2b.taxable, 1000);
  assert.equal(result.sections.b2b.igst, 180);
  assert.equal(result.sections.b2cl.taxable, 250000);
  assert.equal(result.sections.b2cs.taxable, 10000);
  assert.equal(result.sections.exp.taxable, 5000);
  assert.equal(result.sections.nil.taxable, 3000);
  assert.equal(result.notes.credit.taxable, 500);
  assert.equal(result.notes.credit.tax, 90);
  assert.equal(result.totals.invoices, 4);
  assert.equal(result.totals.taxable, 266000);
  assert.equal(result.totals.nilExempt, 3000);
  assert.equal(result.totals.outwardValue, 268500);
  assert.equal(result.totals.igst, 45090);
  assert.equal(result.totals.cgst, 900);
  assert.equal(result.totals.sgst, 900);
  assert.equal(result.totals.tax, 46890);
  assert.equal(result.totals.value, 315390);
  assert.equal(result.sections.hsn.taxable, 268500);
  assert.equal(result.sections.docIssue.count, 2);
  assert.ok(!result.warnings.some((warning) => warning.code === 'HSN_MISMATCH'));
});

test('provider envelopes and JSON strings are unwrapped', () => {
  const nested = { data: { docdata: portalDocument() } };
  const fromObject = importGstr1(nested);
  assert.equal(fromObject.valid, true, JSON.stringify(fromObject.errors));
  assert.equal(fromObject.source.envelope, true);
  assert.equal(fromObject.totals.value, 315390);

  const fromString = importGstr1(JSON.stringify(portalDocument()));
  assert.equal(fromString.valid, true, JSON.stringify(fromString.errors));
  assert.equal(fromString.gstin, SUPPLIER);
});

test('amendments are reported but never added to the original totals', () => {
  const document = portalDocument();
  document.gstr1.b2ba = [
    {
      ctin: BUYER,
      inv: [
        {
          inum: 'INV/1',
          invdt: '10-07-2026',
          val: 590,
          pos: '29',
          rchrg: 'N',
          inv_typ: 'R',
          itms: [{ itm_det: { txval: 500, rt: 18, iamt: 90 } }],
        },
      ],
    },
  ];
  const result = importGstr1(document);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.amendments.b2ba.taxable, 500);
  assert.equal(result.totals.taxable, 266000);
  assert.ok(result.warnings.some((warning) => warning.code === 'AMENDMENTS_PRESENT'));
});

test('an HSN summary that does not agree raises a warning, not an error', () => {
  const document = portalDocument();
  document.gstr1.hsn.data[0].txval = 1000;
  const result = importGstr1(document);
  assert.equal(result.valid, true);
  const warning = result.warnings.find((entry) => entry.code === 'HSN_MISMATCH');
  assert.ok(warning);
  assert.match(warning.message, /268500/);
});

test('missing identity, a bad period and no sections are explicit errors', () => {
  const empty = importGstr1({});
  assert.equal(empty.valid, false);
  assert.ok(empty.errors.some((error) => error.code === 'SECTIONS'));

  const bad = portalDocument();
  bad.gstin = '27NOTAGSTIN0000';
  bad.fp = '2026-07';
  const result = importGstr1(bad);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'GSTIN'));
  assert.ok(result.errors.some((error) => error.code === 'FP'));
});

test('the optional strict validation reuses the GSTR-1 validator', () => {
  const result = importGstr1(portalDocument(), { validate: true });
  assert.equal(result.valid, true);
  assert.equal(result.validation.valid, true, JSON.stringify(result.validation.errors));
});

test('import does not mutate the supplied document', () => {
  const document = portalDocument();
  const before = JSON.stringify(document);
  importGstr1(document);
  assert.equal(JSON.stringify(document), before);
});
