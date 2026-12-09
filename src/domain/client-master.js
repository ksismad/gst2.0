/**
 * Client master for a GST practice.
 *
 * A client is more than a GSTIN row: it carries the registration profile, the
 * people and places the practice deals with, the filing scheme, and the
 * records that prove the profile was checked. The model keeps unknowns
 * explicit and never derives legal name, address or turnover from a GSTIN.
 *
 * Storage is the caller's choice. The workbench keeps this in browser storage
 * and can import/export it; a server deployment can persist the same shape.
 */

import { validateGstin } from './gstin.js';
import { validateIfsc, validatePan } from './india.js';
import { dueDate } from '../documents/common.js';

export const CLIENT_STATUSES = Object.freeze(['active', 'suspended', 'cancelled', 'provisional']);
export const CONSTITUTIONS = Object.freeze([
  'proprietorship',
  'partnership',
  'llp',
  'private_limited',
  'public_limited',
  'huf',
  'trust',
  'society',
  'government',
  'other',
]);
export const SCHEMES = Object.freeze(['regular', 'composition', 'isd', 'non_resident', 'oidar', 'uin', 'tds', 'tcs']);
export const FILING_FREQUENCIES = Object.freeze(['monthly', 'quarterly', 'annual']);
export const ADDRESS_TYPES = Object.freeze(['principal', 'additional', 'billing', 'shipping']);

const CURRENT_FY = () => {
  const now = new Date();
  const year = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
};

function text(value, max = 240) {
  const trimmed = String(value ?? '').trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'y', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function money(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const parsed = Number(String(value).replace(/[₹,\s]/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : null;
}

function isoDate(value) {
  if (!value) return null;
  const parsed = new Date(String(value).trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function normaliseEnum(value, allowed, fallback) {
  const candidate = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return allowed.includes(candidate) ? candidate : fallback;
}

function contactList(input) {
  const rows = Array.isArray(input) ? input : input ? [input] : [];
  return rows
    .map((entry) => ({
      name: text(entry?.name, 120),
      designation: text(entry?.designation, 80),
      email: text(entry?.email, 254),
      phone: text(entry?.phone, 20),
      primary: Boolean(entry?.primary),
    }))
    .filter((entry) => entry.name || entry.email || entry.phone);
}

function addressList(input, stateCode) {
  const rows = Array.isArray(input) ? input : input ? [input] : [];
  return rows
    .map((entry) => ({
      type: normaliseEnum(entry?.type ?? 'principal', ADDRESS_TYPES, 'principal'),
      label: text(entry?.label, 80),
      line1: text(entry?.line1 ?? entry?.address1, 180),
      line2: text(entry?.line2 ?? entry?.address2, 180),
      city: text(entry?.city ?? entry?.location, 120),
      stateCode: text(entry?.stateCode, 2) ?? stateCode ?? null,
      pincode: text(entry?.pincode, 6),
      country: text(entry?.country, 2) ?? 'IN',
    }))
    .filter((entry) => entry.line1 || entry.city || entry.pincode);
}

function bankList(input) {
  const rows = Array.isArray(input) ? input : input ? [input] : [];
  return rows
    .map((entry) => {
      const number = text(entry?.accountNumber, 40);
      const ifsc = text(entry?.ifsc, 11);
      return {
        bankName: text(entry?.bankName, 120),
        accountNumber: number,
        accountNumberMasked: number ? `••••${number.slice(-4)}` : null,
        ifsc: ifsc ? ifsc.toUpperCase() : null,
        branch: text(entry?.branch, 120),
        primary: Boolean(entry?.primary),
      };
    })
    .filter((entry) => entry.bankName || entry.accountNumber || entry.ifsc);
}

function signatoryList(input) {
  const rows = Array.isArray(input) ? input : input ? [input] : [];
  return rows
    .map((entry) => ({
      name: text(entry?.name, 120),
      designation: text(entry?.designation, 80),
      pan: text(entry?.pan, 10)?.toUpperCase() ?? null,
      din: text(entry?.din, 8),
      email: text(entry?.email, 254),
    }))
    .filter((entry) => entry.name);
}

/**
 * Validate and normalise one client record.
 *
 * @param {any} input
 */
export function buildClient(input = {}) {
  const check = validateGstin(input.gstin ?? input.GSTIN ?? '');
  const errors = [...check.errors];
  const warnings = [];

  const declaredPan = text(input.pan, 10)?.toUpperCase() ?? null;
  const panCheck = validatePan(declaredPan ?? check.pan ?? '');
  if (declaredPan && check.pan && declaredPan !== check.pan) {
    errors.push({
      code: 'PAN_MISMATCH',
      message: `declared PAN ${declaredPan} does not match the PAN inside GSTIN ${check.pan}`,
    });
  } else if (declaredPan && !panCheck.valid) {
    errors.push({
      code: 'PAN',
      message: `declared PAN ${declaredPan} is not shaped like a PAN`,
    });
  }

  const status = normaliseEnum(input.status ?? 'active', CLIENT_STATUSES, 'active');
  const scheme = normaliseEnum(input.scheme, SCHEMES, 'regular');
  const constitution = normaliseEnum(input.constitution, CONSTITUTIONS, 'other');
  const filingFrequency = normaliseEnum(input.filingFrequency, FILING_FREQUENCIES, scheme === 'composition' ? 'annual' : 'monthly');
  const qrmp = bool(input.qrmp, false);
  const aggregateTurnover = money(input.aggregateTurnover ?? input.turnover);
  const eInvoice = bool(input.eInvoice, aggregateTurnover === null ? false : aggregateTurnover >= 5_00_00_000);
  const eWayBill = bool(input.eWayBill, true);

  const legalName = text(input.legalName ?? input.name);
  if (!legalName) warnings.push({ code: 'LEGAL_NAME_MISSING', message: 'legal name is not set; copy it from the registration certificate' });
  const registrationDate = isoDate(input.registrationDate);
  if (input.registrationDate && !registrationDate) errors.push({ code: 'REGISTRATION_DATE', message: 'registrationDate is not a valid date' });
  if (registrationDate && registrationDate > new Date().toISOString().slice(0, 10)) {
    warnings.push({ code: 'REGISTRATION_DATE_FUTURE', message: 'registration date is in the future' });
  }
  const cancellationDate = isoDate(input.cancellationDate);
  if (status === 'cancelled' && !cancellationDate) {
    warnings.push({ code: 'CANCELLATION_DATE_MISSING', message: 'cancelled registration has no cancellation date' });
  }

  const contacts = contactList(input.contacts);
  for (const contact of contacts) {
    if (contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
      errors.push({ code: 'CONTACT_EMAIL', message: `contact email ${contact.email} does not look valid` });
    }
  }
  const addresses = addressList(input.addresses ?? { line1: input.address1, city: input.location, pincode: input.pincode }, check.stateCode);
  for (const address of addresses) {
    if (address.pincode && !/^\d{6}$/.test(address.pincode)) {
      errors.push({ code: 'PINCODE', message: 'pincode must be six digits' });
    }
  }
  if (addresses.length === 0) warnings.push({ code: 'ADDRESS_MISSING', message: 'add the principal place of business' });
  if (!addresses.some((address) => address.type === 'principal')) {
    if (addresses[0]) addresses[0].type = 'principal';
    else warnings.push({ code: 'PRINCIPAL_ADDRESS_MISSING', message: 'no principal place of business is recorded' });
  }

  const primaryContact =
    contacts.find((contact) => contact.primary) ??
    contacts.find((contact) => contact.email || contact.phone) ??
    contacts[0] ??
    null;
  if (primaryContact && !primaryContact.primary) primaryContact.primary = true;

  const bankAccounts = bankList(input.bankAccounts ?? input.bank);
  for (const bank of bankAccounts) {
    if (bank.ifsc && !validateIfsc(bank.ifsc).valid) {
      errors.push({
        code: 'IFSC',
        message: `bank IFSC ${bank.ifsc} must be four letters, 0, then six letters or digits`,
      });
    }
    if (bank.accountNumber && !bank.ifsc) {
      warnings.push({
        code: 'BANK_IFSC_MISSING',
        message: `bank account ending ${bank.accountNumber.slice(-4) || '----'} has no IFSC`,
      });
    }
  }

  const signatories = signatoryList(input.signatories ?? input.signatory);
  for (const signatory of signatories) {
    if (signatory.pan && !validatePan(signatory.pan).valid) {
      errors.push({
        code: 'SIGNATORY_PAN',
        message: `signatory PAN ${signatory.pan} is not shaped like a PAN`,
      });
    }
  }

  if (scheme === 'composition' && aggregateTurnover !== null) {
    const limit = 1_50_00_000;
    if (aggregateTurnover > limit) {
      warnings.push({
        code: 'COMPOSITION_LIMIT',
        message: `declared turnover exceeds the general ₹${(limit / 1_00_000).toFixed(0)} lakh composition limit; confirm eligibility for services or special states`,
      });
    }
  }
  if (qrmp && aggregateTurnover !== null && aggregateTurnover > 5_00_00_000) {
    warnings.push({ code: 'QRMP_TURNOVER', message: 'QRMP is for aggregate turnover up to ₹5 crore' });
  }
  if (aggregateTurnover !== null && aggregateTurnover >= 5_00_00_000 && !eInvoice) {
    warnings.push({ code: 'EINVOICE_THRESHOLD', message: 'e-invoicing generally applies from ₹5 crore aggregate turnover; check the current notification' });
  }

  const now = new Date().toISOString();
  return {
    valid: errors.length === 0,
    client: {
      id: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      legalName,
      tradeName: text(input.tradeName),
      pan: check.pan ?? panCheck.pan ?? null,
      entityType: check.panEntityType ?? null,
      constitution,
      stateCode: check.stateCode ?? null,
      stateName: check.stateName ?? null,
      status,
      registrationDate,
      cancellationDate,
      scheme,
      filingFrequency,
      qrmp,
      eInvoice,
      eWayBill,
      aggregateTurnover,
      turnoverYear: text(input.turnoverYear, 7) ?? CURRENT_FY(),
      contacts,
      addresses,
      bankAccounts,
      signatories,
      tags: [...new Set((Array.isArray(input.tags) ? input.tags : String(input.tags ?? '').split(',')).map((tag) => text(tag, 40)).filter(Boolean))],
      notes: text(input.notes, 4000),
      source: text(input.source, 20) ?? 'manual',
      createdAt: isoDate(input.createdAt) ? `${isoDate(input.createdAt)}T00:00:00.000Z` : now,
      updatedAt: now,
    },
    errors,
    warnings,
  };
}

/**
 * Merge an incoming record into the stored one, preserving local edits that
 * the incoming row did not carry. GSTIN is the identity.
 * @param {any} existing
 * @param {any} incoming
 */
export function mergeClient(existing, incoming) {
  const merged = { ...existing, ...incoming };
  if (existing?.createdAt) merged.createdAt = existing.createdAt;
  for (const key of ['contacts', 'addresses', 'bankAccounts', 'signatories', 'tags']) {
    const before = Array.isArray(existing?.[key]) ? existing[key] : [];
    const after = Array.isArray(incoming?.[key]) ? incoming[key] : [];
    if (after.length === 0 && before.length > 0) merged[key] = before;
  }
  merged.updatedAt = new Date().toISOString();
  return merged;
}

/** Fields that make a client usable for filing work. */
export const COMPLETENESS_FIELDS = Object.freeze([
  { key: 'legalName', label: 'Legal name', weight: 15 },
  { key: 'constitution', label: 'Constitution', weight: 10 },
  { key: 'registrationDate', label: 'Registration date', weight: 10 },
  { key: 'addresses', label: 'Principal address', weight: 15, test: (value) => Array.isArray(value) && value.some((item) => item.type === 'principal' && item.line1) },
  { key: 'contacts', label: 'Contact person', weight: 15, test: (value) => Array.isArray(value) && value.some((item) => item.email || item.phone) },
  { key: 'aggregateTurnover', label: 'Turnover', weight: 10 },
  { key: 'bankAccounts', label: 'Bank account', weight: 10, test: (value) => Array.isArray(value) && value.length > 0 },
  { key: 'signatories', label: 'Authorised signatory', weight: 10, test: (value) => Array.isArray(value) && value.length > 0 },
  { key: 'scheme', label: 'Filing scheme', weight: 5 },
]);

/** @param {any} client */
export function clientCompleteness(client = {}) {
  const missing = [];
  let score = 0;
  for (const field of COMPLETENESS_FIELDS) {
    const value = client[field.key];
    const present = field.test ? field.test(value) : value !== undefined && value !== null && value !== '';
    if (present) score += field.weight;
    else missing.push(field.label);
  }
  return { score: Math.min(100, score), missing, complete: missing.length === 0 };
}

/**
 * Upcoming statutory dates for one client.
 * @param {any} client
 * @param {{ from?: string, days?: number }} [options]
 */
export function clientDueDates(client = {}, options = {}) {
  const from = options.from ? new Date(`${options.from}T00:00:00Z`) : new Date();
  const days = options.days ?? 120;
  const horizon = new Date(from.getTime() + days * 86_400_000);
  const dates = [];
  const add = (kind, fp, extra = {}) => {
    let value;
    try {
      value = extra.date ?? dueDate(kind, fp, { aggregateTurnover: client.aggregateTurnover ?? 0, qrmp: Boolean(client.qrmp) });
    } catch {
      return;
    }
    const date = new Date(`${value}T00:00:00Z`);
    if (date >= from && date <= horizon) dates.push({ kind, period: fp, dueDate: value, ...extra });
  };

  const months = [];
  for (let index = 0; index < 4; index += 1) {
    const date = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + index, 1));
    months.push(`${String(date.getUTCMonth() + 1).padStart(2, '0')}${date.getUTCFullYear()}`);
  }
  const scheme = client.scheme ?? 'regular';
  if (scheme === 'composition') {
    for (const month of months) add('CMP08', month);
    const fy = CURRENT_FY();
    dates.push({ kind: 'GSTR4', period: fy, dueDate: `${Number(fy.slice(0, 4)) + 1}-04-30`, label: 'Composition annual return' });
  } else if (scheme === 'regular') {
    for (const month of months) {
      if (client.qrmp) {
        // IFF covers the first two months and is due on the 13th of the next
        // month; the quarter-end month carries the quarterly GSTR-1 and 3B.
        const monthNumber = Number(month.slice(0, 2));
        const quarterEnd = monthNumber % 3 === 0;
        if (quarterEnd) {
          add('GSTR1', month, { label: 'Quarterly GSTR-1' });
          add('GSTR3B', month, { label: 'Quarterly GSTR-3B' });
        } else {
          const next = new Date(Date.UTC(Number(month.slice(2)), monthNumber, 13));
          add('GSTR1', month, { label: 'IFF (B2B only)', date: next.toISOString().slice(0, 10) });
        }
      } else {
        add('GSTR1', month);
        add('GSTR3B', month);
      }
    }
  }
  const fy = CURRENT_FY();
  dates.push({ kind: 'GSTR9', period: fy, dueDate: `${Number(fy.slice(0, 4)) + 1}-12-31`, label: 'Annual return' });

  return dates
    .filter((entry) => {
      const date = new Date(`${entry.dueDate}T00:00:00Z`);
      return date >= from && date <= horizon;
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

/**
 * Dashboard facts across the client book.
 *
 * @param {{
 *   clients: any[],
 *   invoices?: any[],
 *   filings?: Array<{ gstin: string, returnType: string, period: string, status?: string, filedAt?: string, taxPaid?: number }>,
 *   today?: string,
 * }} input
 */
export function clientDashboard(input = {}) {
  const clients = Array.isArray(input.clients) ? input.clients : [];
  const invoices = Array.isArray(input.invoices) ? input.invoices : [];
  const filings = Array.isArray(input.filings) ? input.filings : [];
  const today = input.today ?? new Date().toISOString().slice(0, 10);

  const byStatus = {};
  const byScheme = {};
  const byState = {};
  const stateNames = {};
  for (const client of clients) {
    byStatus[client.status ?? 'active'] = (byStatus[client.status ?? 'active'] ?? 0) + 1;
    byScheme[client.scheme ?? 'regular'] = (byScheme[client.scheme ?? 'regular'] ?? 0) + 1;
    byState[client.stateCode ?? '??'] = (byState[client.stateCode ?? '??'] ?? 0) + 1;
    if (client.stateName) stateNames[client.stateCode] = client.stateName;
  }

  const money = (value) => {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const byClient = new Map();
  for (const invoice of invoices) {
    const gstin = invoice.supplierGstin ?? invoice.gstin;
    if (!gstin) continue;
    const totals = invoice.totals ?? invoice.computation?.totals ?? {};
    const entry = byClient.get(gstin) ?? { count: 0, taxable: 0, tax: 0, total: 0, lastDate: null };
    entry.count += 1;
    entry.taxable += money(totals.taxableValue);
    entry.tax += money(totals.totalTax);
    entry.total += money(totals.grandTotal ?? totals.invoiceValue);
    const date = invoice.invoiceDate ?? null;
    if (date && (!entry.lastDate || String(date) > entry.lastDate)) entry.lastDate = String(date).slice(0, 10);
    byClient.set(gstin, entry);
  }

  const upcoming = [];
  for (const client of clients) {
    for (const due of clientDueDates(client, { from: today, days: 60 })) {
      upcoming.push({
        gstin: client.gstin,
        name: client.legalName ?? client.tradeName ?? client.gstin,
        kind: due.kind,
        period: due.period,
        dueDate: due.dueDate,
        daysLeft: Math.ceil((new Date(`${due.dueDate}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86_400_000),
      });
    }
  }
  upcoming.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const incomplete = clients
    .map((client) => ({ gstin: client.gstin, name: client.legalName ?? client.tradeName ?? client.gstin, ...clientCompleteness(client) }))
    .filter((entry) => !entry.complete)
    .sort((a, b) => a.score - b.score);

  const filingSummary = {};
  for (const filing of filings) {
    const key = `${filing.returnType}:${filing.status ?? 'unknown'}`;
    filingSummary[key] = (filingSummary[key] ?? 0) + 1;
  }

  return {
    asOf: today,
    totals: {
      clients: clients.length,
      active: byStatus.active ?? 0,
      cancelled: byStatus.cancelled ?? 0,
      incomplete: incomplete.length,
      invoiceCount: invoices.length,
      taxableValue: [...byClient.values()].reduce((sum, entry) => sum + entry.taxable, 0),
      tax: [...byClient.values()].reduce((sum, entry) => sum + entry.tax, 0),
    },
    byStatus,
    byScheme,
    byState: Object.entries(byState).map(([code, count]) => ({ code, name: stateNames[code] ?? null, count })),
    clients: clients.map((client) => ({
      gstin: client.gstin,
      name: client.legalName ?? client.tradeName ?? client.gstin,
      status: client.status ?? 'active',
      scheme: client.scheme ?? 'regular',
      stateCode: client.stateCode ?? null,
      completeness: clientCompleteness(client),
      invoices: byClient.get(client.gstin) ?? { count: 0, taxable: 0, tax: 0, total: 0, lastDate: null },
    })),
    upcoming: upcoming.slice(0, 50),
    incomplete,
    filingSummary,
  };
}

/** CSV aliases for the client master import. */
const CLIENT_ALIASES = {
  gstin: 'gstin',
  gstno: 'gstin',
  gstnumber: 'gstin',
  legalname: 'legalName',
  name: 'legalName',
  tradename: 'tradeName',
  pan: 'pan',
  constitution: 'constitution',
  status: 'status',
  scheme: 'scheme',
  filingfrequency: 'filingFrequency',
  frequency: 'filingFrequency',
  qrmp: 'qrmp',
  einvoice: 'eInvoice',
  ewaybill: 'eWayBill',
  turnover: 'aggregateTurnover',
  aggregateturnover: 'aggregateTurnover',
  registrationdate: 'registrationDate',
  cancelleddate: 'cancellationDate',
  cancellationdate: 'cancellationDate',
  address1: 'address1',
  address: 'address1',
  address2: 'address2',
  city: 'location',
  location: 'location',
  statecode: 'stateCode',
  pincode: 'pincode',
  pin: 'pincode',
  email: 'email',
  phone: 'phone',
  contactname: 'contactName',
  notes: 'notes',
  tags: 'tags',
};

const normaliseHeader = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Parse a client-master CSV. Required header: gstin. Unknown columns are
 * ignored. One row per client.
 * @param {string[][]} rows
 */
export function clientsFromRows(rows) {
  const clients = [];
  const errors = [];
  if (!Array.isArray(rows) || rows.length < 2) {
    return { clients, errors: [{ row: 0, code: 'EMPTY', message: 'CSV needs a header row and at least one data row' }] };
  }
  const headers = rows[0].map((header) => CLIENT_ALIASES[normaliseHeader(header)] ?? null);
  if (!headers.includes('gstin')) {
    return { clients, errors: [{ row: 1, code: 'HEADER', message: 'missing required gstin column' }] };
  }
  for (let index = 1; index < rows.length; index += 1) {
    const record = {};
    headers.forEach((field, column) => {
      if (field) record[field] = rows[index][column] ?? '';
    });
    if (record.contactName || record.email || record.phone) {
      record.contacts = [{ name: record.contactName, email: record.email, phone: record.phone, primary: true }];
    }
    const result = buildClient(record);
    if (!result.valid) {
      errors.push({ row: index + 1, code: 'CLIENT', message: result.errors[0]?.message ?? 'invalid client', details: result.errors });
      continue;
    }
    clients.push({ ...result.client, source: 'csv' });
  }
  return { clients, errors };
}

const CSV_COLUMNS = [
  'gstin',
  'legalName',
  'tradeName',
  'pan',
  'constitution',
  'status',
  'scheme',
  'filingFrequency',
  'qrmp',
  'eInvoice',
  'eWayBill',
  'aggregateTurnover',
  'turnoverYear',
  'registrationDate',
  'cancellationDate',
  'address1',
  'address2',
  'city',
  'stateCode',
  'pincode',
  'email',
  'phone',
  'contactName',
  'notes',
  'tags',
];

function csvCell(value) {
  const string = String(value ?? '');
  return /[",\n\r]/.test(string) ? `"${string.replace(/"/g, '""')}"` : string;
}

/** @param {any[]} clients */
export function clientsToCsv(clients = []) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const client of clients) {
    const principal = (client.addresses ?? []).find((address) => address.type === 'principal') ?? client.addresses?.[0] ?? {};
    const contact = (client.contacts ?? []).find((entry) => entry.primary) ?? client.contacts?.[0] ?? {};
    lines.push(
      [
        client.gstin,
        client.legalName,
        client.tradeName,
        client.pan,
        client.constitution,
        client.status,
        client.scheme,
        client.filingFrequency,
        client.qrmp ? 'Y' : 'N',
        client.eInvoice ? 'Y' : 'N',
        client.eWayBill ? 'Y' : 'N',
        client.aggregateTurnover,
        client.turnoverYear,
        client.registrationDate,
        client.cancellationDate,
        principal.line1,
        principal.line2,
        principal.city,
        principal.stateCode,
        principal.pincode,
        contact.email,
        contact.phone,
        contact.name,
        client.notes,
        (client.tags ?? []).join('|'),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
