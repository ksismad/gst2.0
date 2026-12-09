/**
 * Client / party master.
 *
 * A GSTIN carries its state and PAN, but the legal name, trade name and
 * address are not derivable from it offline. This module validates the
 * GSTIN-derived facts and the contact fields you supply, and keeps the
 * unknowns explicit instead of inventing values.
 */

import { normalizeGstin, validateGstin } from './gstin.js';

function text(value, max = 200) {
  const trimmed = String(value ?? '').trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
}

/**
 * @param {{
 *   gstin: string,
 *   legalName?: string,
 *   tradeName?: string,
 *   address1?: string,
 *   address2?: string,
 *   location?: string,
 *   pincode?: string,
 *   email?: string,
 *   phone?: string,
 *   registrationType?: string,
 *   notes?: string,
 * }} input
 */
export function buildParty(input = {}) {
  const check = validateGstin(input.gstin ?? '');
  const errors = [...check.errors];
  const warnings = [];

  const pincode = text(input.pincode, 6);
  if (pincode && !/^\d{6}$/.test(pincode)) {
    errors.push({ code: 'PINCODE', message: 'pincode must be six digits' });
  }
  const email = text(input.email, 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push({ code: 'EMAIL', message: 'email does not look valid' });
  }
  const phone = text(input.phone, 20);
  if (phone && !/^[+0-9][0-9 ()-]{5,19}$/.test(phone)) {
    errors.push({ code: 'PHONE', message: 'phone must contain only digits, spaces, +, - or parentheses' });
  }

  const legalName = text(input.legalName);
  if (!legalName) warnings.push({ code: 'LEGAL_NAME_MISSING', message: 'legal name is not set; add it from the taxpayer certificate' });

  return {
    valid: errors.length === 0,
    party: {
      id: check.gstin ?? normalizeGstin(input.gstin),
      gstin: check.gstin ?? normalizeGstin(input.gstin),
      legalName,
      tradeName: text(input.tradeName),
      address1: text(input.address1),
      address2: text(input.address2),
      location: text(input.location),
      pincode,
      stateCode: check.stateCode,
      stateName: check.stateName,
      pan: check.pan,
      entityType: check.panEntityType,
      registrationSuffix: check.registrationSuffix,
      email,
      phone,
      registrationType: text(input.registrationType, 40) ?? 'regular',
      notes: text(input.notes, 1000),
    },
    errors,
    warnings,
  };
}

/**
 * Parse a client-master CSV: one row per party.
 * Required header: gstin. Other columns are matched by alias.
 *
 * @param {import('./csv.js').parseCsv extends Function ? any : any} rows
 */
export function partiesFromRows(rows) {
  const aliases = {
    gstin: 'gstin',
    gstno: 'gstin',
    gstnumber: 'gstin',
    legalname: 'legalName',
    name: 'legalName',
    tradename: 'tradeName',
    address1: 'address1',
    address: 'address1',
    address2: 'address2',
    city: 'location',
    location: 'location',
    pincode: 'pincode',
    pin: 'pincode',
    email: 'email',
    phone: 'phone',
    mobile: 'phone',
    registrationtype: 'registrationType',
    notes: 'notes',
  };
  const normalize = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const parties = [];
  const errors = [];
  if (rows.length < 2) {
    return { parties, errors: [{ row: 0, code: 'EMPTY', message: 'CSV needs a header row and at least one data row' }] };
  }
  const headers = rows[0].map((header) => aliases[normalize(header)] ?? null);
  if (!headers.includes('gstin')) {
    return { parties, errors: [{ row: 1, code: 'HEADER', message: 'missing required gstin column' }] };
  }
  for (let index = 1; index < rows.length; index += 1) {
    const record = {};
    headers.forEach((field, column) => {
      if (field) record[field] = rows[index][column] ?? '';
    });
    const result = buildParty(record);
    if (!result.valid) {
      errors.push({ row: index + 1, code: 'PARTY', message: result.errors[0]?.message ?? 'invalid party', details: result.errors });
      continue;
    }
    parties.push(result.party);
  }
  return { parties, errors };
}
