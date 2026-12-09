/**
 * Indian business identifiers used by the client master and invoices.
 *
 * These are format and structure checks, not registry lookups. A PAN that
 * passes here is shaped like a PAN; it has not been matched against the Income
 * Tax Department. An IFSC that passes has the RBI structure; the bank name is
 * only a prefix hint from a small public list, not a branch directory.
 */

import { PAN_ENTITY_TYPES } from './gstin.js';

const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const HSN_LENGTHS = new Set([2, 4, 6, 8]);

/** IFSC prefixes from public bank codes; not exhaustive and not a branch list. */
export const IFSC_BANKS = Object.freeze({
  SBIN: 'State Bank of India',
  HDFC: 'HDFC Bank',
  ICIC: 'ICICI Bank',
  UTIB: 'Axis Bank',
  KKBK: 'Kotak Mahindra Bank',
  PUNB: 'Punjab National Bank',
  BARB: 'Bank of Baroda',
  CNRB: 'Canara Bank',
  UBIN: 'Union Bank of India',
  BKID: 'Bank of India',
  IOBA: 'Indian Overseas Bank',
  IDIB: 'Indian Bank',
  MAHB: 'Bank of Maharashtra',
  CBIN: 'Central Bank of India',
  UCBA: 'UCO Bank',
  PSIB: 'Punjab & Sind Bank',
  YESB: 'Yes Bank',
  INDB: 'IndusInd Bank',
  IDFB: 'IDFC First Bank',
  FDRL: 'Federal Bank',
});

/**
 * Validate a PAN's structure and read its entity code.
 * @param {unknown} value
 */
export function validatePan(value) {
  const input = String(value ?? '');
  const pan = input.trim().toUpperCase();
  const errors = [];
  if (pan.length !== 10) {
    errors.push({ code: 'LENGTH', message: `PAN must be 10 characters, got ${pan.length}` });
  } else if (!PAN_PATTERN.test(pan)) {
    errors.push({ code: 'FORMAT', message: 'PAN must match AAAAA9999A' });
  }
  return {
    input,
    normalized: pan,
    valid: errors.length === 0,
    pan: errors.length === 0 ? pan : null,
    entityType: errors.length === 0 ? PAN_ENTITY_TYPES[pan[3]] ?? null : null,
    errors,
  };
}

/**
 * Validate an IFSC and read its bank and branch segments.
 * @param {unknown} value
 */
export function validateIfsc(value) {
  const input = String(value ?? '');
  const ifsc = input.trim().toUpperCase();
  const errors = [];
  if (ifsc.length !== 11) {
    errors.push({ code: 'LENGTH', message: `IFSC must be 11 characters, got ${ifsc.length}` });
  } else if (!IFSC_PATTERN.test(ifsc)) {
    errors.push({ code: 'FORMAT', message: 'IFSC must be four letters, 0, then six letters or digits' });
  }
  const bankCode = ifsc.slice(0, 4);
  return {
    input,
    normalized: ifsc,
    valid: errors.length === 0,
    ifsc: errors.length === 0 ? ifsc : null,
    bankCode,
    bankName: IFSC_BANKS[bankCode] ?? null,
    branchCode: ifsc.slice(5),
    errors,
  };
}

/**
 * Validate an HSN (goods) or SAC (services) code by length and digits.
 * A valid shape does not establish that the code exists in the current tariff.
 * @param {unknown} value
 * @param {{ service?: boolean }} [options]
 */
export function validateHsn(value, options = {}) {
  const input = String(value ?? '');
  const code = input.replace(/\s/g, '');
  const errors = [];
  if (!/^\d+$/.test(code)) {
    errors.push({ code: 'DIGITS', message: 'HSN/SAC must contain digits only' });
  } else if (!HSN_LENGTHS.has(code.length)) {
    errors.push({
      code: 'LENGTH',
      message: `HSN/SAC must be 2, 4, 6 or 8 digits, got ${code.length}`,
    });
  }
  const level =
    code.length === 2
      ? 'chapter'
      : code.length === 4
        ? 'heading'
        : code.length === 6
          ? 'subheading'
          : code.length === 8
            ? 'tariff'
            : null;
  return {
    input,
    code: errors.length === 0 ? code : null,
    valid: errors.length === 0,
    level,
    service: Boolean(options.service ?? String(code).startsWith('99')),
    errors,
  };
}
