/**
 * Read a GSTR-1 JSON file that was downloaded from the portal or a GSP.
 *
 * This is the legitimate import half of a "downloader": the taxpayer (or their
 * licensed provider) obtains the file, and this module turns it into counts,
 * section totals and a small set of consistency warnings. It does not log in,
 * download, file or certify anything.
 *
 * The portal wraps the return as `{ gstin, fp, version, hash, gstr1: {...} }`;
 * some providers add `data` or `docdata`. All of those envelopes are unwrapped
 * here. Amounts stay as the portal's rupee numbers and are rounded once per
 * section, because the source document is already a filed summary rather than
 * a calculated invoice.
 *
 * Sections that are summaries of other sections (`hsn`, `doc_issue`) are
 * reported but never added to turnover, or the same supply would be counted
 * twice. Amendment sections are kept separate for the same reason: they amend
 * an earlier document, they do not add a second supply.
 */

import { validateGstin } from '../domain/gstin.js';
import { validateGstr1 } from './gstr1.js';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const AMENDMENT_KEYS = ['b2ba', 'b2cla', 'b2csa', 'cdnra', 'cdnura'];

function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function array(value) {
  return Array.isArray(value) ? value : [];
}

function blank() {
  return { count: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
}

function finish(section) {
  const taxable = round2(section.taxable);
  const igst = round2(section.igst);
  const cgst = round2(section.cgst);
  const sgst = round2(section.sgst);
  const cess = round2(section.cess);
  const tax = round2(igst + cgst + sgst + cess);
  return { count: section.count, taxable, igst, cgst, sgst, cess, tax, value: round2(taxable + tax) };
}

function add(target, source, sign = 1) {
  target.count += sign * number(source.count);
  target.taxable += sign * number(source.taxable);
  target.igst += sign * number(source.igst);
  target.cgst += sign * number(source.cgst);
  target.sgst += sign * number(source.sgst);
  target.cess += sign * number(source.cess);
  return target;
}

function itemTotals(items) {
  const result = blank();
  for (const item of array(items)) {
    const detail = item?.itm_det ?? item?.itmDet ?? item;
    result.taxable += number(detail?.txval);
    result.igst += number(detail?.iamt);
    result.cgst += number(detail?.camt);
    result.sgst += number(detail?.samt);
    result.cess += number(detail?.csamt);
  }
  return result;
}

function addItems(target, items) {
  add(target, itemTotals(items));
}

function invoiceGroups(groups) {
  const section = blank();
  for (const group of array(groups)) {
    // b2b, b2cl and exp group invoices under a supplier, place or export type;
    // a flat array of invoices is also accepted for older documents.
    const invoices = Array.isArray(group?.inv ?? group?.invoices)
      ? group.inv ?? group.invoices
      : [group];
    for (const invoice of invoices) {
      section.count += 1;
      addItems(section, invoice?.itms ?? invoice?.items);
    }
  }
  return finish(section);
}

function noteGroups(groups) {
  const section = blank();
  const credit = blank();
  const debit = blank();
  for (const group of array(groups)) {
    const notes = Array.isArray(group?.nt ?? group?.notes) ? group.nt ?? group.notes : [group];
    for (const note of notes) {
      section.count += 1;
      const values = itemTotals(note?.itms ?? note?.items);
      add(section, values);
      if (String(note?.ntty ?? note?.noteType ?? '').toUpperCase() === 'C') add(credit, values);
      else add(debit, values);
    }
  }
  return { section: finish(section), credit: finish(credit), debit: finish(debit) };
}

function directBuckets(entries) {
  const section = blank();
  for (const entry of array(entries)) {
    section.count += 1;
    section.taxable += number(entry?.txval);
    section.igst += number(entry?.iamt);
    section.cgst += number(entry?.camt);
    section.sgst += number(entry?.samt);
    section.cess += number(entry?.csamt);
  }
  return finish(section);
}

function nilSection(container) {
  const rows = Array.isArray(container) ? container : array(container?.inv);
  const section = blank();
  for (const entry of rows) {
    section.count += 1;
    section.taxable += number(entry?.nil_amt) + number(entry?.expt_amt) + number(entry?.ngsup_amt);
  }
  return finish(section);
}

function hsnSection(container) {
  const rows = Array.isArray(container) ? container : array(container?.data);
  const section = blank();
  for (const row of rows) {
    section.count += 1;
    section.taxable += number(row?.txval);
    section.igst += number(row?.iamt);
    section.cgst += number(row?.camt);
    section.sgst += number(row?.samt);
    section.cess += number(row?.csamt);
  }
  return finish(section);
}

function docIssueSection(container) {
  let count = 0;
  for (const detail of array(container?.doc_det ?? container?.docDet)) {
    for (const doc of array(detail?.docs)) {
      const from = number(doc?.from);
      const to = number(doc?.to);
      count += to >= from ? to - from + 1 : 1;
    }
  }
  return { count };
}

function merge(...sections) {
  const total = blank();
  for (const section of sections) add(total, section);
  return finish(total);
}

function parseInput(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return { __parseError: true };
  }
}

function isSectionObject(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value.gstr1 ||
        value.b2b ||
        value.b2ba ||
        value.b2cl ||
        value.b2cla ||
        value.b2cs ||
        value.b2csa ||
        value.exp ||
        value.cdnr ||
        value.cdnra ||
        value.cdnur ||
        value.cdnura ||
        value.nil ||
        value.hsn ||
        value.doc_issue),
  );
}

/** Find the metadata object and the object that holds the return sections. */
function unwrap(root) {
  const candidates = [root, root?.data?.docdata, root?.data, root?.docdata];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    if (candidate.gstr1 && typeof candidate.gstr1 === 'object') {
      return { meta: candidate, sections: candidate.gstr1, envelope: true };
    }
    if (isSectionObject(candidate)) {
      return { meta: candidate, sections: candidate, envelope: Boolean(candidate.data || candidate.docdata) };
    }
  }
  // Some downloads return the return JSON as a string inside `gstr1`.
  const nested = parseInput(root?.gstr1);
  if (nested && typeof nested === 'object') {
    return { meta: root, sections: nested, envelope: true };
  }
  return { meta: root && typeof root === 'object' ? root : {}, sections: null, envelope: false };
}

function periodLabel(fp) {
  const match = /^(0[1-9]|1[0-2])(\d{4})$/.exec(String(fp ?? ''));
  if (!match) return null;
  return `${MONTHS[Number(match[1]) - 1]} ${match[2]}`;
}

/**
 * @param {any} input portal GSTR-1 JSON, an envelope around it, or a JSON string
 * @param {{ validate?: boolean }} [options]
 */
export function importGstr1(input, options = {}) {
  const errors = [];
  const warnings = [];
  const notes = [];

  const result = {
    valid: false,
    gstin: null,
    fp: null,
    period: null,
    version: null,
    hashPresent: false,
    sections: {},
    amendments: {},
    notes: { credit: null, debit: null },
    totals: {},
    errors,
    warnings,
    notesList: notes,
    source: { envelope: false, sections: [] },
  };

  const parsed = parseInput(input);
  if (parsed?.__parseError) {
    errors.push({ code: 'JSON', message: 'input is not valid JSON' });
    return result;
  }
  if (!parsed || typeof parsed !== 'object') {
    errors.push({ code: 'DOCUMENT', message: 'GSTR-1 document must be an object' });
    return result;
  }

  const { meta, sections, envelope } = unwrap(parsed);
  if (!sections || typeof sections !== 'object') {
    errors.push({
      code: 'SECTIONS',
      message: 'no GSTR-1 sections found; expected b2b, b2cl, b2cs, exp, cdnr, cdnur, nil or hsn',
    });
    return result;
  }

  result.gstin = meta?.gstin ? String(meta.gstin).toUpperCase() : null;
  result.fp = meta?.fp ? String(meta.fp) : null;
  result.period = periodLabel(result.fp);
  result.version = meta?.version ?? null;
  result.hashPresent = Boolean(meta?.hash);
  result.source = {
    envelope,
    sections: Object.keys(sections).filter((key) => key !== 'gstin' && key !== 'fp'),
  };

  if (!result.gstin) {
    errors.push({ code: 'GSTIN_REQUIRED', message: 'gstin is missing from the document' });
  } else {
    const check = validateGstin(result.gstin);
    if (!check.valid) {
      errors.push({ code: 'GSTIN', message: check.errors[0]?.message ?? 'invalid GSTIN' });
    }
  }

  if (!result.fp) {
    errors.push({ code: 'FP_REQUIRED', message: 'fp (return period MMYYYY) is missing from the document' });
  } else if (!periodLabel(result.fp)) {
    errors.push({ code: 'FP', message: 'fp must be a return period in MMYYYY form' });
  }

  result.sections.b2b = invoiceGroups(sections.b2b);
  result.sections.b2cl = invoiceGroups(sections.b2cl);
  result.sections.b2cs = directBuckets(sections.b2cs);
  result.sections.exp = invoiceGroups(sections.exp);

  const cdnr = noteGroups(sections.cdnr);
  const cdnur = noteGroups(sections.cdnur);
  result.sections.cdnr = cdnr.section;
  result.sections.cdnur = cdnur.section;
  result.sections.nil = nilSection(sections.nil);
  result.sections.hsn = hsnSection(sections.hsn);
  result.sections.docIssue = docIssueSection(sections.doc_issue ?? sections.docIssue);

  result.notes.credit = merge(cdnr.credit, cdnur.credit);
  result.notes.debit = merge(cdnr.debit, cdnur.debit);

  for (const key of AMENDMENT_KEYS) {
    if (!sections[key]) continue;
    if (key === 'b2ba' || key === 'b2cla') result.amendments[key] = invoiceGroups(sections[key]);
    else if (key === 'b2csa' || key === 'cdnra' || key === 'cdnura') {
      result.amendments[key] = key === 'b2csa'
        ? directBuckets(sections[key])
        : noteGroups(sections[key]).section;
    }
  }
  if (Object.keys(result.amendments).length > 0) {
    warnings.push({
      code: 'AMENDMENTS_PRESENT',
      message: 'amendment sections are reported separately and are not added to the original period totals',
    });
  }

  const taxAndTurnover = {
    b2b: result.sections.b2b,
    b2cl: result.sections.b2cl,
    b2cs: result.sections.b2cs,
    exp: result.sections.exp,
  };
  const taxable = Object.values(taxAndTurnover).reduce((sum, section) => sum + section.taxable, 0);
  const tax = Object.values(taxAndTurnover).reduce((sum, section) => sum + section.tax, 0);
  const credit = result.notes.credit;
  const debit = result.notes.debit;
  const netTaxable = taxable + debit.taxable - credit.taxable;
  const netTax = tax + debit.tax - credit.tax;
  const nilExempt = result.sections.nil.taxable;

  result.totals = {
    invoices:
      result.sections.b2b.count +
      result.sections.b2cl.count +
      result.sections.exp.count +
      result.sections.cdnr.count +
      result.sections.cdnur.count,
    b2csRows: result.sections.b2cs.count,
    nilRows: result.sections.nil.count,
    hsnRows: result.sections.hsn.count,
    taxable: round2(taxable),
    nilExempt: round2(nilExempt),
    outwardValue: round2(netTaxable + nilExempt),
    igst: round2(result.sections.b2b.igst + result.sections.b2cl.igst + result.sections.b2cs.igst + result.sections.exp.igst + debit.igst - credit.igst),
    cgst: round2(result.sections.b2b.cgst + result.sections.b2cl.cgst + result.sections.b2cs.cgst + result.sections.exp.cgst + debit.cgst - credit.cgst),
    sgst: round2(result.sections.b2b.sgst + result.sections.b2cl.sgst + result.sections.b2cs.sgst + result.sections.exp.sgst + debit.sgst - credit.sgst),
    cess: round2(result.sections.b2b.cess + result.sections.b2cl.cess + result.sections.b2cs.cess + result.sections.exp.cess + debit.cess - credit.cess),
    tax: round2(netTax),
    value: round2(netTaxable + nilExempt + netTax),
    creditNotes: credit,
    debitNotes: debit,
  };

  for (const [name, section] of Object.entries(result.sections)) {
    if (!section || typeof section !== 'object') continue;
    if (['taxable', 'igst', 'cgst', 'sgst', 'cess'].some((field) => number(section[field]) < 0)) {
      errors.push({ code: 'NEGATIVE_AMOUNT', message: `${name} contains a negative amount` });
    }
  }

  const hsn = result.sections.hsn;
  if (hsn.count > 0) {
    const diff = Math.abs(hsn.taxable - result.totals.outwardValue);
    if (diff > Math.max(1, result.totals.outwardValue * 0.005)) {
      warnings.push({
        code: 'HSN_MISMATCH',
        message: `HSN taxable value is ${round2(hsn.taxable)} but the supply sections total ${result.totals.outwardValue}; check the HSN summary and nil/exempt treatment`,
      });
    }
  } else if (result.totals.outwardValue > 0) {
    warnings.push({
      code: 'NO_HSN',
      message: 'the document has outward supplies but no HSN summary; confirm whether HSN reporting applies',
    });
  }

  notes.push({
    code: 'IMPORT_ONLY',
    message:
      'This reads a GSTR-1 file that was already downloaded. It does not log in, download, file or certify. ' +
      'Extract the JSON from the portal ZIP before importing; the hash is reported but not recomputed.',
  });

  if (options.validate) {
    result.validation = validateGstr1({ gstin: result.gstin, fp: result.fp, ...sections });
  }

  result.valid = errors.length === 0;
  return result;
}
