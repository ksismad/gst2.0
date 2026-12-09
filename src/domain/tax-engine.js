/**
 * GST computation engine.
 *
 * Money in, money out: callers pass rupee values (string or number) and get
 * back exact paise facts plus rupee numbers ready for JSON and invoices.
 *
 * Scope: domestic supply of goods or services with an identified place of
 * supply. Exports are treated as zero-rated by the caller (rate 0); the
 * export reporting shape lives in the GSTR-1 builder.
 */

import {
  applyRate,
  applyRateDivided,
  mulDivRound,
  roundToRupee,
  sum,
  toMilli,
  toPaise,
  toRupees,
} from './money.js';
import { classifySupply, determinePlaceOfSupply } from './place-of-supply.js';
import { isStandardRate } from './rates.js';
import { stateCodeOf, stateNameOf } from './states.js';
import { validateGstin } from './gstin.js';

/** @typedef {{ code: string, message: string }} Issue */

export class GstValidationError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Issue[]} [details]
   */
  constructor(code, message, details = []) {
    super(message);
    this.name = 'GstValidationError';
    this.code = code;
    this.details = details;
  }
}

/**
 * @typedef {{
 *   description?: string,
 *   hsn?: string,
 *   uqc?: string,
 *   quantity?: string | number,
 *   unitPrice: string | number,
 *   discount?: string | number,
 *   discountType?: 'amount' | 'percent',
 *   rate: string | number,
 *   cessRate?: string | number,
 *   reverseCharge?: boolean,
 *   taxIncluded?: boolean,
 * }} LineInput
 */

/**
 * Compute one invoice line.
 *
 * @param {LineInput} line
 * @param {{ classification: 'intra' | 'inter' }} context
 */
export function computeLine(line, context) {
  if (!line || typeof line !== 'object') throw new GstValidationError('LINE_INVALID', 'line must be an object');
  if (context?.classification !== 'intra' && context?.classification !== 'inter') {
    throw new GstValidationError('SUPPLY_TYPE', 'context.classification must be intra or inter');
  }
  if (line.rate === undefined || line.rate === null) {
    throw new GstValidationError('RATE_MISSING', 'each line requires a GST rate');
  }

  const quantityMilli = toMilli(line.quantity ?? 1, 'quantity');
  if (quantityMilli <= 0n) throw new GstValidationError('QUANTITY', 'quantity must be greater than zero');
  const unitPricePaise = toPaise(line.unitPrice, 'unitPrice');
  if (unitPricePaise < 0n) throw new GstValidationError('PRICE', 'unitPrice must not be negative');

  const rate = Number(line.rate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new GstValidationError('RATE_INVALID', `rate must be between 0 and 100, got ${line.rate}`);
  }
  const cessRate = line.cessRate === undefined || line.cessRate === null ? 0 : Number(line.cessRate);
  if (!Number.isFinite(cessRate) || cessRate < 0) {
    throw new GstValidationError('CESS_INVALID', `cessRate must not be negative, got ${line.cessRate}`);
  }

  const grossPaise = mulDivRound(quantityMilli, unitPricePaise, 1000n);

  let discountPaise = 0n;
  if (line.discount !== undefined && line.discount !== null) {
    discountPaise =
      (line.discountType ?? 'amount') === 'percent'
        ? applyRate(grossPaise, line.discount)
        : toPaise(line.discount, 'discount');
    if (discountPaise < 0n) throw new GstValidationError('DISCOUNT', 'discount must not be negative');
    if (discountPaise > grossPaise) {
      throw new GstValidationError('DISCOUNT', 'discount cannot exceed the line value');
    }
  }

  const netPaise = grossPaise - discountPaise;
  const warnings = [];
  if (!isStandardRate(rate)) warnings.push({ code: 'NON_STANDARD_RATE', message: `${rate}% is not a current standard slab` });

  let taxablePaise = netPaise;
  let preTaxAdjustment = 0n;

  if (line.taxIncluded) {
    const rateMilli = BigInt(Math.round(rate * 1000));
    const cessMilli = BigInt(Math.round(cessRate * 1000));
    const denominator = 100_000n + rateMilli + cessMilli;
    const preTax = denominator === 0n ? netPaise : (netPaise * 100_000n + denominator / 2n) / denominator;
    taxablePaise = preTax;
    preTaxAdjustment = netPaise - preTax; // replaced below once tax is known
  }

  const cessPaise = applyRate(taxablePaise, cessRate);
  let cgstPaise = 0n;
  let sgstPaise = 0n;
  let igstPaise = 0n;
  if (context.classification === 'intra') {
    cgstPaise = applyRateDivided(taxablePaise, rate, 2);
    sgstPaise = applyRateDivided(taxablePaise, rate, 2);
  } else {
    igstPaise = applyRate(taxablePaise, rate);
  }

  let totalTaxPaise = cgstPaise + sgstPaise + igstPaise + cessPaise;
  if (line.taxIncluded) {
    const implied = taxablePaise + totalTaxPaise;
    taxablePaise += netPaise - implied;
    // Recompute only the rounding delta against the final taxable value so
    // taxIncluded invoices still add up to the amount the customer paid.
    const delta = netPaise - (taxablePaise + totalTaxPaise);
    if (delta !== 0n) {
      if (cgstPaise === 0n && sgstPaise === 0n && igstPaise === 0n) cessPaise += delta;
      else if (igstPaise !== 0n) igstPaise += delta;
      else cgstPaise += delta;
      totalTaxPaise += delta;
    }
  }
  if (taxablePaise < 0n) throw new GstValidationError('TAXABLE_NEGATIVE', 'computed taxable value is negative');

  const totalPaise = taxablePaise + totalTaxPaise;

  return {
    description: line.description ?? '',
    hsn: line.hsn ?? null,
    uqc: line.uqc ?? 'OTH',
    quantity: Number(quantityMilli) / 1000,
    unitPrice: toRupees(unitPricePaise),
    rate,
    cessRate,
    reverseCharge: Boolean(line.reverseCharge),
    grossAmountPaise: grossPaise,
    discountPaise,
    taxableValuePaise: taxablePaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    cessPaise,
    totalTaxPaise,
    totalPaise,
    grossAmount: toRupees(grossPaise),
    discount: toRupees(discountPaise),
    taxableValue: toRupees(taxablePaise),
    cgst: toRupees(cgstPaise),
    sgst: toRupees(sgstPaise),
    igst: toRupees(igstPaise),
    cess: toRupees(cessPaise),
    total: toRupees(totalPaise),
    warnings,
  };
}

/**
 * @typedef {{
 *   invoiceNumber?: string,
 *   invoiceDate?: string,
 *   invoiceType?: 'B2B' | 'B2C' | 'EXPORT_WP' | 'EXPORT_WOP' | 'NIL',
 *   supplierGstin?: string,
 *   supplierState?: string | number,
 *   recipientGstin?: string,
 *   recipientName?: string,
 *   recipientState?: string | number,
 *   recipientRegistered?: boolean,
 *   placeOfSupply?: string | number,
 *   goods?: boolean,
 *   movement?: boolean,
 *   serviceType?: 'general' | 'immovable-property' | 'transport-of-goods' | 'restaurant' | 'event' | 'training',
 *   propertyState?: string | number,
 *   destinationState?: string | number,
 *   reverseCharge?: boolean,
 *   roundOff?: boolean,
 *   lines: LineInput[],
 * }} InvoiceInput
 */

/**
 * Compute a whole invoice: place of supply, per-line tax, totals and the
 * statutory round-off.
 *
 * @param {InvoiceInput} input
 */
export function computeInvoice(input) {
  if (!input || typeof input !== 'object') throw new GstValidationError('INVOICE_INVALID', 'invoice must be an object');
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new GstValidationError('LINES_REQUIRED', 'invoice requires at least one line');
  }

  const invoiceType = input.invoiceType ?? 'B2B';
  if (!['B2B', 'B2C', 'EXPORT_WP', 'EXPORT_WOP', 'NIL', 'NONGST'].includes(invoiceType)) {
    throw new GstValidationError('INVOICE_TYPE', `unsupported invoiceType ${invoiceType}`);
  }

  const errors = [];
  const warnings = [];

  let supplierState = stateCodeOf(input.supplierState);
  if (!supplierState && input.supplierGstin) {
    const parsed = validateGstin(input.supplierGstin);
    if (parsed.valid) supplierState = parsed.stateCode;
    else errors.push({ code: 'SUPPLIER_GSTIN', message: parsed.errors[0]?.message ?? 'invalid supplier GSTIN' });
  }
  if (!supplierState) {
    throw new GstValidationError('SUPPLIER_STATE', 'supplierState or a valid supplierGstin is required');
  }

  if (input.supplierGstin && !validateGstin(input.supplierGstin).valid) {
    // Already recorded above when it was the source of the state.
    if (!errors.some((error) => error.code === 'SUPPLIER_GSTIN')) {
      errors.push({ code: 'SUPPLIER_GSTIN', message: validateGstin(input.supplierGstin).errors[0]?.message ?? 'invalid supplier GSTIN' });
    }
  }

  let recipientGstin = input.recipientGstin ? String(input.recipientGstin).trim().toUpperCase() : null;
  let recipientState = stateCodeOf(input.recipientState);
  if (recipientGstin) {
    const parsed = validateGstin(recipientGstin);
    if (parsed.valid) {
      recipientState = recipientState ?? parsed.stateCode;
    } else {
      const issue = { code: 'RECIPIENT_GSTIN', message: `recipient GSTIN: ${parsed.errors[0]?.message ?? 'invalid'}` };
      if (invoiceType === 'B2B') errors.push(issue);
      else warnings.push(issue);
    }
  }
  if (invoiceType === 'B2B' && !recipientGstin) {
    errors.push({ code: 'RECIPIENT_GSTIN', message: 'B2B invoices require the recipient GSTIN' });
  }

  const pos = determinePlaceOfSupply({
    supplierState,
    recipientState,
    placeOfSupply:
      input.placeOfSupply ??
      (invoiceType === 'EXPORT_WP' || invoiceType === 'EXPORT_WOP' ? '96' : undefined),
    recipientRegistered: input.recipientRegistered ?? invoiceType === 'B2B',
    goods: input.goods ?? true,
    movement: input.movement ?? true,
    serviceType: input.serviceType ?? 'general',
    propertyState: input.propertyState,
    destinationState: input.destinationState,
  });
  if (!pos.code) {
    throw new GstValidationError('PLACE_OF_SUPPLY', `cannot determine place of supply: ${pos.warnings.join('; ') || 'missing facts'}`);
  }
  warnings.push(...pos.warnings.map((message) => ({ code: 'PLACE_OF_SUPPLY', message })));

  let classification = classifySupply(supplierState, pos.code);
  if (invoiceType === 'EXPORT_WP' || invoiceType === 'EXPORT_WOP') {
    classification = 'inter';
  }

  const lines = input.lines.map((line) =>
    computeLine(
      { ...line, reverseCharge: input.reverseCharge || line.reverseCharge },
      { classification },
    ),
  );

  const taxableValuePaise = sum(lines.map((line) => line.taxableValuePaise));
  const cgstPaise = sum(lines.map((line) => line.cgstPaise));
  const sgstPaise = sum(lines.map((line) => line.sgstPaise));
  const igstPaise = sum(lines.map((line) => line.igstPaise));
  const cessPaise = sum(lines.map((line) => line.cessPaise));
  const totalTaxPaise = cgstPaise + sgstPaise + igstPaise + cessPaise;
  const beforeRoundPaise = taxableValuePaise + totalTaxPaise;
  const roundOffPaise = input.roundOff === false ? 0n : roundToRupee(beforeRoundPaise) - beforeRoundPaise;
  const grandTotalPaise = beforeRoundPaise + roundOffPaise;

  if (classification === 'intra') {
    if (igstPaise !== 0n) errors.push({ code: 'TAX_SPLIT', message: 'intra-state supply cannot carry IGST' });
    if (cgstPaise !== sgstPaise) warnings.push({ code: 'TAX_SPLIT', message: 'CGST and SGST differ by a paise due to line rounding' });
  } else if (cgstPaise !== 0n || sgstPaise !== 0n) {
    errors.push({ code: 'TAX_SPLIT', message: 'inter-state supply cannot carry CGST/SGST' });
  }

  if (invoiceType === 'B2B' && !input.invoiceNumber) {
    warnings.push({ code: 'INVOICE_NUMBER', message: 'invoiceNumber is recommended for GSTR-1' });
  }

  return {
    invoiceNumber: input.invoiceNumber ?? null,
    invoiceDate: input.invoiceDate ?? null,
    invoiceType,
    supplierGstin: input.supplierGstin ?? null,
    supplierState,
    supplierStateName: stateNameOf(supplierState),
    recipientGstin,
    recipientName: input.recipientName ?? null,
    recipientState,
    recipientStateName: recipientState ? stateNameOf(recipientState) : null,
    recipientRegistered: Boolean(input.recipientRegistered ?? invoiceType === 'B2B'),
    placeOfSupply: pos,
    classification,
    reverseCharge: Boolean(input.reverseCharge),
    taxPayableBy: input.reverseCharge ? 'recipient' : 'supplier',
    nilType: invoiceType === 'NIL' ? (input.nilType ?? 'NIL') : null,
    zeroRated: Boolean(input.zeroRated) || invoiceType === 'EXPORT_WP' || invoiceType === 'EXPORT_WOP',
    nonGst: invoiceType === 'NONGST' || Boolean(input.nonGst),
    ecommerceGstin: input.ecommerceGstin ?? null,
    shippingBill: input.shippingBill ?? null,
    lines,
    totals: {
      taxableValuePaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
      cessPaise,
      totalTaxPaise,
      roundOffPaise,
      grandTotalPaise,
      taxableValue: toRupees(taxableValuePaise),
      cgst: toRupees(cgstPaise),
      sgst: toRupees(sgstPaise),
      igst: toRupees(igstPaise),
      cess: toRupees(cessPaise),
      totalTax: toRupees(totalTaxPaise),
      roundOff: toRupees(roundOffPaise),
      grandTotal: toRupees(grandTotalPaise),
    },
    errors,
    warnings,
    valid: errors.length === 0,
  };
}

/**
 * Aggregate lines by rate for the b2cs summary and for sanity checks.
 * @param {ReturnType<typeof computeLine>[]} lines
 */
export function summariseByRate(lines) {
  /** @type {Map<number, { rate: number, taxableValuePaise: bigint, cgstPaise: bigint, sgstPaise: bigint, igstPaise: bigint, cessPaise: bigint }>} */
  const buckets = new Map();
  for (const line of lines) {
    const bucket = buckets.get(line.rate) ?? {
      rate: line.rate,
      taxableValuePaise: 0n,
      cgstPaise: 0n,
      sgstPaise: 0n,
      igstPaise: 0n,
      cessPaise: 0n,
    };
    bucket.taxableValuePaise += line.taxableValuePaise;
    bucket.cgstPaise += line.cgstPaise;
    bucket.sgstPaise += line.sgstPaise;
    bucket.igstPaise += line.igstPaise;
    bucket.cessPaise += line.cessPaise;
    buckets.set(line.rate, bucket);
  }
  return [...buckets.values()].sort((a, b) => a.rate - b.rate);
}
