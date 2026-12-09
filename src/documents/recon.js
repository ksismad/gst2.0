/**
 * GSTR-2B reconciliation and IMS action planning.
 *
 * Input is a GSTR-2B JSON downloaded from the portal and your purchase
 * register. Both are normalised to the same facts, matched on supplier GSTIN
 * and invoice number, then compared on date, invoice value and tax.
 *
 * The result is a working reconciliation, not a statutory filing. It never
 * silently treats a missing document as matched, and it never invents an ITC
 * claim.
 */

import { computeInvoice } from '../domain/tax-engine.js';

const DEFAULT_TOLERANCE = 1; // rupees

function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isoDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  let match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text);
  if (match) return `${match[3]}-${match[2]}-${match[1]}`;
  match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (match) return `${match[3]}-${match[2]}-${match[1]}`;
  match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  return text;
}

function keyOf(gstin, invoiceNumber) {
  return `${String(gstin ?? '').toUpperCase()}|${String(invoiceNumber ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
}

function sumItems(items, selector) {
  if (!Array.isArray(items)) return 0;
  return items.reduce((total, item) => {
    const detail = item?.itm_det ?? item?.itmDet ?? item;
    return total + number(selector(detail));
  }, 0);
}

/**
 * Normalise a portal GSTR-2B document.
 * Supports `{ docdata: { b2b } }`, `{ data: { b2b } }` and `{ b2b }`.
 * @param {any} input
 */
export function normalizeGstr2b(input) {
  const document = input?.docdata ?? input?.data ?? input ?? {};
  const entries = Array.isArray(document.b2b) ? document.b2b : [];
  const invoices = [];
  for (const entry of entries) {
    const supplierGstin = String(entry?.ctin ?? entry?.supplierGstin ?? '').toUpperCase();
    for (const invoice of entry?.inv ?? entry?.invoices ?? []) {
      const items = invoice?.itms ?? invoice?.items ?? [];
      invoices.push({
        source: '2B',
        supplierGstin,
        invoiceNumber: String(invoice?.inum ?? invoice?.invoiceNumber ?? '').trim(),
        invoiceDate: isoDate(invoice?.invdt ?? invoice?.invoiceDate),
        invoiceValue: number(invoice?.val ?? invoice?.invoiceValue),
        taxableValue: sumItems(items, (item) => item?.txval),
        igst: sumItems(items, (item) => item?.iamt),
        cgst: sumItems(items, (item) => item?.camt),
        sgst: sumItems(items, (item) => item?.samt),
        cess: sumItems(items, (item) => item?.csamt),
        placeOfSupply: invoice?.pos ?? null,
        reverseCharge: invoice?.rchrg === 'Y',
      });
    }
  }
  return invoices;
}

function taxOf(row) {
  return number(row.igst) + number(row.cgst) + number(row.sgst) + number(row.cess);
}

/**
 * Normalise a purchase register row. Accepts raw invoices (computed here) or
 * already-computed invoices.
 * @param {any} raw
 */
export function normalizePurchase(raw) {
  const invoice = raw && raw.totals ? raw : computeInvoice(raw);
  return {
    source: 'books',
    supplierGstin: String(invoice.supplierGstin ?? '').toUpperCase(),
    invoiceNumber: String(invoice.invoiceNumber ?? '').trim(),
    invoiceDate: isoDate(invoice.invoiceDate),
    invoiceValue: number(invoice.totals.grandTotal),
    taxableValue: number(invoice.totals.taxableValue),
    igst: number(invoice.totals.igst),
    cgst: number(invoice.totals.cgst),
    sgst: number(invoice.totals.sgst),
    cess: number(invoice.totals.cess),
    placeOfSupply: invoice.placeOfSupply?.code ?? null,
    reverseCharge: Boolean(invoice.reverseCharge),
  };
}

function difference(a, b) {
  return Number((number(a) - number(b)).toFixed(2));
}

function pairRow(status, portal, books, tolerance) {
  const portalTax = portal ? taxOf(portal) : 0;
  const bookTax = books ? taxOf(books) : 0;
  const valueDiff = portal && books ? difference(portal.invoiceValue, books.invoiceValue) : null;
  const taxDiff = portal && books ? difference(portalTax, bookTax) : null;
  const dateDiffers = Boolean(portal && books && portal.invoiceDate !== books.invoiceDate);
  return {
    status,
    supplierGstin: portal?.supplierGstin ?? books?.supplierGstin ?? '',
    invoiceNumber: portal?.invoiceNumber ?? books?.invoiceNumber ?? '',
    invoiceDate: portal?.invoiceDate ?? books?.invoiceDate ?? null,
    portal,
    books,
    portalTax,
    bookTax,
    differences: {
      invoiceValue: valueDiff,
      tax: taxDiff,
      date: dateDiffers,
    },
    withinTolerance:
      !dateDiffers &&
      Math.abs(valueDiff ?? 0) <= tolerance &&
      Math.abs(taxDiff ?? 0) <= tolerance,
  };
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

  const portalByKey = new Map();
  for (const row of portal) {
    const key = keyOf(row.supplierGstin, row.invoiceNumber);
    const list = portalByKey.get(key) ?? [];
    list.push(row);
    portalByKey.set(key, list);
  }
  const booksByKey = new Map();
  for (const row of books) {
    const key = keyOf(row.supplierGstin, row.invoiceNumber);
    const list = booksByKey.get(key) ?? [];
    list.push(row);
    booksByKey.set(key, list);
  }

  const keys = new Set([...portalByKey.keys(), ...booksByKey.keys()]);
  const rows = [];
  for (const key of keys) {
    const portalRows = portalByKey.get(key) ?? [];
    const bookRows = booksByKey.get(key) ?? [];
    if (portalRows.length > 1) {
      for (const row of portalRows) rows.push(pairRow('DUPLICATE_2B', row, bookRows[0] ?? null, tolerance));
      continue;
    }
    if (bookRows.length > 1) {
      for (const row of bookRows) rows.push(pairRow('DUPLICATE_BOOKS', portalRows[0] ?? null, row, tolerance));
      continue;
    }
    const portalRow = portalRows[0] ?? null;
    const bookRow = bookRows[0] ?? null;
    if (!portalRow) {
      rows.push(pairRow('MISSING_IN_2B', null, bookRow, tolerance));
      continue;
    }
    if (!bookRow) {
      rows.push(pairRow('MISSING_IN_BOOKS', portalRow, null, tolerance));
      continue;
    }
    const pair = pairRow('', portalRow, bookRow, tolerance);
    rows.push({ ...pair, status: pair.withinTolerance ? 'MATCHED' : 'MISMATCH' });
  }

  rows.sort((a, b) => {
    const order = ['MISMATCH', 'DUPLICATE_2B', 'DUPLICATE_BOOKS', 'MISSING_IN_2B', 'MISSING_IN_BOOKS', 'MATCHED'];
    const byStatus = order.indexOf(a.status) - order.indexOf(b.status);
    if (byStatus !== 0) return byStatus;
    return a.invoiceNumber.localeCompare(b.invoiceNumber);
  });

  const portalTax = portal.reduce((total, row) => total + taxOf(row), 0);
  const bookTax = books.reduce((total, row) => total + taxOf(row), 0);
  const matched = rows.filter((row) => row.status === 'MATCHED');
  const matchedTax = matched.reduce((total, row) => total + row.portalTax, 0);
  const counts = rows.reduce((acc, row) => {
    acc[row.status] = (acc[row.status] ?? 0) + 1;
    return acc;
  }, {});

  return {
    valid: errors.length === 0,
    tolerance,
    portalCount: portal.length,
    bookCount: books.length,
    rows,
    summary: {
      portalInvoices: portal.length,
      bookInvoices: books.length,
      matched: matched.length,
      mismatched: (counts.MISMATCH ?? 0) + (counts.DUPLICATE_2B ?? 0) + (counts.DUPLICATE_BOOKS ?? 0),
      missingIn2b: counts.MISSING_IN_2B ?? 0,
      missingInBooks: counts.MISSING_IN_BOOKS ?? 0,
      portalTax: Number(portalTax.toFixed(2)),
      bookTax: Number(bookTax.toFixed(2)),
      matchedTax: Number(matchedTax.toFixed(2)),
      claimableItc: Number(matchedTax.toFixed(2)),
      differenceTax: Number((portalTax - bookTax).toFixed(2)),
    },
    errors,
    note: 'Claimable ITC here is limited to matched documents. Review mismatches and missing rows before acting; this is not a statutory reconciliation.',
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
  return (reconciliation?.rows ?? []).map((row) => {
    let action = 'REVIEW';
    let reason = 'compare the portal and book entries';
    if (row.status === 'MATCHED') {
      action = 'ACCEPT';
      reason = 'invoice, date and tax agree within tolerance';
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
      action,
      reason,
      portalTax: row.portalTax,
      bookTax: row.bookTax,
    };
  });
}
