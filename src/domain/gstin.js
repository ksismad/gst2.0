/**
 * GSTIN parsing and validation.
 *
 * A GSTIN is 15 characters. The ordinary layout is:
 *   2  state code
 *   10 PAN (5 letters, 4 digits, 1 letter) or, for a deductor registered
 *      without a PAN, a TAN (4 letters, 5 digits, 1 letter)
 *   1  registration suffix for the same PAN (1-9, A-Z)
 *   1  registration type: "Z" regular, "D" TDS deductor, "C" TCS collector
 *   1  check digit, base-36, computed over the first 14 characters
 *
 * Two further layouts carry no PAN at all:
 *   9917USA29016OS6  non-resident OIDAR provider, prefixed "99"
 *   2317UNO00001UND  Unique Identity Number held by a UN body or mission
 * Both are four digits, three letters, five digits, two letters and the check
 * digit. The mod-36 check is the same for every layout.
 *
 * The checksum algorithm is the publicly documented GSTN scheme:
 * map each character to 0-35, multiply alternately by 1 and 2 starting at
 * position 1, add floor(product/36) + product%36, and take (36 - sum%36)%36.
 */

import { stateOf } from './states.js';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAN_LAYOUT_PATTERN =
  /^[0-9]{2}(?:[A-Z]{5}[0-9]{4}[A-Z]|[A-Z]{4}[0-9]{5}[A-Z])[1-9A-Z][ZDC][0-9A-Z]$/;
const SPECIAL_LAYOUT_PATTERN = /^[0-9]{4}[A-Z]{3}[0-9]{5}[A-Z]{2}[0-9A-Z]$/;
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const TAN_PATTERN = /^[A-Z]{4}[0-9]{5}[A-Z]$/;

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

/** 14th character: the kind of registration. */
export const REGISTRATION_TYPES = Object.freeze({
  Z: 'regular',
  D: 'tds',
  C: 'tcs',
});

/**
 * @typedef {{ code: string, message: string }} GstinIssue
 * @typedef {'pan' | 'non_resident' | 'uin'} GstinLayout
 * @typedef {{
 *   input: string,
 *   normalized: string,
 *   valid: boolean,
 *   gstin: string | null,
 *   layout: GstinLayout | null,
 *   stateCode: string | null,
 *   stateName: string | null,
 *   identifier: string | null,
 *   identifierType: 'PAN' | 'TAN' | null,
 *   pan: string | null,
 *   tan: string | null,
 *   panEntityType: string | null,
 *   registrationSuffix: string | null,
 *   registrationType: 'regular' | 'tds' | 'tcs' | null,
 *   registrationYear: number | null,
 *   holderCode: string | null,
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
 * Build a syntactically valid ordinary GSTIN, including the checksum.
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
    layout: null,
    stateCode: null,
    stateName: null,
    identifier: null,
    identifierType: null,
    pan: null,
    tan: null,
    panEntityType: null,
    registrationSuffix: null,
    registrationType: null,
    registrationYear: null,
    holderCode: null,
    checkDigit: null,
    checksumOk: false,
    errors,
    warnings,
  };

  if (gstin.length !== 15) {
    errors.push({ code: 'LENGTH', message: `GSTIN must be 15 characters, got ${gstin.length}` });
    return result;
  }

  const ordinary = PAN_LAYOUT_PATTERN.test(gstin);
  const special = !ordinary && SPECIAL_LAYOUT_PATTERN.test(gstin);
  if (!ordinary && !special) {
    errors.push({
      code: 'FORMAT',
      message: 'GSTIN does not match the 2+10+1+type+1, or the 4+3+5+2+1, structure',
    });
    return result;
  }

  result.gstin = gstin;
  result.stateCode = gstin.slice(0, 2);
  result.checkDigit = gstin.slice(14, 15);

  if (ordinary) {
    result.layout = 'pan';
    result.identifier = gstin.slice(2, 12);
    result.identifierType = PAN_PATTERN.test(result.identifier) ? 'PAN' : 'TAN';
    if (result.identifierType === 'PAN') {
      result.pan = result.identifier;
      result.panEntityType = PAN_ENTITY_TYPES[result.pan[3]] ?? null;
    } else if (TAN_PATTERN.test(result.identifier)) {
      result.tan = result.identifier;
    }
    result.registrationSuffix = gstin.slice(12, 13);
    result.registrationType = REGISTRATION_TYPES[gstin.slice(13, 14)] ?? null;

    const state = stateOf(result.stateCode);
    if (!state) {
      errors.push({ code: 'STATE_CODE', message: `unknown GST state code ${result.stateCode}` });
    } else {
      result.stateName = state.name;
      if (state.code === '25') {
        warnings.push({ code: 'LEGACY_STATE', message: 'state code 25 is legacy; new registrations use 26' });
      }
      if (state.code === '28') {
        warnings.push({ code: 'RETIRED_STATE', message: 'state code 28 was retired after the Telangana split; records still carry it' });
      }
    }

    if (result.identifierType === 'TAN') {
      warnings.push({
        code: 'TAN_REGISTRATION',
        message: 'the identifier inside this GSTIN is a TAN, so no PAN or PAN entity type can be read from it',
      });
    }
  } else {
    result.layout = result.stateCode === '99' ? 'non_resident' : 'uin';
    result.registrationYear = 2000 + Number(gstin.slice(2, 4));
    result.holderCode = gstin.slice(4, 7);

    if (result.layout === 'non_resident') {
      // "99" is a country marker, not a state, so there is no state to resolve.
      result.stateName = null;
      warnings.push({
        code: 'NON_RESIDENT',
        message: 'non-resident OIDAR registration; the number carries a country and year, not a state',
      });
    } else {
      const state = stateOf(result.stateCode);
      if (!state) {
        errors.push({ code: 'STATE_CODE', message: `unknown GST state code ${result.stateCode}` });
      } else {
        result.stateName = state.name;
      }
      warnings.push({
        code: 'UIN',
        message: 'Unique Identity Number held by a UN body or diplomatic mission; it carries no PAN',
      });
    }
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
