/**
 * GSTR-9 annual return and GSTR-9C reconciliation.
 *
 * The builders aggregate the JSON a taxpayer already has (GSTR-1, GSTR-3B,
 * GSTR-2B) plus optional book figures. They produce a table-by-table
 * preparation document with exact rupee arithmetic. They are not a substitute
 * for the portal's GSTR-9 offline utility: the provider/portal owns the final
 * upload schema, so a caller can pass `portalDocument` when they have the
 * utility's JSON.
 *
 * Amounts use the portal's short keys (txval, iamt, camt, samt, csamt) and
 * rupee numbers. Sums are rounded once at the end of each table.
 */

import { validateGstin } from '../domain/gstin.js';

const HEADS = ['iamt', 'camt', 'samt', 'csamt'];

function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function amount(value = {}) {
  return {
    txval: round2(number(value.txval ?? value.taxable ?? value.taxableValue)),
    iamt: round2(number(value.iamt ?? value.igst)),
    camt: round2(number(value.camt ?? value.cgst)),
    samt: round2(number(value.samt ?? value.sgst)),
    csamt: round2(number(value.csamt ?? value.cess)),
  };
}

function zero() {
  return { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
}

function add(target, source, sign = 1) {
  target.txval += sign * number(source.txval);
  for (const head of HEADS) target[head] += sign * number(source[head]);
  return target;
}

function total(heads) {
  return round2(heads.iamt + heads.camt + heads.samt + heads.csamt);
}

function finalise(row) {
  return {
    txval: round2(number(row.txval)),
    iamt: round2(number(row.iamt)),
    camt: round2(number(row.camt)),
    samt: round2(number(row.samt)),
    csamt: round2(number(row.csamt)),
  };
}

function row(table, label, value = zero()) {
  return { table, label, ...finalise(value) };
}

function itemsTotal(items) {
  const result = zero();
  for (const item of Array.isArray(items) ? items : []) {
    add(result, amount(item?.itm_det ?? item?.itmDet ?? item));
  }
  return result;
}

/**
 * Normalise the portal GSTR-1 JSON held for a financial year.
 * Accepts one document, an array, or `{ returns: [...] }`.
 * @param {any} input
 */
export function normaliseAnnualGstr1(input) {
  const documents = Array.isArray(input?.returns)
    ? input.returns
    : Array.isArray(input)
      ? input
      : input
        ? [input]
        : [];
  const buckets = {
    b2b: zero(),
    b2bSezWithPayment: zero(),
    b2bSezWithoutPayment: zero(),
    deemedExport: zero(),
    b2c: zero(),
    exportsWithPayment: zero(),
    exportsWithoutPayment: zero(),
    creditNotes: zero(),
    debitNotes: zero(),
    nilExempt: zero(),
    nonGst: zero(),
    advances: zero(),
    hsn: [],
  };

  for (const document of documents) {
    const doc = document?.docdata ?? document?.data ?? document ?? {};
    for (const entry of doc.b2b ?? []) {
      for (const invoice of entry.inv ?? entry.invoices ?? []) {
        const value = itemsTotal(invoice.itms ?? invoice.items);
        const type = String(invoice.inv_typ ?? invoice.invType ?? 'R').toUpperCase();
        if (type === 'SEZWP') add(buckets.b2bSezWithPayment, value);
        else if (type === 'SEZWOP') add(buckets.b2bSezWithoutPayment, value);
        else if (type === 'DE') add(buckets.deemedExport, value);
        else add(buckets.b2b, value);
      }
    }
    for (const group of doc.b2cl ?? []) {
      for (const invoice of group.inv ?? []) add(buckets.b2c, itemsTotal(invoice.itms ?? invoice.items));
    }
    for (const entry of doc.b2cs ?? []) add(buckets.b2c, amount(entry));
    for (const group of doc.exp ?? []) {
      const withPayment = String(group.exp_typ ?? group.expType ?? '').toUpperCase() === 'WPAY';
      for (const invoice of group.inv ?? []) {
        add(withPayment ? buckets.exportsWithPayment : buckets.exportsWithoutPayment, itemsTotal(invoice.itms ?? invoice.items));
      }
    }
    for (const group of doc.cdnr ?? []) {
      for (const note of group.nt ?? group.notes ?? []) {
        const value = itemsTotal(note.itms ?? note.items);
        if (String(note.ntty ?? note.noteType).toUpperCase() === 'D') add(buckets.debitNotes, value);
        else add(buckets.creditNotes, value);
      }
    }
    for (const group of doc.cdnur ?? []) {
      for (const note of group.nt ?? group.notes ?? []) {
        const value = itemsTotal(note.itms ?? note.items);
        if (String(note.ntty ?? note.noteType).toUpperCase() === 'D') add(buckets.debitNotes, value);
        else add(buckets.creditNotes, value);
      }
    }
    for (const entry of doc.nil?.inv ?? doc.nil ?? []) {
      add(buckets.nilExempt, { txval: number(entry.nil_amt) + number(entry.expt_amt) });
      add(buckets.nonGst, { txval: number(entry.ngsup_amt) });
    }
    for (const entry of doc.at ?? []) add(buckets.advances, amount(entry));
    for (const entry of doc.txp ?? []) add(buckets.advances, amount(entry));
    for (const entry of doc.hsn?.data ?? doc.hsn ?? []) {
      buckets.hsn.push({
        hsn: entry.hsn_sc ?? entry.hsn ?? '',
        description: entry.desc ?? '',
        uqc: entry.uqc ?? 'OTH',
        quantity: number(entry.qty),
        ...amount(entry),
      });
    }
  }
  return buckets;
}

/** Sum a GSTR-3B field across the financial year. */
function sumGstr3b(input, selector) {
  const documents = Array.isArray(input?.returns) ? input.returns : Array.isArray(input) ? input : input ? [input] : [];
  const result = zero();
  for (const document of documents) {
    const doc = document?.docdata ?? document?.data ?? document;
    const value = selector(doc ?? {}) ?? {};
    add(result, amount(value));
  }
  return result;
}

function aggregate3bItc(input, key) {
  const documents = Array.isArray(input?.returns) ? input.returns : Array.isArray(input) ? input : input ? [input] : [];
  const result = zero();
  for (const document of documents) {
    const doc = document?.docdata ?? document?.data ?? document;
    for (const entry of doc?.itc_elg?.[key] ?? []) add(result, amount(entry));
  }
  return result;
}

function aggregateGstr2b(input) {
  const documents = Array.isArray(input?.returns) ? input.returns : Array.isArray(input) ? input : input ? [input] : [];
  const result = zero();
  for (const document of documents) {
    const doc = document?.docdata ?? document?.data ?? document ?? {};
    for (const entry of doc.b2b ?? []) {
      for (const invoice of entry.inv ?? entry.invoices ?? []) add(result, itemsTotal(invoice.itms ?? invoice.items));
    }
    for (const entry of doc.cdnr ?? []) {
      for (const note of entry.nt ?? entry.notes ?? []) add(result, itemsTotal(note.itms ?? note.items), -1);
    }
  }
  return result;
}

const NIL = zero();

/**
 * Build a GSTR-9 preparation document.
 *
 * @param {{
 *   gstin: string,
 *   fy: string,
 *   gstr1?: any,
 *   gstr3b?: any,
 *   gstr2b?: any,
 *   influences?: any,
 *   advances?: any,
 *   inwardReverseCharge?: any,
 *   itc?: { inputs?: any, services?: any, capital?: any, rcm?: any, isd?: any, jobWork?: any, reclaimed?: any, reversed?: any, ineligible?: any },
 *   taxPaid?: { igst?: any, cgst?: any, sgst?: any, cess?: any, interest?: any, lateFee?: any, penalty?: any, others?: any },
 *   jobWork?: { sent?: any, receivedBack?: any, pending?: any },
 *   composition?: { received?: any, deemed?: any },
 *   portalDocument?: unknown,
 * }} input
 */
export function buildGstr9(input = {}) {
  const errors = [];
  const warnings = [];
  const notes = [];

  const check = validateGstin(input.gstin);
  if (!check.valid) errors.push({ path: 'gstin', code: 'GSTIN', message: check.errors[0]?.message ?? 'invalid GSTIN' });
  const fy = String(input.fy ?? '').trim();
  if (!/^\d{4}-\d{2}$/.test(fy)) errors.push({ path: 'fy', code: 'FY', message: 'fy must be the financial year label, e.g. 2024-25' });

  if (input.portalDocument) {
    return {
      form: 'GSTR-9',
      gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      fy,
      valid: errors.length === 0,
      errors,
      warnings,
      notes: ['Returned the caller-supplied portal document unchanged.'],
      document: input.portalDocument,
      format: 'portal',
    };
  }

  const g1 = normaliseAnnualGstr1(input.gstr1);
  const g3 = {
    outward: sumGstr3b(input.gstr3b, (doc) => doc?.sup_details?.osup_det),
    zeroRated: sumGstr3b(input.gstr3b, (doc) => doc?.sup_details?.osup_zero),
    nilExempt: sumGstr3b(input.gstr3b, (doc) => doc?.sup_details?.osup_nil_exmp),
    nonGst: sumGstr3b(input.gstr3b, (doc) => doc?.sup_details?.osup_nongst),
    inwardRcm: sumGstr3b(input.gstr3b, (doc) => doc?.sup_details?.isup_rev),
    itcAvailed: aggregate3bItc(input.gstr3b, 'itc_avl'),
    itcReversed: aggregate3bItc(input.gstr3b, 'itc_rev'),
    itcIneligible: aggregate3bItc(input.gstr3b, 'itc_inelg'),
  };
  const itc2b = aggregateGstr2b(input.gstr2b);

  const advances = input.advances ? amount(typeof input.advances === 'object' && 'txval' in input.advances ? input.advances : { txval: input.advances }) : NIL;
  const inwardRcm = input.inwardReverseCharge ? amount(input.inwardReverseCharge) : g3.inwardRcm;
  const itc = input.itc ?? {};

  const t4a = { ...g1.b2c };
  const t4b = { ...g1.b2b };
  const t4c = { ...g1.exportsWithPayment };
  const t4d = { ...g1.b2bSezWithPayment };
  const t4e = { ...g1.deemedExport };
  const t4f = { ...advances };
  const t4g = { ...inwardRcm };
  const t4h = zero();
  for (const value of [t4a, t4b, t4c, t4d, t4e, t4f, t4g]) add(t4h, value);
  const t4i = { ...g1.creditNotes };
  const t4j = { ...g1.debitNotes };
  const t4k = zero();
  const t4l = zero();
  const t4m = zero();
  add(t4m, t4i, -1);
  add(t4m, t4j);
  add(t4m, t4k);
  add(t4m, t4l, -1);
  const t4n = zero();
  add(t4n, t4h);
  add(t4n, t4m);

  const t5a = { ...g1.exportsWithoutPayment };
  const t5b = { ...g1.b2bSezWithoutPayment };
  const t5c = input.deemedExportWithoutPayment ? amount(input.deemedExportWithoutPayment) : zero();
  const t5d = { ...g1.nilExempt };
  const t5e = { ...g1.nonGst };
  const t5f = zero();
  for (const value of [t5a, t5b, t5c, t5d, t5e]) add(t5f, value);

  if (g1.b2c.txval > 0 && g1.b2b.txval === 0) {
    warnings.push('No B2B outward supplies were found; confirm the GSTR-1 document covers the full year.');
  }

  const itcRow = (value) => amount(value);
  const t6b = itcRow(itc.inputs);
  const t6c = itcRow(itc.services);
  const t6d = itcRow(itc.capital);
  const t6e = itcRow(itc.rcm);
  const t6f = itcRow(itc.isd);
  const t6g = itcRow(itc.jobWork);
  const t6h = itcRow(itc.reclaimed);
  const t6a = zero();
  for (const value of [t6b, t6c, t6d, t6e, t6f, t6g, t6h]) add(t6a, value);
  // When no breakdown is supplied, the GSTR-3B total is the only fact we have.
  if (t6a.txval === 0 && total(g3.itcAvailed) > 0) add(t6a, g3.itcAvailed);
  const t6i = { ...t6a };
  const t6j = itc.reversed ? itcRow(itc.reversed) : { ...g3.itcReversed };
  const t6n = zero();
  add(t6n, t6i);
  add(t6n, t6j, -1);

  const t7a = { ...t6j };
  const t7h = itc.ineligible ? itcRow(itc.ineligible) : { ...g3.itcIneligible };
  const t7i = zero();
  add(t7i, t7a);
  add(t7i, t7h);

  const t8a = { ...itc2b };
  const t8b = { ...t6a };
  const t8c = input.previousYearItc2b ? amount(input.previousYearItc2b) : zero();
  const t8d = input.previousYearItcBooks ? amount(input.previousYearItcBooks) : zero();

  const taxableOutward = t4n;
  const taxPaid = input.taxPaid ?? {};
  const paid = {
    igst: number(taxPaid.igst ?? taxPaid.iamt),
    cgst: number(taxPaid.cgst ?? taxPaid.camt),
    sgst: number(taxPaid.sgst ?? taxPaid.samt),
    cess: number(taxPaid.cess ?? taxPaid.csamt),
    interest: number(taxPaid.interest),
    lateFee: number(taxPaid.lateFee),
    penalty: number(taxPaid.penalty),
    others: number(taxPaid.others),
  };
  const t9a = { txval: taxableOutward.txval, ...amount(taxableOutward) };
  const t9b = { txval: 0, iamt: paid.igst, camt: paid.cgst, samt: paid.sgst, csamt: paid.cess };
  const t9k = { txval: 0, iamt: paid.interest, camt: paid.lateFee, samt: paid.penalty, csamt: paid.others };
  const t9l = zero();
  add(t9l, t9b);
  add(t9l, t9k);

  const t14a = input.composition?.received ? amount(input.composition.received) : zero();
  const t14b = input.composition?.deemed ? amount(input.composition.deemed) : zero();
  const t14 = zero();
  add(t14, t14a);
  add(t14, t14b);

  const t18 = new Map();
  for (const item of g1.hsn) {
    const key = `${item.hsn}|${item.uqc}`;
    if (!t18.has(key)) t18.set(key, { hsn: item.hsn, uqc: item.uqc, description: item.description, quantity: 0, ...zero() });
    const bucket = t18.get(key);
    bucket.quantity += number(item.quantity);
    add(bucket, item);
  }

  const tables = {
    4: [
      row('4A', 'Supplies to unregistered persons (B2C)', t4a),
      row('4B', 'Supplies to registered persons (B2B)', t4b),
      row('4C', 'Zero-rated supplies on payment of tax', t4c),
      row('4D', 'Supplies to SEZ units/developers on payment of tax', t4d),
      row('4E', 'Deemed exports', t4e),
      row('4F', 'Advances on which tax was paid', t4f),
      row('4G', 'Inward supplies liable to reverse charge', t4g),
      row('4H', 'Sub-total (4A to 4G)', t4h),
      row('4I', 'Credit notes issued in the year', t4i),
      row('4J', 'Debit notes issued in the year', t4j),
      row('4K', 'Supplies/tax increased through amendments', t4k),
      row('4L', 'Supplies/tax reduced through amendments', t4l),
      row('4M', 'Sub-total (4I to 4L, net)', t4m),
      row('4N', 'Total supplies and advances on which tax is payable', t4n),
    ],
    5: [
      row('5A', 'Exports under bond/LUT without payment', t5a),
      row('5B', 'Supplies to SEZ without payment', t5b),
      row('5C', 'Deemed exports without payment', t5c),
      row('5D', 'Nil-rated, exempt and non-GST supplies', t5d),
      row('5E', 'Non-GST outward supplies', t5e),
      row('5F', 'Sub-total (5A to 5E)', t5f),
    ],
    6: [
      row('6A', 'Total ITC availed', t6a),
      row('6B', 'ITC on inputs', t6b),
      row('6C', 'ITC on input services', t6c),
      row('6D', 'ITC on capital goods', t6d),
      row('6E', 'ITC on inward supplies under reverse charge', t6e),
      row('6F', 'ITC availed from ISD', t6f),
      row('6G', 'ITC on goods received from job workers', t6g),
      row('6H', 'ITC reclaimed', t6h),
      row('6I', 'Sub-total (6A to 6H)', t6i),
      row('6J', 'ITC reversed', t6j),
      row('6N', 'Net ITC availed (6I - 6J)', t6n),
    ],
    7: [
      row('7A', 'ITC reversed as per GSTR-3B', t7a),
      row('7H', 'Ineligible ITC', t7h),
      row('7I', 'Total reversal and ineligible ITC', t7i),
    ],
    8: [
      row('8A', 'ITC as per GSTR-2A/2B for the year', t8a),
      row('8B', 'ITC as per books for the year', t8b),
      row('8C', 'ITC as per GSTR-2A/2B of the next year (Apr-Oct)', t8c),
      row('8D', 'ITC as per books of the next year (Apr-Oct)', t8d),
    ],
    9: [
      row('9A', 'Tax payable', t9a),
      row('9B', 'Tax paid', t9b),
      row('9C', 'Tax paid through cash', { iamt: paid.igst, camt: paid.cgst, samt: paid.sgst, csamt: paid.cess }),
      row('9D', 'Tax paid through ITC', zero()),
      row('9G', 'Interest paid', { iamt: paid.interest }),
      row('9H', 'Late fee paid', { camt: paid.lateFee }),
      row('9I', 'Penalty paid', { samt: paid.penalty }),
      row('9J', 'Other amounts paid', { csamt: paid.others }),
      row('9K', 'Total interest, late fee, penalty and others', t9k),
      row('9L', 'Total amount paid', t9l),
    ],
    14: [
      row('14A', 'Supplies received from composition taxpayers', t14a),
      row('14B', 'Deemed supply on goods sent to job workers', t14b),
      row('14', 'Total (14A + 14B)', t14),
    ],
    18: [...t18.values()].map((entry) => ({
      hsn: entry.hsn,
      uqc: entry.uqc,
      description: entry.description,
      quantity: Math.round(entry.quantity * 1000) / 1000,
      txval: round2(entry.txval),
      iamt: round2(entry.iamt),
      camt: round2(entry.camt),
      samt: round2(entry.samt),
      csamt: round2(entry.csamt),
    })),
  };

  const taxPayable = {
    igst: round2(t4n.iamt + t5a.iamt + t5b.iamt + t5c.iamt),
    cgst: round2(t4n.camt + t5a.camt + t5b.camt + t5c.camt),
    sgst: round2(t4n.samt + t5a.samt + t5b.samt + t5c.samt),
    cess: round2(t4n.csamt + t5a.csamt + t5b.csamt + t5c.csamt),
  };
  const paidTotal = total(t9b);
  const payableTotal = round2(taxPayable.igst + taxPayable.cgst + taxPayable.sgst + taxPayable.cess);
  if (paidTotal === 0 && payableTotal > 0) warnings.push('No tax-paid figures were supplied; table 9 is incomplete.');
  const itcDifference = round2(total(t8b) - total(t8a));
  if (Math.abs(itcDifference) > 1) {
    notes.push(`ITC as per books differs from GSTR-2A/2B by ₹${itcDifference.toFixed(2)}; explain the difference in GSTR-9C table 8.`);
  }

  notes.push(
    'GSTR-9 tables are prepared from the documents supplied. SEZ, deemed export, advance and amendment classification can need manual review.',
  );
  notes.push('The portal/offline utility owns the final upload schema; pass portalDocument to preserve an existing utility file.');

  return {
    form: 'GSTR-9',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fy,
    valid: errors.length === 0,
    format: 'gst-forge/preparation/GSTR-9',
    errors,
    warnings,
    notes,
    tables,
    summary: {
      taxPayable,
      taxPaid: { igst: paid.igst, cgst: paid.cgst, sgst: paid.sgst, cess: paid.cess },
      interest: paid.interest,
      lateFee: paid.lateFee,
      penalty: paid.penalty,
      others: paid.others,
      itcBooks: total(t8b),
      itcPortal: total(t8a),
      itcDifference,
    },
  };
}

/**
 * Reconcile GSTR-9 with audited financial statements (GSTR-9C preparation).
 *
 * @param {{
 *   gstr9?: any,
 *   audited?: { turnover?: any, taxableTurnover?: any, taxPayable?: any, taxPaid?: any, itcAvailed?: any, itcAsPerBooks?: any },
 *   reasons?: { turnover?: string, tax?: string, itc?: string },
 * }} input
 */
export function reconcileGstr9c(input = {}) {
  const errors = [];
  const warnings = [];
  const gstr9 = input.gstr9 ?? {};
  const audited = input.audited ?? {};
  const tables = gstr9.tables ?? {};
  const table4 = (tables[4] ?? []).find((entry) => entry.table === '4N') ?? zero();
  const table5 = (tables[5] ?? []).find((entry) => entry.table === '5F') ?? zero();
  const table6 = (tables[6] ?? []).find((entry) => entry.table === '6N') ?? zero();
  const table9 = (tables[9] ?? []).find((entry) => entry.table === '9A') ?? zero();

  const auditedTurnover = number(audited.turnover);
  const gstr9Turnover = number(audited.taxableTurnover ?? table4.txval + table5.txval);
  const turnoverDifference = round2(auditedTurnover - gstr9Turnover);
  if (auditedTurnover === 0) warnings.push('audited.turnover is missing; turnover reconciliation is incomplete.');

  const auditedTax = number(audited.taxPayable);
  const gstr9Tax = number(audited.gstr9TaxPayable ?? table9.iamt + table9.camt + table9.samt + table9.csamt);
  const taxDifference = round2(auditedTax - gstr9Tax);
  const auditedItc = number(audited.itcAvailed ?? audited.itcAsPerBooks);
  const gstr9Itc = number(audited.gstr9ItcAvailed ?? table6.iamt + table6.camt + table6.samt + table6.csamt);
  const itcDifference = round2(auditedItc - gstr9Itc);

  if (Math.abs(taxDifference) > 1) warnings.push(`Tax difference of ₹${taxDifference.toFixed(2)} needs an explanation and, if payable, DRC-03.`);
  if (Math.abs(itcDifference) > 1) warnings.push(`ITC difference of ₹${itcDifference.toFixed(2)} needs an explanation in GSTR-9C table 8.`);

  const rows = [
    {
      table: '5',
      label: 'Turnover as per audited financial statements',
      audited: auditedTurnover,
      gstr9: gstr9Turnover,
      difference: turnoverDifference,
      reason: input.reasons?.turnover ?? null,
    },
    {
      table: '7',
      label: 'Tax payable',
      audited: auditedTax,
      gstr9: gstr9Tax,
      difference: taxDifference,
      reason: input.reasons?.tax ?? null,
    },
    {
      table: '8',
      label: 'ITC availed',
      audited: auditedItc,
      gstr9: gstr9Itc,
      difference: itcDifference,
      reason: input.reasons?.itc ?? null,
    },
  ];

  return {
    form: 'GSTR-9C',
    gstin: gstr9.gstin ?? null,
    fy: gstr9.fy ?? null,
    valid: errors.length === 0,
    errors,
    warnings,
    rows,
    summary: {
      turnoverDifference,
      taxDifference,
      itcDifference,
      additionalCashPayable: taxDifference > 0 ? taxDifference : 0,
    },
    notes: [
      'This is a reconciliation workpaper, not a certification. GSTR-9C certification needs a CA or CMA.',
      'Differences should be explained in the form; additional liability can be paid through DRC-03 before filing.',
    ],
  };
}
