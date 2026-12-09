/**
 * GSTIN parsing and validation.
 *
 * A GSTIN is 15 characters:
 *   2  state code
 *   10 PAN (5 letters, 4 digits, 1 letter)
 *   1  registration suffix for the same PAN (1-9, A-Z)
 *   1  literal "Z" (default check character position)
 *   1  check digit, base-36, computed over the first 14 characters
 *
 * The checksum algorithm is the publicly documented GSTN scheme:
 * map each character to 0-35, multiply alternately by 1 and 2 starting at
 * position 1, add floor(product/36) + product%36, and take (36 - sum%36)%36.
 */

import { stateOf } from './states.js';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** PAN 4th character, per Income Tax Department entity coding. */
export const PAN_ENTITY_TYPES = Object.freeze({
  A: 'Association of persons',
  B: 'Body of individuals',
  C: 'Company',
  F: 'Partnership firm / LLP',
  G: 'Government',
  H: 'Hindu undivided family',
  J: 'Artificial juridical person',
  L: 'Local authority',
  P: 'Individual',
  T: 'Trust',
});

/**
 * @typedef {{ code: string, message: string }} GstinIssue
 * @typedef {{
 *   input: string,
 *   normalized: string,
 *   valid: boolean,
 *   gstin: string | null,
 *   stateCode: string | null,
 *   stateName: string | null,
 *   pan: string | null,
 *   panEntityType: string | null,
 *   registrationSuffix: string | null,
 *   checkDigit: string | null,
 *   checksumOk: boolean,
 *   errors: GstinIssue[],
 *   warnings: GstinIssue[],
 * }} GstinResult
 */

/** @param {string} value */
export function normalizeGstin(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
}

/**
 * Check digit for the first 14 characters of a GSTIN.
 * @param {string} first14
 * @returns {string}
 */
export function gstinCheckDigit(first14) {
  const text = normalizeGstin(first14);
  if (text.length !== 14) {
    throw new RangeError(`expected 14 characters, got ${text.length}`);
  }
  let total = 0;
  for (let index = 0; index < 14; index += 1) {
    const value = ALPHABET.indexOf(text[index]);
    if (value === -1) throw new TypeError(`invalid GSTIN character ${JSON.stringify(text[index])} at index ${index}`);
    const factor = index % 2 === 0 ? 1 : 2;
    const product = value * factor;
    total += Math.floor(product / 36) + (product % 36);
  }
  return ALPHABET[(36 - (total % 36)) % 36];
}

/**
 * Build a syntactically valid GSTIN, including the checksum.
 * Intended for tests and sandbox data, not for inventing real registrations.
 *
 * @param {string | number} stateCode
 * @param {string} pan
 * @param {string} [suffix="1"]
 */
export function generateGstin(stateCode, pan, suffix = '1') {
  const state = String(stateCode).padStart(2, '0');
  const panText = normalizeGstin(pan);
  const suffixText = String(suffix).toUpperCase();
  if (!/^\d{2}$/.test(state)) throw new TypeError('stateCode must be two digits');
  if (!PAN_PATTERN.test(panText)) throw new TypeError('pan must match AAAAA9999A');
  if (!/^[1-9A-Z]$/.test(suffixText)) throw new TypeError('suffix must be 1-9 or A-Z');
  const base = `${state}${panText}${suffixText}Z`;
  return `${base}${gstinCheckDigit(base)}`;
}

/**
 * Validate a GSTIN and return both the verdict and the parsed facts.
 * @param {string} value
 * @returns {GstinResult}
 */
export function validateGstin(value) {
  const input = String(value ?? '');
  const gstin = normalizeGstin(input);
  /** @type {GstinIssue[]} */
  const errors = [];
  /** @type {GstinIssue[]} */
  const warnings = [];

  const result = {
    input,
    normalized: gstin,
    valid: false,
    gstin: null,
    stateCode: null,
    stateName: null,
    pan: null,
    panEntityType: null,
    registrationSuffix: null,
    checkDigit: null,
    checksumOk: false,
    errors,
    warnings,
  };

  if (gstin.length !== 15) {
    errors.push({ code: 'LENGTH', message: `GSTIN must be 15 characters, got ${gstin.length}` });
    return result;
  }
  if (!GSTIN_PATTERN.test(gstin)) {
    errors.push({ code: 'FORMAT', message: 'GSTIN does not match the 2+10+1+Z+1 structure' });
    return result;
  }

  result.gstin = gstin;
  result.stateCode = gstin.slice(0, 2);
  result.pan = gstin.slice(2, 12);
  result.registrationSuffix = gstin.slice(12, 13);
  result.checkDigit = gstin.slice(14, 15);
  result.panEntityType = PAN_ENTITY_TYPES[result.pan[3]] ?? null;

  const state = stateOf(result.stateCode);
  if (!state) {
    errors.push({ code: 'STATE_CODE', message: `unknown GST state code ${result.stateCode}` });
  } else {
    result.stateName = state.name;
    if (state.code === '25') warnings.push({ code: 'LEGACY_STATE', message: 'state code 25 is legacy; new registrations use 26' });
  }

  const expected = gstinCheckDigit(gstin.slice(0, 14));
  result.checksumOk = expected === result.checkDigit;
  if (!result.checksumOk) {
    errors.push({
      code: 'CHECKSUM',
      message: `check digit should be ${expected} for the first 14 characters`,
    });
  }

  result.valid = errors.length === 0;
  return result;
}

/**
 * True when a value is a structurally valid, checksum-correct GSTIN.
 * @param {string} value
 */
export function isValidGstin(value) {
  return validateGstin(value).valid;
}
