/**
 * Shared helpers for GST return documents: periods, dates and due dates.
 *
 * Due dates here are the general monthly/QRMP scheme dates. They are not
 * extended-date notifications; always confirm the current date on the portal
 * or in the latest GST Council press release before relying on them.
 */

import { createHash } from 'node:crypto';

export const GST_SCHEMA_VERSION = 'GST3.2.0';

/** @param {string} text */
export function stableStringify(text) {
  return JSON.stringify(sortValue(text));
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) sorted[key] = sortValue(value[key]);
    }
    return sorted;
  }
  return value;
}

/** @param {unknown} value */
export function sha256(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : stableStringify(value)).digest('hex');
}

/**
 * JSON-safe copy: BigInt paise become decimal strings. The HTTP API and CLI
 * already do this; use it in your own code before JSON.stringify.
 * @param {unknown} value
 * @returns {unknown}
 */
export function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item)));
}

/**
 * @param {string | number} fp MMYYYY
 * @returns {{ fp: string, month: number, year: number, start: Date, end: Date }}
 */
export function parseFp(fp) {
  const text = String(fp ?? '').trim();
  const match = /^(\d{2})(\d{4})$/.exec(text);
  if (!match) throw new TypeError(`fp must be MMYYYY, got ${JSON.stringify(fp)}`);
  const month = Number(match[1]);
  const year = Number(match[2]);
  if (month < 1 || month > 12) throw new RangeError(`fp month must be 01-12, got ${match[1]}`);
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
  return { fp: text, month, year, start, end };
}

/** @param {Date} date */
export function fpOf(date) {
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${month}${date.getUTCFullYear()}`;
}

/**
 * Normalise a date to ISO YYYY-MM-DD. Accepts Date, ISO date-time, YYYY-MM-DD
 * and DD-MM-YYYY, because invoices and portal exports use both.
 * @param {string | Date} value
 */
export function toIsoDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError('invalid Date');
    return value.toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  let match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text);
  if (match) return `${match[3]}-${match[2]}-${match[1]}`;
  throw new TypeError(`expected a date, got ${JSON.stringify(value)}`);
}

/** GST portal convention for invoice dates in return JSON: DD-MM-YYYY. */
export function gstrDate(value) {
  const iso = toIsoDate(value);
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
}

/** NIC e-invoice convention for DocDtls.Dt: DD/MM/YYYY. */
export function einvoiceDate(value) {
  const iso = toIsoDate(value);
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** @param {string | Date} value @param {string} fp */
export function isDateInPeriod(value, fp) {
  const { start, end } = parseFp(fp);
  const date = new Date(`${toIsoDate(value)}T00:00:00.000Z`);
  return date >= start && date <= end;
}

/** Financial year label for a date, e.g. 2026-05-01 -> "2026-27". */
export function financialYearOf(value) {
  const date = value instanceof Date ? value : new Date(`${toIsoDate(value)}T00:00:00Z`);
  const year = date.getUTCFullYear();
  const startYear = date.getUTCMonth() >= 3 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function addMonths(month, year, delta) {
  const index = year * 12 + (month - 1) + delta;
  return { month: (index % 12) + 1, year: Math.floor(index / 12) };
}

function isoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Statutory due date (yyyy-mm-dd) for a return.
 *
 * Monthly scheme dates are 11th (GSTR-1) and 20th/22nd/24th (GSTR-3B by
 * turnover). QRMP dates fall after the quarter. CMP-08 is quarterly. These are
 * the general scheme dates, not extension notifications.
 *
 * @param {'GSTR1' | 'GSTR3B' | 'CMP08'} kind
 * @param {string | number} fp MMYYYY (for QRMP/CMP-08, the quarter-end month)
 * @param {{ aggregateTurnover?: number, qrmp?: boolean }} [options] turnover in rupees
 */
export function dueDate(kind, fp, options = {}) {
  const { month, year } = parseFp(fp);
  const turnover = options.aggregateTurnover ?? 0;
  const qrmp = options.qrmp ?? false;
  const periodEndMonth = qrmp || kind === 'CMP08' ? Math.ceil(month / 3) * 3 : month;
  const next = addMonths(periodEndMonth, year, 1);

  switch (kind) {
    case 'GSTR1':
      return isoDate(next.year, next.month, qrmp ? 13 : 11);
    case 'GSTR3B': {
      if (qrmp) return isoDate(next.year, next.month, turnover > 5_00_00_000 ? 24 : 22);
      if (turnover <= 5_00_00_000) return isoDate(next.year, next.month, 20);
      if (turnover <= 20_00_00_000) return isoDate(next.year, next.month, 22);
      return isoDate(next.year, next.month, 24);
    }
    case 'CMP08':
      return isoDate(next.year, next.month, 18);
    default:
      throw new TypeError(`unknown return kind ${kind}`);
  }
}
