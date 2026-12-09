/**
 * GSTR-3B builder, plus the ITC set-off calculation that sits behind it.
 *
 * The builder derives table 3.1 from computed invoices and takes ITC and
 * inward-RCM figures from the caller. The document matches the portal's JSON
 * keys for 3.1, 4 and 5. The set-off result is returned separately because
 * GSTR-3B itself carries self-assessed liability, not the payment ledger.
 */

import { toPaise, toRupees } from '../domain/money.js';
import { validateGstin } from '../domain/gstin.js';
import { stateCodeOf } from '../domain/states.js';
import { computeInvoice } from '../domain/tax-engine.js';
import { parseFp } from './common.js';

/** @typedef {{ igst: bigint, cgst: bigint, sgst: bigint, cess: bigint }} Heads */

const ZERO = 0n;
const HEAD_KEYS = ['igst', 'cgst', 'sgst', 'cess'];

/** @param {Partial<Heads>} [value] @returns {Heads} */
function heads(value = {}) {
  const convert = (item) => (typeof item === 'bigint' ? item : toPaise(item ?? 0));
  return {
    igst: convert(value.igst),
    cgst: convert(value.cgst),
    sgst: convert(value.sgst),
    cess: convert(value.cess),
  };
}

/** @param {Heads} value */
function headsToRupees(value) {
  return {
    igst: toRupees(value.igst),
    cgst: toRupees(value.cgst),
    sgst: toRupees(value.sgst),
    cess: toRupees(value.cess),
  };
}

function addHeads(target, source) {
  for (const key of HEAD_KEYS) target[key] += source[key];
  return target;
}

function zeroHeads() {
  return { igst: ZERO, cgst: ZERO, sgst: ZERO, cess: ZERO };
}

/**
 * Set off ITC against liability following s.49 / rule 88A ordering:
 * IGST credit against IGST, then CGST, then SGST; CGST credit against CGST,
 * then IGST; SGST credit against SGST, then IGST. Cess only against cess.
 * CGST and SGST credits never cross.
 *
 * @param {{ liability: Partial<Heads>, credit: Partial<Heads> }} input
 */
export function computeLiability({ liability, credit }) {
  const due = heads(liability);
  const available = heads(credit);
  const used = zeroHeads();

  const take = (head, amount) => {
    const value = amount < due[head] ? amount : due[head];
    due[head] -= value;
    used[head] += value;
    return value;
  };

  // IGST credit: IGST -> CGST -> SGST
  let igstCredit = available.igst;
  let usedAmount = take('igst', igstCredit);
  igstCredit -= usedAmount;
  usedAmount = take('cgst', igstCredit);
  igstCredit -= usedAmount;
  usedAmount = take('sgst', igstCredit);
  igstCredit -= usedAmount;

  // CGST credit: CGST -> IGST
  let cgstCredit = available.cgst;
  usedAmount = take('cgst', cgstCredit);
  cgstCredit -= usedAmount;
  usedAmount = take('igst', cgstCredit);
  cgstCredit -= usedAmount;

  // SGST credit: SGST -> IGST
  let sgstCredit = available.sgst;
  usedAmount = take('sgst', sgstCredit);
  sgstCredit -= usedAmount;
  usedAmount = take('igst', sgstCredit);
  sgstCredit -= usedAmount;

  // Cess
  let cessCredit = available.cess;
  usedAmount = take('cess', cessCredit);
  cessCredit -= usedAmount;

  const closingCredit = {
    igst: igstCredit,
    cgst: cgstCredit,
    sgst: sgstCredit,
    cess: cessCredit,
  };

  const cash = { ...due };
  const cashTotal = cash.igst + cash.cgst + cash.sgst + cash.cess;

  return {
    liability: headsToRupees(heads(liability)),
    credit: headsToRupees(heads(credit)),
    utilised: headsToRupees(used),
    cashPayable: headsToRupees(cash),
    cashPayableTotal: toRupees(cashTotal),
    closingCredit: headsToRupees(closingCredit),
    utilisesFully: cashTotal === 0n,
  };
}

/**
 * @param {{
 *   gstin: string,
 *   retPeriod: string,
 *   invoices?: any[],
 *   inwardReverseCharge?: { taxableValue?: string | number, igst?: string | number, cgst?: string | number, sgst?: string | number, cess?: string | number },
 *   itc?: {
 *     available?: { igst?: string | number, cgst?: string | number, sgst?: string | number, cess?: string | number },
 *     reversed?: { igst?: string | number, cgst?: string | number, sgst?: string | number, cess?: string | number },
 *     ineligible?: Array<{ type?: string, igst?: any, cgst?: any, sgst?: any, cess?: any }>,
 *     breakdown?: Array<{ type?: string, igst?: any, cgst?: any, sgst?: any, cess?: any }>,
 *   },
 *   interStateUnregistered?: Array<{ type?: 'unreg' | 'comp' | 'uin', pos: string, igst?: any, cgst?: any, sgst?: any, cess?: any }>,
 * }} input
 */
export function buildGstr3b(input) {
  const errors = [];
  const warnings = [];
  const notes = [];

  const gstinCheck = validateGstin(input.gstin);
  if (!gstinCheck.valid) {
    errors.push({ path: 'gstin', code: 'GSTIN', message: gstinCheck.errors[0]?.message ?? 'invalid GSTIN' });
  }
  try {
    parseFp(input.retPeriod);
  } catch (error) {
    errors.push({ path: 'ret_period', code: 'RET_PERIOD', message: error.message });
  }

  const osup = { txval: 0n, ...zeroHeads() };
  const zero = { txval: 0n, ...zeroHeads() };
  const nilExempt = { txval: 0n };
  const nonGst = { txval: 0n };
  const rcmOutward = { txval: 0n, ...zeroHeads() };

  for (const raw of input.invoices ?? []) {
    let invoice = raw;
    if (!(invoice && invoice.totals)) {
      try {
        invoice = computeInvoice(raw);
      } catch (error) {
        errors.push({ path: 'invoices', code: 'COMPUTE', message: error.message });
        continue;
      }
    }
    const totals = invoice?.totals ?? {};
    const taxable = totals.taxableValuePaise ?? 0n;
    const tax = {
      igst: totals.igstPaise ?? 0n,
      cgst: totals.cgstPaise ?? 0n,
      sgst: totals.sgstPaise ?? 0n,
      cess: totals.cessPaise ?? 0n,
    };
    if (invoice?.nonGst || invoice?.invoiceType === 'NONGST') {
      nonGst.txval += taxable;
      continue;
    }
    if (invoice?.invoiceType === 'NIL' || invoice?.nilExempt) {
      nilExempt.txval += taxable;
      continue;
    }
    if (invoice?.zeroRated || invoice?.invoiceType === 'EXPORT_WP' || invoice?.invoiceType === 'EXPORT_WOP') {
      zero.txval += taxable;
      addHeads(zero, tax);
      continue;
    }
    if (invoice?.reverseCharge) {
      // Reported in 3.1(a) as outward supply; tax is discharged by the buyer.
      rcmOutward.txval += taxable;
      addHeads(rcmOutward, tax);
      osup.txval += taxable;
      continue;
    }
    osup.txval += taxable;
    addHeads(osup, tax);
  }

  const rcmInward = {
    txval: toPaise(input.inwardReverseCharge?.taxableValue ?? 0, 'inwardReverseCharge.taxableValue'),
    ...heads({
      igst: input.inwardReverseCharge?.igst,
      cgst: input.inwardReverseCharge?.cgst,
      sgst: input.inwardReverseCharge?.sgst,
      cess: input.inwardReverseCharge?.cess,
    }),
  };

  const available = heads(input.itc?.available);
  const reversed = heads(input.itc?.reversed);
  /** @type {Heads} */
  const net = zeroHeads();
  for (const key of HEAD_KEYS) {
    net[key] = available[key] - reversed[key];
    if (net[key] < 0n) {
      errors.push({
        path: `itc.${key}`,
        code: 'ITC_NEGATIVE',
        message: `reversed ${key} credit exceeds available credit`,
      });
    }
  }

  const breakdown = input.itc?.breakdown?.length
    ? input.itc.breakdown.map((row) => ({ ty: row.type ?? 'OTH', ...heads(row) }))
    : [{ ty: 'OTH', ...available }];
  const reves = [{ ty: 'OTH', ...reversed }];
  const ineligible = (input.itc?.ineligible ?? []).map((row) => ({ ty: row.type ?? 'OTH', ...heads(row) }));

  const document = {
    gstin: gstinCheck.gstin ?? String(input.gstin).toUpperCase(),
    ret_period: String(input.retPeriod ?? ''),
    sup_details: {
      osup_det: {
        txval: toRupees(osup.txval),
        iamt: toRupees(osup.igst),
        camt: toRupees(osup.cgst),
        samt: toRupees(osup.sgst),
        csamt: toRupees(osup.cess),
      },
      osup_zero: {
        txval: toRupees(zero.txval),
        iamt: toRupees(zero.igst),
        camt: toRupees(zero.cgst),
        samt: toRupees(zero.sgst),
        csamt: toRupees(zero.cess),
      },
      osup_nil_exmp: { txval: toRupees(nilExempt.txval) },
      isup_rev: {
        txval: toRupees(rcmInward.txval),
        iamt: toRupees(rcmInward.igst),
        camt: toRupees(rcmInward.cgst),
        samt: toRupees(rcmInward.sgst),
        csamt: toRupees(rcmInward.cess),
      },
      osup_nongst: { txval: toRupees(nonGst.txval) },
    },
    itc_elg: {
      itc_avl: breakdown.map((row) => ({
        ty: row.ty,
        iamt: toRupees(row.igst),
        camt: toRupees(row.cgst),
        samt: toRupees(row.sgst),
        csamt: toRupees(row.cess),
      })),
      itc_rev: reves.map((row) => ({
        ty: row.ty,
        iamt: toRupees(row.igst),
        camt: toRupees(row.cgst),
        samt: toRupees(row.sgst),
        csamt: toRupees(row.cess),
      })),
      itc_net: {
        iamt: toRupees(net.igst),
        camt: toRupees(net.cgst),
        samt: toRupees(net.sgst),
        csamt: toRupees(net.cess),
      },
      ...(ineligible.length
        ? {
            itc_inelg: ineligible.map((row) => ({
              ty: row.ty,
              iamt: toRupees(row.igst),
              camt: toRupees(row.cgst),
              samt: toRupees(row.sgst),
              csamt: toRupees(row.cess),
            })),
          }
        : {}),
    },
  };

  const interState = { unreg: [], comp: [], uin: [] };
  for (const row of input.interStateUnregistered ?? []) {
    const type = row.type ?? 'unreg';
    const pos = stateCodeOf(row.pos);
    if (!pos) {
      errors.push({ path: 'inter_sup', code: 'POS', message: `invalid state code ${JSON.stringify(row.pos)}` });
      continue;
    }
    if (!interState[type]) {
      errors.push({ path: 'inter_sup', code: 'TYPE', message: `unknown inter-state supply type ${type}` });
      continue;
    }
    interState[type].push({
      pos,
      iamt: toRupees(toPaise(row.igst ?? 0)),
      camt: toRupees(toPaise(row.cgst ?? 0)),
      samt: toRupees(toPaise(row.sgst ?? 0)),
      csamt: toRupees(toPaise(row.cess ?? 0)),
    });
  }
  for (const type of Object.keys(interState)) {
    if (interState[type].length > 0) {
      if (!document.inter_sup) document.inter_sup = {};
      document.inter_sup[type] = interState[type];
    }
  }

  // Self-assessed liability excludes RCM outward (buyer pays) but includes
  // inward RCM that this taxpayer must discharge, plus outward tax.
  const liability = {
    igst: osup.igst + rcmInward.igst,
    cgst: osup.cgst + rcmInward.cgst,
    sgst: osup.sgst + rcmInward.sgst,
    cess: osup.cess + rcmInward.cess,
  };
  const setOff = computeLiability({ liability, credit: net });

  notes.push('RCM outward supplies are included in 3.1(a) tax value; their tax is payable by the recipient and is excluded from this taxpayer\'s liability.');
  if (rcmOutward.txval > 0n) {
    notes.push(`RCM outward taxable value: ${toRupees(rcmOutward.txval)}; tax shown for information only.`);
  }
  notes.push('Set-off is computed under s.49/rule 88A ordering; confirm before using it to make a payment.');

  return {
    document,
    valid: errors.length === 0,
    errors,
    warnings,
    notes,
    facts: {
      outwardTaxablePaise: osup.txval,
      zeroRatedPaise: zero.txval,
      nilExemptPaise: nilExempt.txval,
      nonGstPaise: nonGst.txval,
      inwardReverseChargePaise: rcmInward.txval,
      netItcPaise: net,
      liabilityPaise: liability,
    },
    setOff,
  };
}
