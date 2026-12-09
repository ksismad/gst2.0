/**
 * Preparation builders for the smaller GST returns and statements:
 * GSTR-4, CMP-08, GSTR-6, GSTR-7, GSTR-8, ITC-04, PMT-06 and DRC-03.
 *
 * These builders turn book figures into a table-by-table workpaper. They do not
 * claim the portal/offline utility upload schema, which the provider owns; a
 * caller can still pass the provider document through the GSP adapter.
 * Amounts are rupee numbers rounded once per row.
 */

import { validateGstin } from '../domain/gstin.js';
import { parseFp } from './common.js';

const num = (value) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};
const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const money = (value) => round2(num(value));
const text = (value, max = 120) => {
  const trimmed = String(value ?? '').trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
};

function identity(gstin, code, errors) {
  const check = validateGstin(gstin);
  if (!check.valid) {
    errors.push({ path: 'gstin', code: 'GSTIN', message: check.errors[0]?.message ?? 'invalid GSTIN' });
  }
  return check;
}

function period(fp, errors, path = 'fp') {
  const label = String(fp ?? '').trim();
  try {
    parseFp(label);
  } catch {
    errors.push({ path, code: 'FP', message: `${path} must be MMYYYY, e.g. 072026` });
  }
  return label;
}

function financialYear(fy, errors) {
  const label = String(fy ?? '').trim();
  if (!/^\d{4}-\d{2}$/.test(label)) {
    errors.push({ path: 'fy', code: 'FY', message: 'fy must be the financial year label, e.g. 2024-25' });
  }
  return label;
}

function zeroTax() {
  return { igst: 0, cgst: 0, sgst: 0, cess: 0 };
}

function addTax(target, value, sign = 1) {
  target.igst += sign * money(value?.igst ?? value?.iamt);
  target.cgst += sign * money(value?.cgst ?? value?.camt);
  target.sgst += sign * money(value?.sgst ?? value?.samt);
  target.cess += sign * money(value?.cess ?? value?.csamt);
  return target;
}

function finaliseTax(value) {
  return {
    igst: round2(num(value?.igst ?? value?.iamt)),
    cgst: round2(num(value?.cgst ?? value?.camt)),
    sgst: round2(num(value?.sgst ?? value?.samt)),
    cess: round2(num(value?.cess ?? value?.csamt)),
  };
}

function taxTotal(value) {
  const tax = finaliseTax(value);
  return round2(tax.igst + tax.cgst + tax.sgst + tax.cess);
}

function taxRow(label, value = {}) {
  return { label, ...finaliseTax(value), total: taxTotal(value) };
}

/**
 * GSTR-4: annual return for a composition taxpayer.
 *
 * @param {{
 *   gstin: string,
 *   fy: string,
 *   outward?: { taxable?: any, zeroRated?: any, nilExempt?: any, nonGst?: any, reverseCharge?: any },
 *   inwardReverseCharge?: any,
 *   itc?: { availed?: any, reversed?: any },
 *   taxPaid?: { igst?: any, cgst?: any, sgst?: any, cess?: any, interest?: any, lateFee?: any },
 *   turnover?: any,
 *   portalDocument?: unknown,
 * }} input
 */
export function buildGstr4(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'GSTR-4', errors);
  const fy = financialYear(input.fy, errors);

  if (input.portalDocument) {
    return {
      form: 'GSTR-4',
      gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      fy,
      valid: errors.length === 0,
      errors,
      warnings,
      format: 'portal',
      document: input.portalDocument,
      notes: ['Returned the caller-supplied provider document unchanged.'],
    };
  }

  const outward = input.outward ?? {};
  const taxable = money(outward.taxable);
  const zeroRated = money(outward.zeroRated);
  const nilExempt = money(outward.nilExempt);
  const nonGst = money(outward.nonGst);
  const totalOutward = round2(taxable + zeroRated + nilExempt + nonGst);
  const rcm = finaliseTax(input.inwardReverseCharge ?? outward.reverseCharge ?? {});
  const itcAvailed = finaliseTax(input.itc?.availed ?? {});
  const itcReversed = finaliseTax(input.itc?.reversed ?? {});
  const netItc = finaliseTax(
    Object.fromEntries(['igst', 'cgst', 'sgst', 'cess'].map((head) => [head, itcAvailed[head] - itcReversed[head]])),
  );
  const paid = {
    igst: money(input.taxPaid?.igst),
    cgst: money(input.taxPaid?.cgst),
    sgst: money(input.taxPaid?.sgst),
    cess: money(input.taxPaid?.cess),
    interest: money(input.taxPaid?.interest),
    lateFee: money(input.taxPaid?.lateFee),
  };

  if (totalOutward === 0) warnings.push('No outward turnover was supplied; table 4 is empty.');
  if (input.turnover !== undefined && input.turnover !== null && money(input.turnover) === 0) {
    warnings.push('Declared turnover is zero; confirm this is not a missing value.');
  }
  const paidTax = round2(paid.igst + paid.cgst + paid.sgst + paid.cess);
  const payable = taxTotal(rcm);
  if (paidTax === 0 && payable > 0) warnings.push('Reverse-charge tax is payable but no payment is recorded.');

  return {
    form: 'GSTR-4',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fy,
    valid: errors.length === 0,
    format: 'gst-forge/preparation/GSTR-4',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      ret_period: fy,
      turnover: money(input.turnover),
      table4: {
        taxable,
        zeroRated,
        nilExempt,
        nonGst,
        total: totalOutward,
      },
      table5: taxRow('Inward supplies liable to reverse charge', rcm),
      table6: {
        itcAvailed: taxRow('ITC availed', itcAvailed),
        itcReversed: taxRow('ITC reversed', itcReversed),
        netItc: taxRow('Net ITC', netItc),
      },
      table7: taxRow('Tax payable', rcm),
      table8: {
        igst: paid.igst,
        cgst: paid.cgst,
        sgst: paid.sgst,
        cess: paid.cess,
        total: paidTax,
      },
      table9: {
        interest: paid.interest,
        lateFee: paid.lateFee,
        total: round2(paid.interest + paid.lateFee),
      },
    },
    summary: {
      turnover: money(input.turnover),
      outward: totalOutward,
      taxPayable: payable,
      taxPaid: paidTax,
      interest: paid.interest,
      lateFee: paid.lateFee,
      netItc: taxTotal(netItc),
    },
    notes: [
      'Composition taxpayers pay tax quarterly through CMP-08; GSTR-4 consolidates the year.',
      'The provider owns the final upload schema; confirm the current offline utility before filing.',
    ],
  };
}

/**
 * CMP-08: quarterly composition statement and payment.
 *
 * @param {{ gstin: string, fp: string, outward?: { taxable?: any, other?: any }, taxPayable?: any, taxPaid?: any, interest?: any, lateFee?: any }} input
 */
export function buildCmp08(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'CMP-08', errors);
  const fp = period(input.fp, errors);
  const taxable = money(input.outward?.taxable);
  const other = money(input.outward?.other);
  const payable = finaliseTax(input.taxPayable ?? {});
  const paid = finaliseTax(input.taxPaid ?? {});
  if (taxable === 0) warnings.push('No taxable turnover was supplied for the quarter.');
  if (taxTotal(payable) > 0 && taxTotal(paid) === 0) warnings.push('Tax is payable but no payment is recorded.');

  return {
    form: 'CMP-08',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fp,
    valid: errors.length === 0,
    format: 'gst-forge/preparation/CMP-08',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      ret_period: fp,
      table3: {
        taxable,
        other,
        total: round2(taxable + other),
      },
      table4: taxRow('Tax payable', payable),
      table5: taxRow('Tax paid', paid),
      table6: {
        interest: money(input.interest),
        lateFee: money(input.lateFee),
        total: round2(money(input.interest) + money(input.lateFee)),
      },
    },
    summary: {
      turnover: round2(taxable + other),
      taxPayable: taxTotal(payable),
      taxPaid: taxTotal(paid),
      interest: money(input.interest),
      lateFee: money(input.lateFee),
    },
    notes: ['CMP-08 is due on the 18th of the month after the quarter; verify any extension.'],
  };
}

/**
 * GSTR-6: input service distributor return.
 *
 * @param {{
 *   gstin: string,
 *   fp: string,
 *   itcAvailable?: any,
 *   distributions?: Array<{ recipientGstin?: string, documentNumber?: string, documentDate?: string, igst?: any, cgst?: any, sgst?: any, cess?: any }>,
 * }} input
 */
export function buildGstr6(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'GSTR-6', errors);
  const fp = period(input.fp, errors);
  const available = finaliseTax(input.itcAvailable ?? {});
  const rows = [];
  const totals = zeroTax();
  for (const [index, entry] of (Array.isArray(input.distributions) ? input.distributions : []).entries()) {
    const recipient = String(entry?.recipientGstin ?? '').trim().toUpperCase();
    if (!recipient) {
      errors.push({ path: `distributions[${index}].recipientGstin`, code: 'RECIPIENT', message: 'recipient GSTIN is required' });
      continue;
    }
    const tax = finaliseTax(entry);
    addTax(totals, tax);
    rows.push({
      recipientGstin: recipient,
      documentNumber: text(entry?.documentNumber, 16),
      documentDate: text(entry?.documentDate, 10),
      ...tax,
      total: taxTotal(tax),
    });
  }
  if (rows.length === 0) warnings.push('No credit distribution documents were supplied.');

  return {
    form: 'GSTR-6',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fp,
    valid: errors.length === 0,
    format: 'gst-forge/preparation/GSTR-6',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      ret_period: fp,
      table3: rows,
      table4: taxRow('ITC available', available),
      table5: taxRow('Credit distributed', totals),
    },
    summary: {
      itcAvailable: taxTotal(available),
      creditDistributed: taxTotal(totals),
      documents: rows.length,
    },
    notes: ['ISD credit must be distributed in the same ratio as the input services were used.'],
  };
}

/**
 * GSTR-7: TDS return for tax deducted under section 51.
 *
 * @param {{
 *   gstin: string,
 *   fp: string,
 *   deductions?: Array<{ deducteeGstin?: string, invoiceNumber?: string, invoiceDate?: string, taxableValue?: any, igst?: any, cgst?: any, sgst?: any, cess?: any, deposited?: any }>,
 * }} input
 */
export function buildGstr7(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'GSTR-7', errors);
  const fp = period(input.fp, errors);
  const rows = [];
  const totals = zeroTax();
  let taxable = 0;
  let deposited = 0;
  for (const [index, entry] of (Array.isArray(input.deductions) ? input.deductions : []).entries()) {
    const deductee = String(entry?.deducteeGstin ?? '').trim().toUpperCase();
    if (!deductee) {
      errors.push({ path: `deductions[${index}].deducteeGstin`, code: 'DEDUCTEE', message: 'deductee GSTIN is required' });
      continue;
    }
    const tax = finaliseTax(entry);
    addTax(totals, tax);
    taxable += money(entry?.taxableValue);
    deposited += money(entry?.deposited);
    rows.push({
      deducteeGstin: deductee,
      invoiceNumber: text(entry?.invoiceNumber, 16),
      invoiceDate: text(entry?.invoiceDate, 10),
      taxableValue: money(entry?.taxableValue),
      ...tax,
      total: taxTotal(tax),
    });
  }
  if (rows.length === 0) warnings.push('No TDS deductions were supplied.');
  if (taxTotal(totals) > 0 && deposited === 0) warnings.push('TDS is deducted but no deposit is recorded.');

  return {
    form: 'GSTR-7',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fp,
    valid: errors.length === 0,
    format: 'gst-forge/preparation/GSTR-7',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      ret_period: fp,
      table3: rows,
    },
    summary: {
      taxableValue: round2(taxable),
      taxDeducted: taxTotal(totals),
      deposited: round2(deposited),
      pending: round2(taxTotal(totals) - deposited),
      deductions: rows.length,
    },
    notes: ['GSTR-7 is due on the 10th of the next month; the deductor issues GSTR-7A certificates.'],
  };
}

/**
 * GSTR-8: TCS statement for an e-commerce operator.
 *
 * @param {{
 *   gstin: string,
 *   fp: string,
 *   supplies?: Array<{ supplierGstin?: string, netSupplies?: any, igst?: any, cgst?: any, sgst?: any, cess?: any }>,
 * }} input
 */
export function buildGstr8(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'GSTR-8', errors);
  const fp = period(input.fp, errors);
  const rows = [];
  const totals = zeroTax();
  let netSupplies = 0;
  for (const [index, entry] of (Array.isArray(input.supplies) ? input.supplies : []).entries()) {
    const supplier = String(entry?.supplierGstin ?? '').trim().toUpperCase();
    if (!supplier) {
      errors.push({ path: `supplies[${index}].supplierGstin`, code: 'SUPPLIER', message: 'supplier GSTIN is required' });
      continue;
    }
    const tax = finaliseTax(entry);
    addTax(totals, tax);
    netSupplies += money(entry?.netSupplies);
    rows.push({ supplierGstin: supplier, netSupplies: money(entry?.netSupplies), ...tax, total: taxTotal(tax) });
  }
  if (rows.length === 0) warnings.push('No TCS supplies were supplied.');

  return {
    form: 'GSTR-8',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fp,
    valid: errors.length === 0,
    format: 'gst-forge/preparation/GSTR-8',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      ret_period: fp,
      table3: rows,
    },
    summary: {
      netSupplies: round2(netSupplies),
      tcsCollected: taxTotal(totals),
      suppliers: rows.length,
    },
    notes: ['GSTR-8 is due on the 10th of the next month; TCS is collected on net taxable supplies.'],
  };
}

/**
 * ITC-04: statement of goods sent to and received from job workers.
 *
 * @param {{
 *   gstin: string,
 *   fy: string,
 *   quarter?: string,
 *   entries?: Array<{
 *     challanNumber?: string, challanDate?: string, jobWorkerGstin?: string,
 *     direction?: 'sent'|'received'|'receivedBack', type?: 'input'|'capital',
 *     hsn?: string, description?: string, uqc?: string, quantity?: any,
 *     taxableValue?: any,
 *   }>,
 * }} input
 */
export function buildItc04(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'ITC-04', errors);
  const fy = financialYear(input.fy, errors);
  const rows = [];
  for (const [index, entry] of (Array.isArray(input.entries) ? input.entries : []).entries()) {
    const jobWorker = String(entry?.jobWorkerGstin ?? '').trim().toUpperCase();
    if (!jobWorker) {
      errors.push({ path: `entries[${index}].jobWorkerGstin`, code: 'JOB_WORKER', message: 'job worker GSTIN is required' });
      continue;
    }
    const directionKey = String(entry?.direction ?? 'sent')
      .replace(/[\s_-]/g, '')
      .toLowerCase();
    const direction =
      directionKey === 'receivedback' ? 'receivedBack' : directionKey === 'received' ? 'received' : 'sent';
    rows.push({
      challanNumber: text(entry?.challanNumber, 16),
      challanDate: text(entry?.challanDate, 10),
      jobWorkerGstin: jobWorker,
      direction: ['sent', 'received', 'receivedBack'].includes(direction) ? direction : 'sent',
      type: String(entry?.type ?? 'input').toLowerCase() === 'capital' ? 'capital' : 'input',
      hsn: text(entry?.hsn, 8),
      description: text(entry?.description, 200),
      uqc: text(entry?.uqc, 3) ?? 'OTH',
      quantity: Math.round(num(entry?.quantity) * 1000) / 1000,
      taxableValue: money(entry?.taxableValue),
    });
  }
  if (rows.length === 0) warnings.push('No job-work movements were supplied.');

  const summarise = (direction, type) =>
    rows
      .filter((entry) => entry.direction === direction && entry.type === type)
      .reduce(
        (accumulator, entry) => ({
          quantity: round2(accumulator.quantity + entry.quantity),
          taxableValue: round2(accumulator.taxableValue + entry.taxableValue),
        }),
        { quantity: 0, taxableValue: 0 },
      );

  return {
    form: 'ITC-04',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    fy,
    period: text(input.quarter, 7),
    valid: errors.length === 0,
    format: 'gst-forge/preparation/ITC-04',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      fy,
      period: text(input.quarter, 7),
      table4: {
        inputsSent: summarise('sent', 'input'),
        capitalSent: summarise('sent', 'capital'),
      },
      table5: {
        inputsReceivedBack: summarise('receivedBack', 'input'),
        capitalReceivedBack: summarise('receivedBack', 'capital'),
      },
      table6: {
        inputsReceived: summarise('received', 'input'),
        capitalReceived: summarise('received', 'capital'),
      },
      entries: rows,
    },
    summary: {
      entries: rows.length,
      sent: rows.filter((entry) => entry.direction === 'sent').length,
      receivedBack: rows.filter((entry) => entry.direction === 'receivedBack').length,
      received: rows.filter((entry) => entry.direction === 'received').length,
    },
    notes: ['ITC-04 frequency follows turnover; confirm the current threshold and due date.'],
  };
}

/**
 * PMT-06: challan preparation for depositing tax, interest, penalty or fee.
 *
 * @param {{ gstin: string, period?: string, heads?: { igst?: any, cgst?: any, sgst?: any, cess?: any, interest?: any, penalty?: any, fee?: any, other?: any } }} input
 */
export function buildPmt06(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'PMT-06', errors);
  const heads = input.heads ?? {};
  const tax = finaliseTax(heads);
  const interest = money(heads.interest);
  const penalty = money(heads.penalty);
  const fee = money(heads.fee ?? heads.lateFee);
  const other = money(heads.other);
  const total = round2(taxTotal(tax) + interest + penalty + fee + other);
  if (total === 0) warnings.push('All challan heads are zero.');

  return {
    form: 'PMT-06',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    period: text(input.period, 7),
    valid: errors.length === 0,
    format: 'gst-forge/preparation/PMT-06',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      period: text(input.period, 7),
      heads: {
        ...finaliseTax(tax),
        interest,
        penalty,
        fee,
        other,
        total,
      },
    },
    summary: {
      tax: taxTotal(tax),
      interest,
      penalty,
      fee,
      other,
      total,
    },
    notes: ['A challan is generated and paid on the portal or through the GSP; this workbench prepares the amounts.'],
  };
}

/**
 * DRC-03: voluntary payment of tax and other amounts.
 *
 * @param {{
 *   gstin: string,
 *   cause?: string,
 *   period?: string,
 *   heads?: { igst?: any, cgst?: any, sgst?: any, cess?: any },
 *   interest?: any,
 *   penalty?: any,
 *   fee?: any,
 *   other?: any,
 * }} input
 */
export function buildDrc03(input = {}) {
  const errors = [];
  const warnings = [];
  const check = identity(input.gstin, 'DRC-03', errors);
  const tax = finaliseTax(input.heads ?? {});
  const interest = money(input.interest);
  const penalty = money(input.penalty);
  const fee = money(input.fee);
  const other = money(input.other);
  const total = round2(taxTotal(tax) + interest + penalty + fee + other);
  if (total === 0) warnings.push('All payment heads are zero.');
  if (!text(input.cause, 200)) warnings.push('cause of payment is not recorded; the portal asks for it.');

  return {
    form: 'DRC-03',
    gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
    period: text(input.period, 7),
    valid: errors.length === 0,
    format: 'gst-forge/preparation/DRC-03',
    errors,
    warnings,
    document: {
      gstin: check.gstin ?? null,
      cause: text(input.cause, 200),
      period: text(input.period, 7),
      tax: finaliseTax(tax),
      interest,
      penalty,
      fee,
      other,
      total,
    },
    summary: {
      tax: taxTotal(tax),
      interest,
      penalty,
      fee,
      other,
      total,
    },
    notes: ['DRC-03 is filed on the portal or through the GSP; this is the amount workpaper.'],
  };
}

/** Builders by catalog code, for the HTTP router. */
export const SPECIAL_BUILDERS = Object.freeze({
  'GSTR-4': buildGstr4,
  'CMP-08': buildCmp08,
  'GSTR-6': buildGstr6,
  'GSTR-7': buildGstr7,
  'GSTR-8': buildGstr8,
  'ITC-04': buildItc04,
  'PMT-06': buildPmt06,
  'DRC-03': buildDrc03,
});
