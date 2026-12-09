/**
 * GSTR-2B reconciliation and IMS action planning.
 *
 * Input is a GSTR-2B JSON downloaded from the portal and your purchase
 * register. Both are normalised to the same facts, matched on supplier GSTIN
 * and invoice number, then compared on date, invoice value and tax.
 *
 * Matching is two-pass, because suppliers type their own invoice numbers into
 * the portal while the buyer's books are entered independently:
 *
 *   1. exact: same GSTIN, same number as written;
 *   2. normalised: the same number once case, separators and leading zeros in
 *      each numeric run are discarded, so `INV/2026/0042`, `inv-2026-42` and
 *      `INV 2026 0042` meet.
 *
 * The normalised pass never runs first: two genuinely different invoices can
 * normalise together. Every emitted row says which pass found it.
 *
 * Credit and debit notes live in their own section of a 2B and are matched
 * separately. They never join the invoice counts or the claimable-ITC figure,
 * because a note reverses or raises credit rather than declaring a supply.
 *
 * The result is a working reconciliation, not a statutory filing. It never
 * silently treats a missing document as matched, and it never invents an ITC
 * claim.
 */

import { computeInvoice } from '../domain/tax-engine.js';
import { validateGstin } from '../domain/gstin.js';

const DEFAULT_TOLERANCE = 1; // rupees

/** Money fields compared field by field. */
export const COMPARED_FIELDS = Object.freeze([
  'taxableValue',
  'cgst',
  'sgst',
  'igst',
  'cess',
  'invoiceValue',
]);

function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function flag(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (['y', 'yes', 'true', '1', 'available'].includes(text)) return true;
  if (['n', 'no', 'false', '0', 'blocked', 'unavailable', 'not available'].includes(text)) return false;
  return fallback;
}

function isoDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  let match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (match) return validIso(match[1], match[2], match[3]) ? `${match[1]}-${match[2]}-${match[3]}` : null;
  match = /^(\d{2})[-/.](\d{2})[-/.](\d{4})$/.exec(text);
  if (match) return validIso(match[3], match[2], match[1]) ? `${match[3]}-${match[2]}-${match[1]}` : null;
  return null;
}

function validIso(year, month, day) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

const DIGIT_RANGES = Object.freeze([
  [0x0966, 0x096f], // Devanagari
  [0x09e6, 0x09ef], // Bengali
  [0x0a66, 0x0a6f], // Gurmukhi
  [0x0ae6, 0x0aef], // Gujarati
  [0x0b66, 0x0b6f], // Odia
  [0x0be6, 0x0bef], // Tamil
  [0x0c66, 0x0c6f], // Telugu
  [0x0ce6, 0x0cef], // Kannada
  [0x0d66, 0x0d6f], // Malayalam
  [0x0de6, 0x0def], // Sinhala
]);

function decimalDigit(character) {
  if (character >= '0' && character <= '9') return character;
  const code = character.codePointAt(0);
  for (const [start, end] of DIGIT_RANGES) {
    if (code >= start && code <= end) return String(code - start);
  }
  return null;
}

function isLetter(character) {
  return /[\p{L}\p{M}]/u.test(character);
}

/**
 * Comparison key for an invoice number: letters and numeric runs only,
 * upper-cased, with leading zeros stripped from every numeric run.
 * Unicode digits count as the digits they are, so a number printed in
 * Devanagari can meet the supplier's ASCII entry.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeInvoiceNumber(value) {
  if (value === undefined || value === null) return '';
  const text = String(value).normalize('NFKC').toUpperCase();
  let out = '';
  let run = '';
  let kind = null;

  const flush = () => {
    if (kind === 'digit') out += run.replace(/^0+(?=\d)/, '');
    else if (kind === 'letter') out += run;
    run = '';
  };

  for (const character of text) {
    const digit = decimalDigit(character);
    const nextKind = digit !== null ? 'digit' : isLetter(character) ? 'letter' : null;
    if (nextKind === null) {
      flush();
      kind = null;
      continue;
    }
    if (kind !== null && kind !== nextKind) flush();
    kind = nextKind;
    run += digit ?? character;
  }
  flush();
  return out;
}

function keyOf(gstin, invoiceNumber) {
  return `${String(gstin ?? '').toUpperCase()}|${String(invoiceNumber ?? '').trim().toUpperCase()}`;
}

function normalizedKeyOf(row) {
  return keyOf(row.supplierGstin, normalizeInvoiceNumber(row.invoiceNumber));
}

function isNote(row) {
  return /^[CD]/.test(String(row?.documentType ?? '').toUpperCase());
}

function normaliseDocumentType(value, fallback = 'R') {
  const text = String(value ?? '').trim().toUpperCase();
  if (text.startsWith('C') || text === 'CREDIT NOTE' || text === 'CDNR') return 'C';
  if (text.startsWith('D') || text === 'DEBIT NOTE' || text === 'CDNRA') return 'D';
  if (text.startsWith('R') || text === 'INVOICE' || text === 'B2B') return 'R';
  return fallback;
}

function sumItems(items, selector) {
  if (!Array.isArray(items)) return 0;
  return items.reduce((total, item) => {
    const detail = item?.itm_det ?? item?.itmDet ?? item;
    return total + number(selector(detail));
  }, 0);
}

function portalRow({ entry, document, note = false, statementPeriod }) {
  const items = document?.itms ?? document?.items ?? [];
  return {
    source: '2B',
    supplierGstin: String(entry?.ctin ?? entry?.supplierGstin ?? '').toUpperCase(),
    supplierName: entry?.trdnm ?? entry?.lgnm ?? null,
    invoiceNumber: String(
      document?.inum ?? document?.invoiceNumber ?? document?.nt_num ?? document?.ntnum ?? '',
    ).trim(),
    invoiceDate: isoDate(
      document?.invdt ??
        document?.invoiceDate ??
        document?.dt ??
        document?.nt_dt ??
        document?.ntdt,
    ),
    invoiceValue: number(document?.val ?? document?.invoiceValue ?? document?.ntval),
    taxableValue: sumItems(items, (item) => item?.txval),
    igst: sumItems(items, (item) => item?.iamt),
    cgst: sumItems(items, (item) => item?.camt),
    sgst: sumItems(items, (item) => item?.samt),
    cess: sumItems(items, (item) => item?.csamt),
    placeOfSupply: document?.pos ?? null,
    reverseCharge: flag(document?.rchrg ?? document?.rev, false),
    documentType: normaliseDocumentType(
      document?.typ ?? document?.ntty ?? document?.nt_typ ?? document?.inv_typ,
      note ? 'C' : 'R',
    ),
    itcAvailable: flag(document?.itcavl, true),
    itcReason: document?.itcreason ?? document?.itcReason ?? null,
    originalInvoiceNumber: String(
      document?.oinum ?? document?.ontnum ?? document?.ont_num ?? '',
    ).trim() || null,
    supplierFilingDate: isoDate(entry?.supfildt),
    supplierFilingPeriod: entry?.supprd ?? null,
    statementPeriod,
  };
}

/**
 * Normalise a portal GSTR-2B document. Supports `{ data: { docdata } }`,
 * `{ docdata }`, `{ data: { b2b } }`, `{ b2b }` and the bare document.
 * @param {any} input
 */
export function normalizeGstr2b(input) {
  const root = input?.data && typeof input.data === 'object' ? input.data : input ?? {};
  const document = root?.docdata && typeof root.docdata === 'object' ? root.docdata : root;
  const statementPeriod = root?.rtnprd ?? document?.rtnprd ?? input?.rtnprd ?? null;
  const rows = [];

  const b2b = Array.isArray(document?.b2b) ? document.b2b : [];
  for (const entry of b2b) {
    for (const invoice of entry?.inv ?? entry?.invoices ?? []) {
      rows.push(portalRow({ entry, document: invoice, statementPeriod }));
    }
  }

  for (const section of ['cdnr', 'cdnra']) {
    const notes = Array.isArray(document?.[section]) ? document[section] : [];
    for (const entry of notes) {
      for (const note of entry?.nt ?? entry?.notes ?? []) {
        rows.push(portalRow({ entry, document: note, note: true, statementPeriod }));
      }
    }
  }

  return rows;
}

/**
 * Normalise a purchase register row. Accepts raw invoices (computed here),
 * already-computed invoices, or tax-column rows from a register import.
 * @param {any} raw
 */
export function normalizePurchase(raw) {
  const invoice = raw && raw.totals ? raw : computeInvoice(raw);
  return {
    source: 'books',
    supplierGstin: String(invoice.supplierGstin ?? '').toUpperCase(),
    supplierName: invoice.supplierName ?? raw?.supplierName ?? null,
    invoiceNumber: String(invoice.invoiceNumber ?? '').trim(),
    invoiceDate: isoDate(invoice.invoiceDate),
    invoiceValue: number(invoice.totals?.grandTotal ?? invoice.invoiceValue),
    taxableValue: number(invoice.totals?.taxableValue ?? invoice.taxableValue),
    igst: number(invoice.totals?.igst ?? invoice.igst),
    cgst: number(invoice.totals?.cgst ?? invoice.cgst),
    sgst: number(invoice.totals?.sgst ?? invoice.sgst),
    cess: number(invoice.totals?.cess ?? invoice.cess),
    placeOfSupply: invoice.placeOfSupply?.code ?? raw?.placeOfSupply?.code ?? raw?.placeOfSupply ?? null,
    reverseCharge: Boolean(invoice.reverseCharge ?? raw?.reverseCharge),
    documentType: normaliseDocumentType(invoice.documentType ?? raw?.documentType, 'R'),
    itcAvailable: raw?.itcAvailable === false ? false : true,
    originalInvoiceNumber: invoice.originalInvoiceNumber ?? null,
    statementPeriod: null,
  };
}

function taxOf(row) {
  return number(row.igst) + number(row.cgst) + number(row.sgst) + number(row.cess);
}

function difference(a, b) {
  return Number((number(a) - number(b)).toFixed(2));
}

function pairRow(status, portal, books, tolerance, matchedOn = null) {
  const fields = portal && books
    ? COMPARED_FIELDS.map((field) => {
        const portalValue = number(portal[field]);
        const bookValue = number(books[field]);
        const delta = difference(portalValue, bookValue);
        return {
          field,
          portal: portalValue,
          books: bookValue,
          delta,
          withinTolerance: Math.abs(delta) <= tolerance,
        };
      })
    : [];

  const portalTax = portal ? taxOf(portal) : 0;
  const bookTax = books ? taxOf(books) : 0;
  const valueDiff = portal && books ? difference(portal.invoiceValue, books.invoiceValue) : null;
  const taxDiff = portal && books ? difference(portalTax, bookTax) : null;
  const dateDiffers = Boolean(portal && books && portal.invoiceDate !== books.invoiceDate);
  const allFieldsAgree = fields.every((field) => field.withinTolerance);

  return {
    status,
    matchedOn,
    documentType: portal?.documentType ?? books?.documentType ?? 'R',
    supplierGstin: portal?.supplierGstin ?? books?.supplierGstin ?? '',
    supplierName: portal?.supplierName ?? books?.supplierName ?? null,
    invoiceNumber: portal?.invoiceNumber ?? books?.invoiceNumber ?? '',
    invoiceDate: portal?.invoiceDate ?? books?.invoiceDate ?? null,
    portal,
    books,
    portalTax,
    bookTax,
    itcAvailable: portal ? portal.itcAvailable !== false : true,
    itcBlocked: Boolean(portal && portal.itcAvailable === false),
    itcReason: portal?.itcReason ?? null,
    differences: {
      invoiceValue: valueDiff,
      tax: taxDiff,
      date: dateDiffers,
      fields,
    },
    withinTolerance: !dateDiffers && allFieldsAgree,
  };
}

function dateGapDays(left, right) {
  if (!left || !right) return null;
  const a = new Date(`${left}T00:00:00Z`);
  const b = new Date(`${right}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  return Math.round(Math.abs(a - b) / 86_400_000);
}

function editDistance(left, right) {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function similarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  return 1 - editDistance(left, right) / Math.max(left.length, right.length);
}

function taxSplit(row) {
  if (!row) return null;
  const igst = number(row.igst);
  const state = number(row.cgst) + number(row.sgst);
  if (igst > 0 && state === 0) return 'IGST';
  if (state > 0 && igst === 0) return 'CGST+SGST';
  if (igst === 0 && state === 0) return 'NIL';
  return 'MIXED';
}

/**
 * Propose probable pairs for rows that did not match. Nothing here is claimed
 * as a match: a suggestion names both documents, the score and every tolerated
 * difference, and the caller decides. A pair is suggested only when it is the
 * best candidate on both sides and the money, date and number are plausible.
 */
function suggestPairs(rows, tolerance) {
  const unmatchedBooks = rows.filter((row) => row.status === 'MISSING_IN_2B');
  const unmatchedPortal = rows.filter((row) => row.status === 'MISSING_IN_BOOKS');
  if (unmatchedBooks.length === 0 || unmatchedPortal.length === 0) return [];

  const portalBySupplier = groupBy(unmatchedPortal, (row) => row.supplierGstin);
  const candidates = [];

  for (const bookRow of unmatchedBooks) {
    const book = bookRow.books;
    if (!book) continue;
    const bookTax = taxOf(book);
    for (const portalRow of portalBySupplier.get(bookRow.supplierGstin) ?? []) {
      const portal = portalRow.portal;
      if (!portal) continue;
      const portalTax = taxOf(portal);
      const gap = dateGapDays(book.invoiceDate, portal.invoiceDate);
      if (gap === null || gap > 10) continue;

      const invoiceScore = similarity(
        normalizeInvoiceNumber(book.invoiceNumber),
        normalizeInvoiceNumber(portal.invoiceNumber),
      );
      const taxableDelta = Math.abs(number(book.taxableValue) - number(portal.taxableValue));
      const taxDelta = Math.abs(bookTax - portalTax);
      const amountTolerance = Math.max(tolerance * 2, number(book.taxableValue) * 0.01);
      const taxTolerance = Math.max(tolerance * 2, Math.max(bookTax, portalTax, 1) * 0.01);
      if (taxableDelta > amountTolerance || taxDelta > taxTolerance) continue;

      const amountExact = taxableDelta <= tolerance && taxDelta <= tolerance;
      if (invoiceScore < 0.55 && !amountExact) continue;

      const score =
        0.55 * invoiceScore +
        0.3 * (1 - gap / 11) +
        0.15 * (1 - taxableDelta / Math.max(number(book.taxableValue), 1));
      candidates.push({
        bookRow,
        portalRow,
        score: Math.round(score * 1000) / 1000,
        invoiceScore,
        gap,
        taxableDelta: Number(taxableDelta.toFixed(2)),
        taxDelta: Number(taxDelta.toFixed(2)),
        amountExact,
      });
    }
  }

  const bestByBook = new Map();
  const bestByPortal = new Map();
  for (const candidate of candidates) {
    const bookBest = bestByBook.get(candidate.bookRow);
    if (!bookBest || candidate.score > bookBest.score) bestByBook.set(candidate.bookRow, candidate);
    const portalBest = bestByPortal.get(candidate.portalRow);
    if (!portalBest || candidate.score > portalBest.score) bestByPortal.set(candidate.portalRow, candidate);
  }

  const suggestions = [];
  for (const [bookRow, candidate] of bestByBook) {
    if (bestByPortal.get(candidate.portalRow)?.bookRow !== bookRow) continue;
    const reasons = [];
    if (candidate.invoiceScore >= 0.95) reasons.push('invoice numbers are nearly identical');
    else if (candidate.invoiceScore >= 0.55) reasons.push(`invoice numbers are ${Math.round(candidate.invoiceScore * 100)}% similar`);
    else reasons.push('invoice number differs but the money is identical');
    reasons.push(`dates are ${candidate.gap} day(s) apart`);
    if (candidate.taxableDelta === 0) reasons.push('taxable value is identical');
    else reasons.push(`taxable value differs by ₹${candidate.taxableDelta}`);
    if (candidate.taxDelta > 0) reasons.push(`tax differs by ₹${candidate.taxDelta}`);
    suggestions.push({
      confidence: 'review',
      score: candidate.score,
      supplierGstin: bookRow.supplierGstin,
      books: {
        invoiceNumber: bookRow.invoiceNumber,
        invoiceDate: bookRow.invoiceDate,
        taxableValue: bookRow.taxableValue,
        tax: Number(taxOf(bookRow.books).toFixed(2)),
      },
      portal: {
        invoiceNumber: candidate.portalRow.invoiceNumber,
        invoiceDate: candidate.portalRow.invoiceDate,
        taxableValue: candidate.portalRow.taxableValue,
        tax: Number(taxOf(candidate.portalRow.portal).toFixed(2)),
      },
      reasons,
      note: 'Suggested pair, not a match. Confirm the documents before claiming ITC.',
    });
  }

  return suggestions.sort((a, b) => b.score - a.score).slice(0, 50);
}

/** Auditable checks over the whole reconciliation, never a new match. */
function buildChecks(rows, summary, tolerance) {
  const checks = [];
  const push = (id, title, affected, message, taxExposure = 0) => {
    checks.push({
      id,
      title,
      status: affected === 0 ? 'pass' : 'attention',
      affected,
      taxExposure: Number(Number(taxExposure).toFixed(2)),
      message,
    });
  };

  const invalidGstin = rows.filter((row) => row.supplierGstin && !validateGstin(row.supplierGstin).valid);
  push(
    'SUPPLIER_GSTIN',
    'Supplier GSTIN validity',
    invalidGstin.length,
    invalidGstin.length === 0
      ? 'every supplier GSTIN is structurally valid and checksum-correct'
      : `${invalidGstin.length} row(s) carry a GSTIN that fails the structure or checksum check`,
    invalidGstin.reduce((total, row) => total + (row.portalTax || row.bookTax || 0), 0),
  );

  const badNumbers = rows.filter((row) => {
    const numberText = String(row.invoiceNumber ?? '').trim();
    return numberText === '' || numberText.length > 16 || /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(numberText);
  });
  push(
    'INVOICE_NUMBER',
    'Invoice number shape',
    badNumbers.length,
    badNumbers.length === 0
      ? 'invoice numbers are present and within the 16-character portal limit'
      : `${badNumbers.length} row(s) have a blank, over-long or date-like invoice number`,
  );

  const splitMismatch = rows.filter((row) => {
    if (row.status !== 'MATCHED' || !row.portal || !row.books) return false;
    if (Math.abs(taxOf(row.portal) - taxOf(row.books)) > tolerance) return false;
    return taxSplit(row.portal) !== taxSplit(row.books) && taxSplit(row.portal) !== 'NIL' && taxSplit(row.books) !== 'NIL';
  });
  push(
    'TAX_HEAD_SPLIT',
    'Tax heads agree while the total does',
    splitMismatch.length,
    splitMismatch.length === 0
      ? 'matched rows use the same tax heads on both sides'
      : `${splitMismatch.length} matched row(s) agree on total tax but split it differently between IGST and CGST/SGST; verify place of supply`,
    splitMismatch.reduce((total, row) => total + row.portalTax, 0),
  );

  push(
    'ITC_BLOCKED',
    'ITC not available in 2B',
    summary.itcBlocked,
    summary.itcBlocked === 0
      ? 'every matched invoice says ITC is available'
      : `${summary.itcBlocked} matched invoice(s) say ITC is not available and are excluded from claimable ITC`,
    summary.blockedItc,
  );
  push(
    'MISSING_IN_2B',
    'Books not in 2B',
    summary.missingIn2b,
    summary.missingIn2b === 0
      ? 'every purchase has a 2B counterpart'
      : `${summary.missingIn2b} purchase(s) have no 2B entry; do not claim until the supplier files or amends`,
    summary.missingIn2b === 0 ? 0 : summary.bookTax - summary.matchedTax,
  );
  push(
    'MISSING_IN_BOOKS',
    '2B not in books',
    summary.missingInBooks,
    summary.missingInBooks === 0
      ? 'every 2B document has a purchase record'
      : `${summary.missingInBooks} 2B document(s) have no purchase record; book or reject each one before claiming`,
    summary.portalTax - summary.matchedTax,
  );

  return checks;
}

function groupBy(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return groups;
}

function matchSets(portalRows, bookRows, tolerance) {
  const claimedPortal = new Set();
  const claimedBooks = new Set();
  const rows = [];

  const emit = (status, portal, books, matchedOn = null) => {
    rows.push(pairRow(status, portal, books, tolerance, matchedOn));
    if (portal) claimedPortal.add(portal);
    if (books) claimedBooks.add(books);
  };

  const exactPortal = groupBy(portalRows, (row) => keyOf(row.supplierGstin, row.invoiceNumber));
  const exactBooks = groupBy(bookRows, (row) => keyOf(row.supplierGstin, row.invoiceNumber));

  for (const key of new Set([...exactPortal.keys(), ...exactBooks.keys()])) {
    const portalGroup = exactPortal.get(key) ?? [];
    const bookGroup = exactBooks.get(key) ?? [];

    if (portalGroup.length > 1) {
      for (const row of portalGroup) emit('DUPLICATE_2B', row, bookGroup[0] ?? null);
      continue;
    }
    if (bookGroup.length > 1) {
      for (const row of bookGroup) emit('DUPLICATE_BOOKS', portalGroup[0] ?? null, row);
      continue;
    }

    const portalRow = portalGroup[0] ?? null;
    const bookRow = bookGroup[0] ?? null;
    if (!portalRow || !bookRow) continue;
    const pair = pairRow('MATCHED', portalRow, bookRow, tolerance, 'exact');
    rows.push(pair);
    claimedPortal.add(portalRow);
    claimedBooks.add(bookRow);
    if (!pair.withinTolerance) pair.status = 'MISMATCH';
  }

  const loosePortal = groupBy(
    portalRows.filter((row) => !claimedPortal.has(row)),
    normalizedKeyOf,
  );
  const looseBooks = groupBy(
    bookRows.filter((row) => !claimedBooks.has(row)),
    normalizedKeyOf,
  );

  for (const key of new Set([...loosePortal.keys(), ...looseBooks.keys()])) {
    const portalGroup = loosePortal.get(key) ?? [];
    const bookGroup = looseBooks.get(key) ?? [];

    if (portalGroup.length > 1) {
      for (const row of portalGroup) emit('DUPLICATE_2B', row, bookGroup[0] ?? null);
      continue;
    }
    if (bookGroup.length > 1) {
      for (const row of bookGroup) emit('DUPLICATE_BOOKS', portalGroup[0] ?? null, row);
      continue;
    }

    const portalRow = portalGroup[0] ?? null;
    const bookRow = bookGroup[0] ?? null;
    if (!portalRow) {
      emit('MISSING_IN_2B', null, bookRow);
      continue;
    }
    if (!bookRow) {
      emit('MISSING_IN_BOOKS', portalRow, null);
      continue;
    }
    const pair = pairRow('MATCHED', portalRow, bookRow, tolerance, 'normalized');
    rows.push(pair);
    claimedPortal.add(portalRow);
    claimedBooks.add(bookRow);
    if (!pair.withinTolerance) pair.status = 'MISMATCH';
  }

  return rows;
}

/**
 * @param {{
 *   gstr2b?: any,
 *   portal?: any,
 *   purchases?: any[],
 *   books?: any[],
 *   tolerance?: number,
 * }} input
 */
export function reconcile2b(input = {}) {
  const tolerance = Number(input.tolerance ?? DEFAULT_TOLERANCE);
  const errors = [];
  const portal = normalizeGstr2b(input.gstr2b ?? input.portal ?? input);
  const rawBooks = Array.isArray(input.purchases) ? input.purchases : Array.isArray(input.books) ? input.books : [];
  const books = [];
  for (const [index, raw] of rawBooks.entries()) {
    try {
      books.push(normalizePurchase(raw));
    } catch (error) {
      errors.push({ index, code: 'COMPUTE', message: error.message });
    }
  }

  const rows = matchSets(portal.filter((row) => !isNote(row)), books.filter((row) => !isNote(row)), tolerance);
  const notes = matchSets(portal.filter(isNote), books.filter(isNote), tolerance);

  const sortOrder = [
    'MISMATCH',
    'DUPLICATE_2B',
    'DUPLICATE_BOOKS',
    'MISSING_IN_2B',
    'MISSING_IN_BOOKS',
    'MATCHED',
  ];
  rows.sort((a, b) => {
    const byStatus = sortOrder.indexOf(a.status) - sortOrder.indexOf(b.status);
    if (byStatus !== 0) return byStatus;
    if (a.itcBlocked !== b.itcBlocked) return a.itcBlocked ? -1 : 1;
    return a.invoiceNumber.localeCompare(b.invoiceNumber);
  });

  const portalTax = portal.filter((row) => !isNote(row)).reduce((total, row) => total + taxOf(row), 0);
  const bookTax = books.filter((row) => !isNote(row)).reduce((total, row) => total + taxOf(row), 0);
  const matched = rows.filter((row) => row.status === 'MATCHED');
  const claimable = matched.filter((row) => !row.itcBlocked);
  const matchedTax = matched.reduce((total, row) => total + row.portalTax, 0);
  const claimableTax = claimable.reduce((total, row) => total + row.portalTax, 0);
  const blockedTax = matched.reduce((total, row) => total + (row.itcBlocked ? row.portalTax : 0), 0);
  const counts = rows.reduce((acc, row) => {
    acc[row.status] = (acc[row.status] ?? 0) + 1;
    return acc;
  }, {});

  const summary = {
    portalInvoices: portal.filter((row) => !isNote(row)).length,
    bookInvoices: books.filter((row) => !isNote(row)).length,
    matched: matched.length,
    matchedNormalized: matched.filter((row) => row.matchedOn === 'normalized').length,
    mismatched: (counts.MISMATCH ?? 0) + (counts.DUPLICATE_2B ?? 0) + (counts.DUPLICATE_BOOKS ?? 0),
    missingIn2b: counts.MISSING_IN_2B ?? 0,
    missingInBooks: counts.MISSING_IN_BOOKS ?? 0,
    itcBlocked: matched.filter((row) => row.itcBlocked).length,
    portalTax: Number(portalTax.toFixed(2)),
    bookTax: Number(bookTax.toFixed(2)),
    matchedTax: Number(matchedTax.toFixed(2)),
    claimableItc: Number(claimableTax.toFixed(2)),
    blockedItc: Number(blockedTax.toFixed(2)),
    differenceTax: Number((portalTax - bookTax).toFixed(2)),
    portalNotes: portal.filter(isNote).length,
    bookNotes: books.filter(isNote).length,
    noteTaxDifference: Number(
      (
        portal.filter(isNote).reduce((total, row) => total + taxOf(row), 0) -
        books.filter(isNote).reduce((total, row) => total + taxOf(row), 0)
      ).toFixed(2),
    ),
  };
  const suggestions = suggestPairs(rows, tolerance);
  const checks = buildChecks(rows, summary, tolerance);
  summary.suggestions = suggestions.length;
  summary.checksFailed = checks.filter((check) => check.status !== 'pass').length;

  return {
    valid: errors.length === 0,
    tolerance,
    portalCount: portal.filter((row) => !isNote(row)).length,
    bookCount: books.filter((row) => !isNote(row)).length,
    rows,
    notes,
    suggestions,
    checks,
    summary,
    errors,
    note:
      'Claimable ITC here is limited to matched invoices whose 2B entry says credit is available. ' +
      'Credit and debit notes are reported separately and are not folded into that figure. ' +
      'Suggested pairs are review candidates, never matches. ' +
      'Review mismatches and missing rows before acting; this is not a statutory reconciliation.',
  };
}

/**
 * Recommend an IMS action per reconciled row. Nothing is auto-rejected:
 * mismatches are sent for review because a value or date difference can be a
 * legitimate amendment.
 *
 * @param {ReturnType<typeof reconcile2b>} reconciliation
 */
export function planIms(reconciliation) {
  const plan = (rows) =>
    (rows ?? []).map((row) => {
      let action = 'REVIEW';
      let reason = 'compare the portal and book entries';
      if (isNote(row)) {
        reason = 'credit and debit notes are reconciled separately; adjust ITC outside the invoice match';
      } else if (row.status === 'MATCHED' && row.itcBlocked) {
        action = 'REVIEW';
        reason = row.itcReason
          ? `matched, but 2B says ITC is not available: ${row.itcReason}`
          : 'matched, but 2B says ITC is not available';
      } else if (row.status === 'MATCHED') {
        action = 'ACCEPT';
        reason =
          row.matchedOn === 'normalized'
            ? 'invoice number matched after normalising separators or leading zeros'
            : 'invoice, date and tax agree within tolerance';
      } else if (row.status === 'MISSING_IN_BOOKS') {
        reason = 'appears in 2B but has no purchase record';
      } else if (row.status === 'MISSING_IN_2B') {
        reason = 'booked purchase is not in 2B; the supplier may not have filed';
      } else if (row.status === 'MISMATCH') {
        reason = row.differences.date
          ? 'invoice date differs between 2B and books'
          : 'value or tax differs between 2B and books';
      } else if (row.status.startsWith('DUPLICATE')) {
        reason = 'more than one document shares the same supplier and invoice number';
      }
      return {
        supplierGstin: row.supplierGstin,
        invoiceNumber: row.invoiceNumber,
        invoiceDate: row.invoiceDate,
        documentType: row.documentType,
        action,
        reason,
        portalTax: row.portalTax,
        bookTax: row.bookTax,
      };
    });

  return [...plan(reconciliation?.rows), ...plan(reconciliation?.notes)];
}
