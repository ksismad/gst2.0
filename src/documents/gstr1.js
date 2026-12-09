/**
 * GSTR-1 builder and validator.
 *
 * Produces the portal's JSON structure for the sections this toolkit
 * supports: b2b, b2cl, b2cs, exp, cdnr, cdnur, nil, hsn and doc_issue.
 * At/txp/ecom/imp sections are not emitted; see README for coverage.
 *
 * Input is the output of `computeInvoice()` plus the invoice metadata it
 * already carries. Amounts are converted to rupee numbers on the way out.
 */

import { createHash } from 'node:crypto';
import { toPaise, toRupees } from '../domain/money.js';
import { computeInvoice } from '../domain/tax-engine.js';
import { classifySupply } from '../domain/place-of-supply.js';
import { stateCodeOf } from '../domain/states.js';
import { validateGstin } from '../domain/gstin.js';
import { defaultHsnIndex } from '../domain/rates.js';
import {
  GST_SCHEMA_VERSION,
  gstrDate,
  isDateInPeriod,
  parseFp,
  stableStringify,
  toIsoDate,
} from './common.js';

export const B2CL_THRESHOLD_PAISE = 2_50_00_000n; // ₹2,50,000

const isValidPos = (code) => stateCodeOf(code) !== null;

function issuesToResult(errors, warnings) {
  return { valid: errors.length === 0, errors, warnings };
}

/** @param {import('../domain/tax-engine.js').computeInvoice extends Function ? any : any} line */
function itemFromLine(line, index) {
  const item = {
    num: index + 1,
    itm_det: {
      rt: line.rate,
      txval: toRupees(line.taxableValuePaise),
      iamt: toRupees(line.igstPaise),
      camt: toRupees(line.cgstPaise),
      samt: toRupees(line.sgstPaise),
      csamt: toRupees(line.cessPaise),
    },
  };
  if (line.hsn) item.itm_det.hsn_sc = String(line.hsn);
  return item;
}

function itemsFromLines(lines) {
  return lines.map((line, index) => itemFromLine(line, index));
}

/**
 * @param {{
 *   gstin: string,
 *   fp?: string,
 *   invoices: any[],
 *   creditNotes?: any[],
 *   docSeries?: Array<{ docType?: string, from: string, to: string, total?: number, cancelled?: number }>,
 *   turnoverAbove5Cr?: boolean,
 *   hsnIndex?: ReturnType<typeof defaultHsnIndex>,
 * }} input
 */
export function buildGstr1(input) {
  const errors = [];
  const warnings = [];
  const gstinCheck = validateGstin(input.gstin);
  if (!gstinCheck.valid) {
    errors.push({ path: 'gstin', code: 'GSTIN', message: gstinCheck.errors[0]?.message ?? 'invalid GSTIN' });
  }
  const supplierState = gstinCheck.stateCode;
  const rawInvoices = input.invoices ?? [];
  const invoices = Array.isArray(rawInvoices)
    ? rawInvoices.map((invoice) => {
        if (invoice && invoice.totals && Array.isArray(invoice.lines) && invoice.lines.every((line) => 'taxableValuePaise' in line)) {
          return invoice;
        }
        try {
          return computeInvoice(invoice);
        } catch (error) {
          return { ...invoice, _computeError: error };
        }
      })
    : [];
  if (!Array.isArray(rawInvoices) || rawInvoices.length === 0) {
    errors.push({ path: 'invoices', code: 'EMPTY', message: 'at least one invoice is required' });
  }

  let fp = input.fp;
  if (!fp) {
    const firstDated = invoices.find((invoice) => invoice.invoiceDate);
    if (!firstDated) {
      errors.push({ path: 'fp', code: 'FP', message: 'fp (MMYYYY) is required when invoices have no date' });
    } else {
      const iso = toIsoDate(firstDated.invoiceDate);
      fp = `${iso.slice(5, 7)}${iso.slice(0, 4)}`;
    }
  }
  if (fp) {
    try {
      parseFp(fp);
    } catch (error) {
      errors.push({ path: 'fp', code: 'FP', message: error.message });
    }
  }

  const hsnIndex = input.hsnIndex ?? defaultHsnIndex();
  const b2bByCtin = new Map();
  const b2clByPos = new Map();
  const b2csBuckets = new Map();
  const exp = [];
  const nilBuckets = new Map();
  const hsnBuckets = new Map();
  const invoiceNumbers = new Set();

  for (const invoice of invoices) {
    if (!invoice || typeof invoice !== 'object') {
      errors.push({ path: 'invoices', code: 'INVOICE_INVALID', message: 'invoice entries must be objects' });
      continue;
    }
    if (invoice._computeError) {
      errors.push({ path: `invoices.${invoice.invoiceNumber ?? '?'}`, code: 'COMPUTE', message: invoice._computeError.message });
      continue;
    }
    const number = invoice.invoiceNumber;
    if (!number) {
      errors.push({ path: 'invoices', code: 'INVOICE_NUMBER', message: 'every invoice needs invoiceNumber' });
    } else if (invoiceNumbers.has(number)) {
      errors.push({ path: `invoices.${number}`, code: 'DUPLICATE_INVOICE', message: `duplicate invoice number ${number}` });
    } else {
      invoiceNumbers.add(number);
    }
    if (!invoice.invoiceDate) {
      errors.push({ path: `invoices.${number}`, code: 'INVOICE_DATE', message: 'invoice needs invoiceDate' });
    } else if (fp) {
      try {
        if (!isDateInPeriod(invoice.invoiceDate, fp)) {
          warnings.push({ path: `invoices.${number}`, code: 'DATE_OUTSIDE_PERIOD', message: 'invoice date falls outside the return period' });
        }
      } catch (error) {
        errors.push({ path: `invoices.${number}`, code: 'INVOICE_DATE', message: error.message });
      }
    }
    if (!Array.isArray(invoice.lines) || invoice.lines.length === 0) {
      errors.push({ path: `invoices.${number}`, code: 'ITEMS', message: 'invoice has no items' });
      continue;
    }

    const pos = invoice.placeOfSupply?.code ?? null;
    if (!isValidPos(pos)) {
      errors.push({ path: `invoices.${number}`, code: 'POS', message: 'place of supply is missing or not a known state code' });
      continue;
    }
    const classification = invoice.classification ?? classifySupply(supplierState, pos);

    // HSN summary is collected for every invoice, including nil/export.
    for (const line of invoice.lines) {
      if (!line.hsn) {
        if (input.turnoverAbove5Cr) {
          errors.push({ path: `invoices.${number}.hsn`, code: 'HSN_REQUIRED', message: 'HSN/SAC is mandatory for this turnover' });
        } else {
          warnings.push({ path: `invoices.${number}.hsn`, code: 'HSN_MISSING', message: 'line has no HSN/SAC' });
        }
        continue;
      }
      const hsn = String(line.hsn).replace(/\D/g, '');
      if (hsn.length < 4) {
        warnings.push({ path: `invoices.${number}.hsn`, code: 'HSN_LENGTH', message: `HSN/SAC ${hsn} is shorter than 4 digits` });
      }
      const key = `${hsn}|${line.uqc ?? 'OTH'}`;
      const bucket = hsnBuckets.get(key) ?? {
        hsn_sc: hsn,
        uqc: line.uqc ?? 'OTH',
        qty: 0,
        txval: 0,
        iamt: 0,
        camt: 0,
        samt: 0,
        csamt: 0,
      };
      bucket.qty += Number(line.quantity ?? 0);
      bucket.txval += toRupees(line.taxableValuePaise);
      bucket.iamt += toRupees(line.igstPaise);
      bucket.camt += toRupees(line.cgstPaise);
      bucket.samt += toRupees(line.sgstPaise);
      bucket.csamt += toRupees(line.cessPaise);
      hsnBuckets.set(key, bucket);
      if (!hsnIndex.lookup(hsn) && input.turnoverAbove5Cr) {
        warnings.push({ path: `invoices.${number}.hsn`, code: 'HSN_UNKNOWN', message: `HSN/SAC ${hsn} is not in the loaded rate dataset` });
      }
    }

    if (invoice.invoiceType === 'NIL' || invoice.nilExempt) {
      const nilType = invoice.nilType ?? 'NIL';
      if (!['NIL', 'EXEMPT', 'NONGST'].includes(nilType)) {
        errors.push({ path: `invoices.${number}.nilType`, code: 'NIL_TYPE', message: `unknown nilType ${nilType}` });
      }
      const prefix = classification === 'inter' ? 'INTER' : 'INTR';
      const key = `${prefix}B2${invoice.recipientRegistered || invoice.invoiceType === 'B2B' ? 'B' : 'C'}`;
      const bucket = nilBuckets.get(key) ?? { sply_ty: key, nil_amt: 0, expt_amt: 0, ngsup_amt: 0 };
      const value = toRupees(invoice.totals?.taxableValuePaise ?? 0n);
      if (nilType === 'NIL') bucket.nil_amt += value;
      else if (nilType === 'EXEMPT') bucket.expt_amt += value;
      else bucket.ngsup_amt += value;
      nilBuckets.set(key, bucket);
      continue;
    }

    if (invoice.invoiceType === 'NONGST') {
      warnings.push({ path: `invoices.${number}`, code: 'NON_GST_SKIPPED', message: 'non-GST supplies are not reported in GSTR-1' });
      continue;
    }

    if (invoice.invoiceType === 'EXPORT_WP' || invoice.invoiceType === 'EXPORT_WOP') {
      exp.push({
        exp_typ: invoice.invoiceType === 'EXPORT_WP' ? 'WPAY' : 'WOPAY',
        inv: [
          {
            inum: number,
            idt: gstrDate(invoice.invoiceDate),
            val: toRupees(invoice.totals.grandTotalPaise),
            ...(invoice.shippingBill ? { ...invoice.shippingBill } : {}),
            itms: itemsFromLines(invoice.lines),
          },
        ],
      });
      continue;
    }

    if (invoice.invoiceType === 'B2B') {
      if (!invoice.recipientGstin) {
        errors.push({ path: `invoices.${number}.recipientGstin`, code: 'CTIN', message: 'B2B invoice requires recipient GSTIN' });
        continue;
      }
      const ctinCheck = validateGstin(invoice.recipientGstin);
      if (!ctinCheck.valid) {
        errors.push({ path: `invoices.${number}.recipientGstin`, code: 'CTIN', message: ctinCheck.errors[0]?.message ?? 'invalid recipient GSTIN' });
        continue;
      }
      const ctin = ctinCheck.gstin;
      const entry = b2bByCtin.get(ctin) ?? { ctin, inv: [] };
      entry.inv.push({
        inum: number,
        idt: gstrDate(invoice.invoiceDate),
        val: toRupees(invoice.totals.grandTotalPaise),
        pos,
        rchrg: invoice.reverseCharge ? 'Y' : 'N',
        inv_typ: 'R',
        itms: itemsFromLines(invoice.lines),
        ...(invoice.ecommerceGstin ? { etin: invoice.ecommerceGstin } : {}),
      });
      b2bByCtin.set(ctin, entry);
      continue;
    }

    // B2C
    const grandTotalPaise = invoice.totals?.grandTotalPaise ?? 0n;
    if (classification === 'inter' && grandTotalPaise > B2CL_THRESHOLD_PAISE) {
      const group = b2clByPos.get(pos) ?? { pos, inv: [] };
      group.inv.push({
        inum: number,
        idt: gstrDate(invoice.invoiceDate),
        val: toRupees(grandTotalPaise),
        pos,
        itms: itemsFromLines(invoice.lines),
      });
      b2clByPos.set(pos, group);
      continue;
    }

    for (const line of invoice.lines) {
      const key = `${classification}|${pos}|${line.rate}`;
      const bucket = b2csBuckets.get(key) ?? {
        sply_ty: classification === 'inter' ? 'INTER' : 'INTRA',
        pos,
        rt: line.rate,
        typ: 'OE',
        txval: 0,
        iamt: 0,
        camt: 0,
        samt: 0,
        csamt: 0,
      };
      bucket.txval += toRupees(line.taxableValuePaise);
      bucket.iamt += toRupees(line.igstPaise);
      bucket.camt += toRupees(line.cgstPaise);
      bucket.samt += toRupees(line.sgstPaise);
      bucket.csamt += toRupees(line.cessPaise);
      b2csBuckets.set(key, bucket);
    }
  }

  const cdnrByCtin = new Map();
  const cdnur = [];
  for (const note of input.creditNotes ?? []) {
    const number = note.noteNumber ?? note.invoiceNumber;
    const pos = note.placeOfSupply?.code ?? stateCodeOf(note.placeOfSupply);
    if (!number || !note.noteDate || !isValidPos(pos)) {
      errors.push({ path: 'creditNotes', code: 'CREDIT_NOTE', message: 'credit notes need noteNumber, noteDate and a valid place of supply' });
      continue;
    }
    const itms = itemsFromLines(note.lines ?? []);
    const val = toRupees(note.totals?.grandTotalPaise ?? 0n);
    const ctin = note.recipientGstin ? validateGstin(note.recipientGstin) : null;
    if (ctin?.valid) {
      const entry = cdnrByCtin.get(ctin.gstin) ?? { ctin: ctin.gstin, nt: [] };
      entry.nt.push({
        ntty: 'C',
        nt_num: number,
        nt_dt: gstrDate(note.noteDate),
        val,
        pos,
        rchrg: note.reverseCharge ? 'Y' : 'N',
        inv_typ: 'R',
        itms,
      });
      cdnrByCtin.set(ctin.gstin, entry);
    } else {
      const classification = classifySupply(supplierState, pos);
      cdnur.push({
        ntty: 'C',
        nt_num: number,
        nt_dt: gstrDate(note.noteDate),
        val,
        pos,
        typ: classification === 'inter' && val > Number(B2CL_THRESHOLD_PAISE) / 100 ? 'B2CL' : 'B2CS',
        itms,
      });
    }
  }

  const document = {
    gstin: gstinCheck.gstin ?? String(input.gstin).toUpperCase(),
    fp: fp ?? '',
    version: GST_SCHEMA_VERSION,
    hash: '',
  };
  if (b2bByCtin.size > 0) document.b2b = [...b2bByCtin.values()];
  if (b2clByPos.size > 0) document.b2cl = [...b2clByPos.values()];
  if (b2csBuckets.size > 0) document.b2cs = [...b2csBuckets.values()];
  if (exp.length > 0) document.exp = exp;
  if (cdnrByCtin.size > 0) document.cdnr = [...cdnrByCtin.values()];
  if (cdnur.length > 0) document.cdnur = cdnur;
  if (nilBuckets.size > 0) document.nil = { inv: [...nilBuckets.values()] };
  if (hsnBuckets.size > 0) {
    const data = [...hsnBuckets.values()].map((bucket) => ({
      ...bucket,
      qty: Number(bucket.qty.toFixed(3)),
      txval: Number(bucket.txval.toFixed(2)),
      iamt: Number(bucket.iamt.toFixed(2)),
      camt: Number(bucket.camt.toFixed(2)),
      samt: Number(bucket.samt.toFixed(2)),
      csamt: Number(bucket.csamt.toFixed(2)),
    }));
    document.hsn = { data, num: data.length };
  }
  if (input.docSeries?.length) {
    document.doc_issue = {
      doc_det: input.docSeries.map((series, index) => ({
        doc_num: index + 1,
        doc_typ: series.docType ?? 'INV',
        docs: [
          {
            num: 1,
            from: String(series.from),
            to: String(series.to),
            tot: series.total ?? Number(series.to) - Number(series.from) + 1,
            cancel: series.cancelled ?? 0,
            net_issue: (series.total ?? Number(series.to) - Number(series.from) + 1) - (series.cancelled ?? 0),
          },
        ],
      })),
    };
  }

  const withoutHash = { ...document };
  delete withoutHash.hash;
  document.hash = createHash('sha256').update(stableStringify(withoutHash)).digest('hex');
  warnings.push({
    code: 'HASH_INTEGRITY_ONLY',
    message: 'hash is a local SHA-256 integrity digest; the portal recomputes its own hash on upload',
  });

  const validation = validateGstr1(document);
  return {
    document,
    valid: errors.length === 0 && validation.valid,
    errors: [...errors, ...validation.errors],
    warnings: [...warnings, ...validation.warnings],
  };
}

/**
 * Validate a GSTR-1 document (built here or supplied externally).
 * Structural + arithmetic checks only; the portal applies further rules.
 *
 * @param {any} document
 */
export function validateGstr1(document) {
  const errors = [];
  const warnings = [];
  if (!document || typeof document !== 'object') {
    return issuesToResult([{ path: '', code: 'DOCUMENT', message: 'document must be an object' }], warnings);
  }
  const gstinCheck = validateGstin(document.gstin);
  if (!gstinCheck.valid) {
    errors.push({ path: 'gstin', code: 'GSTIN', message: gstinCheck.errors[0]?.message ?? 'invalid GSTIN' });
  }
  const supplierState = gstinCheck.stateCode;
  try {
    parseFp(document.fp);
  } catch (error) {
    errors.push({ path: 'fp', code: 'FP', message: error.message });
  }

  const seen = new Set();
  const noteSeen = new Set();
  const checkUnique = (number, path, bucket = seen) => {
    if (!number) {
      errors.push({ path, code: 'INVOICE_NUMBER', message: 'invoice number is required' });
      return;
    }
    if (bucket.has(number)) errors.push({ path, code: 'DUPLICATE_INVOICE', message: `duplicate invoice number ${number}` });
    bucket.add(number);
  };

  /** @param {any[]} itms @param {string} path @param {string | null} pos */
  const checkItems = (itms, path, pos) => {
    if (!Array.isArray(itms) || itms.length === 0) {
      errors.push({ path, code: 'ITEMS', message: 'at least one item is required' });
      return;
    }
    itms.forEach((item, index) => {
      const detail = item?.itm_det;
      const itemPath = `${path}.itms[${index}]`;
      if (!detail) {
        errors.push({ path: itemPath, code: 'ITEM_DETAIL', message: 'itm_det is required' });
        return;
      }
      const { rt, txval, iamt = 0, camt = 0, samt = 0, csamt = 0 } = detail;
      for (const [field, value] of Object.entries({ rt, txval, iamt, camt, samt, csamt })) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          errors.push({ path: `${itemPath}.${field}`, code: 'AMOUNT', message: `${field} must be a non-negative number` });
        }
      }
      const taxReported = iamt + camt + samt;
      const taxExpected = toRupees(toPaise(txval ?? 0) * BigInt(Math.round((rt ?? 0) * 1000)) / 100_000n);
      if (Math.abs(taxReported - taxExpected) > 1) {
        warnings.push({
          path: itemPath,
          code: 'TAX_ARITHMETIC',
          message: `tax ${taxReported.toFixed(2)} differs from rate-times-value ${taxExpected.toFixed(2)} by more than ₹1`,
        });
      }
      if (pos && supplierState) {
        const intra = pos === supplierState;
        if (intra && iamt > 0) errors.push({ path: itemPath, code: 'TAX_SPLIT', message: 'intra-state item carries IGST' });
        if (!intra && (camt > 0 || samt > 0)) errors.push({ path: itemPath, code: 'TAX_SPLIT', message: 'inter-state item carries CGST/SGST' });
      }
      if (detail.hsn_sc !== undefined && !/^\d{4,8}$/.test(String(detail.hsn_sc))) {
        warnings.push({ path: `${itemPath}.hsn_sc`, code: 'HSN', message: 'hsn_sc should be 4 to 8 digits' });
      }
    });
  };

  for (const [index, entry] of (document.b2b ?? []).entries()) {
    const path = `b2b[${index}]`;
    if (!validateGstin(entry.ctin).valid) errors.push({ path: `${path}.ctin`, code: 'CTIN', message: 'invalid recipient GSTIN' });
    for (const [invIndex, inv] of (entry.inv ?? []).entries()) {
      const invPath = `${path}.inv[${invIndex}]`;
      checkUnique(inv.inum, invPath);
      const invoiceDate = inv.idt ?? inv.invdt;
      if (!invoiceDate || !/^\d{2}-\d{2}-\d{4}$/.test(invoiceDate)) errors.push({ path: `${invPath}.idt`, code: 'DATE', message: 'idt must be DD-MM-YYYY' });
      if (!(inv.val > 0)) errors.push({ path: `${invPath}.val`, code: 'VALUE', message: 'invoice value must be positive' });
      if (!isValidPos(inv.pos)) errors.push({ path: `${invPath}.pos`, code: 'POS', message: 'invalid place of supply' });
      if (!['Y', 'N'].includes(inv.rchrg)) errors.push({ path: `${invPath}.rchrg`, code: 'RCHRG', message: 'rchrg must be Y or N' });
      checkItems(inv.itms, invPath, inv.pos);
    }
  }

  // The portal groups b2cl by place of supply; older documents here were flat.
  for (const [index, entry] of (document.b2cl ?? []).entries()) {
    const groupPos = entry?.pos;
    const invoices = Array.isArray(entry?.inv) ? entry.inv : [entry];
    for (const [invIndex, inv] of invoices.entries()) {
      const path = Array.isArray(entry?.inv) ? `b2cl[${index}].inv[${invIndex}]` : `b2cl[${index}]`;
      checkUnique(inv.inum, path);
      if (!(inv.val > 250000)) errors.push({ path: `${path}.val`, code: 'B2CL_THRESHOLD', message: 'b2cl invoices must exceed ₹2,50,000' });
      const pos = inv.pos ?? groupPos;
      if (supplierState && pos === supplierState) errors.push({ path: `${path}.pos`, code: 'B2CL_POS', message: 'b2cl must be inter-state' });
      checkItems(inv.itms, path, pos);
    }
  }

  for (const [index, bucket] of (document.b2cs ?? []).entries()) {
    const path = `b2cs[${index}]`;
    if (!isValidPos(bucket.pos)) errors.push({ path: `${path}.pos`, code: 'POS', message: 'invalid place of supply' });
    if (!['INTRA', 'INTER'].includes(bucket.sply_ty)) errors.push({ path: `${path}.sply_ty`, code: 'SPLY_TYPE', message: 'sply_ty must be INTRA or INTER' });
    if (supplierState && bucket.pos) {
      const intra = bucket.pos === supplierState;
      if (bucket.sply_ty === 'INTRA' && !intra) errors.push({ path: `${path}.sply_ty`, code: 'TAX_SPLIT', message: 'INTRA bucket with inter-state pos' });
      if (bucket.sply_ty === 'INTER' && intra) errors.push({ path: `${path}.sply_ty`, code: 'TAX_SPLIT', message: 'INTER bucket with intra-state pos' });
    }
    if (typeof bucket.rt !== 'number' || bucket.rt < 0) errors.push({ path: `${path}.rt`, code: 'RATE', message: 'rt must be a non-negative number' });
  }

  for (const [index, entry] of (document.exp ?? []).entries()) {
    if (!['WPAY', 'WOPAY'].includes(entry.exp_typ)) {
      errors.push({ path: `exp[${index}].exp_typ`, code: 'EXP_TYPE', message: 'exp_typ must be WPAY or WOPAY' });
    }
    for (const [invIndex, inv] of (entry.inv ?? []).entries()) {
      const path = `exp[${index}].inv[${invIndex}]`;
      checkUnique(inv.inum, path);
      if (!(inv.val > 0)) errors.push({ path: `${path}.val`, code: 'VALUE', message: 'invoice value must be positive' });
      checkItems(inv.itms, path, null);
    }
  }

  for (const [index, entry] of (document.cdnr ?? []).entries()) {
    if (!validateGstin(entry.ctin).valid) errors.push({ path: `cdnr[${index}].ctin`, code: 'CTIN', message: 'invalid recipient GSTIN' });
    for (const [noteIndex, note] of (entry.nt ?? []).entries()) {
      const path = `cdnr[${index}].nt[${noteIndex}]`;
      checkUnique(note.nt_num, path, noteSeen);
      if (note.val < 0) errors.push({ path: `${path}.val`, code: 'VALUE', message: 'credit note value must not be negative' });
      checkItems(note.itms, path, note.pos);
    }
  }

  for (const [index, note] of (document.cdnur ?? []).entries()) {
    const path = `cdnur[${index}]`;
    checkUnique(note.nt_num, path, noteSeen);
    if (!isValidPos(note.pos)) errors.push({ path: `${path}.pos`, code: 'POS', message: 'invalid place of supply' });
    checkItems(note.itms, path, note.pos);
  }

  for (const [index, bucket] of (document.nil?.inv ?? []).entries()) {
    const path = `nil.inv[${index}]`;
    if (!['INTRB2B', 'INTRB2C', 'INTERB2B', 'INTERB2C'].includes(bucket.sply_ty)) {
      errors.push({ path: `${path}.sply_ty`, code: 'SPLY_TYPE', message: 'invalid nil sply_ty' });
    }
    for (const field of ['nil_amt', 'expt_amt', 'ngsup_amt']) {
      if (typeof bucket[field] !== 'number' || bucket[field] < 0) {
        errors.push({ path: `${path}.${field}`, code: 'AMOUNT', message: `${field} must be a non-negative number` });
      }
    }
  }

  for (const [index, row] of (document.hsn?.data ?? []).entries()) {
    const path = `hsn.data[${index}]`;
    if (!/^\d{4,8}$/.test(String(row.hsn_sc))) errors.push({ path: `${path}.hsn_sc`, code: 'HSN', message: 'hsn_sc must be 4 to 8 digits' });
    if (!row.uqc) errors.push({ path: `${path}.uqc`, code: 'UQC', message: 'uqc is required' });
  }

  if (!document.b2b && !document.b2cl && !document.b2cs && !document.exp && !document.cdnr && !document.cdnur && !document.nil) {
    errors.push({ path: '', code: 'EMPTY', message: 'document has no supply sections' });
  }

  return issuesToResult(errors, warnings);
}
