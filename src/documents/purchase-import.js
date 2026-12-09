/**
 * Purchase-register CSV import for GSTR-2B reconciliation.
 *
 * Accounting packages export the same facts under very different headings.
 * This module maps those headings to one canonical shape, keeps the source row
 * number for lineage, and reports every row it cannot use instead of dropping
 * it silently. It reads CSV text only; an `.xlsx` file must be saved as CSV
 * first, because adding a spreadsheet runtime is not worth the dependency.
 *
 * Limits are deliberate: 20 MB, 50,000 rows and 100 columns. A larger file is
 * refused up front rather than expanded in memory row by row.
 */

import { parseCsv } from './csv.js';
import { validateGstin } from '../domain/gstin.js';

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 50_000;
export const MAX_COLUMNS = 100;

const HEADER_ALIASES = {
  supplierGstin: [
    'gstin',
    'gstinuin',
    'gstinofsupplier',
    'suppliergstin',
    'partygstin',
    'vendorgstin',
    'gstnumber',
    'gstno',
    'tinni',
    'tinno',
  ],
  supplierName: [
    'tradelegalname',
    'tradename',
    'legalname',
    'partyname',
    'suppliername',
    'vendorname',
    'buyersupplier',
    'particulars',
    'name',
  ],
  invoiceNumber: [
    'invoicenumber',
    'invoiceno',
    'invno',
    'billno',
    'billnumber',
    'documentnumber',
    'docno',
    'voucherrefno',
    'supplierinvoicenumber',
    'supplierinvoiceno',
    'refno',
  ],
  invoiceDate: [
    'invoicedate',
    'invdate',
    'billdate',
    'documentdate',
    'docdate',
    'voucherrefdate',
    'supplierinvoicedate',
    'date',
  ],
  invoiceValue: [
    'invoicevalue',
    'totalinvoicevalue',
    'grossvalue',
    'grosstotal',
    'netamount',
    'value',
    'totalvalue',
  ],
  taxableValue: ['taxablevalue', 'taxableamount', 'taxable', 'assessablevalue', 'netvalue'],
  cgst: ['cgst', 'centraltax', 'cgstamount', 'cgstamt', 'inputcgst'],
  sgst: ['sgst', 'stateuttax', 'statetax', 'sgstamount', 'sgstamt', 'inputsgst'],
  igst: ['igst', 'integratedtax', 'igstamount', 'igstamt', 'inputigst'],
  cess: ['cess', 'cessamount', 'cessamt'],
  placeOfSupply: ['placeofsupply', 'pos', 'stateofsupply'],
  reverseCharge: ['reversecharge', 'rcm', 'reversechargemechanism'],
  documentType: ['documenttype', 'documentkind', 'invoicetype', 'type', 'supplytype'],
  itcAvailable: ['itcavailability', 'itcavailable', 'eligibilityforitc', 'itcstatus', 'itc'],
};

const ALIAS_TO_FIELD = new Map();
for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
  for (const alias of aliases) ALIAS_TO_FIELD.set(alias, field);
}

function normalizeHeader(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function amount(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 0;
  let text = String(value).trim();
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[^0-9.\-]/g, '');
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  }
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return 0;
  return negative ? -parsed : parsed;
}

function parseDate(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim();

  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) return iso(match[1], match[2], match[3]);
  match = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(text);
  if (match) return iso(match[3], match[2], match[1]);

  // Excel serial date, as saved by "Save as CSV" from a date-formatted cell.
  if (/^\d{5}(?:\.0+)?$/.test(text)) {
    const serial = Number(text);
    if (serial > 20_000 && serial < 80_000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
      return date.toISOString().slice(0, 10);
    }
  }
  return null;
}

function iso(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function truthy(value) {
  return ['1', 'true', 'y', 'yes', 'rcm', 'reverse charge'].includes(
    String(value ?? '').trim().toLowerCase(),
  );
}

function documentType(value) {
  const text = String(value ?? '').trim().toUpperCase();
  if (text === 'C' || text.includes('CREDIT') || text === 'CDNR' || text === 'CDNRA') return 'C';
  if (text === 'D' || text.includes('DEBIT')) return 'D';
  return 'R';
}

function itcAvailable(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (['n', 'no', 'false', '0', 'blocked', 'unavailable', 'not available', 'ineligible'].includes(text)) {
    return false;
  }
  return true;
}

/**
 * Map a header row. Returns canonical column indexes plus the aliases that
 * were recognised and ignored.
 * @param {string[]} row
 */
export function mapPurchaseHeaders(row) {
  const columns = {};
  const recognised = {};
  const ignored = [];
  row.forEach((header, index) => {
    const field = ALIAS_TO_FIELD.get(normalizeHeader(header));
    if (!field) {
      ignored.push({ column: index + 1, header });
      return;
    }
    if (columns[field] !== undefined) {
      ignored.push({ column: index + 1, header, reason: `duplicate ${field}` });
      return;
    }
    columns[field] = index;
    recognised[field] = header;
  });
  return { columns, recognised, ignored };
}

/**
 * Parse a purchase register CSV into rows ready for `reconcile2b`.
 *
 * @param {string} text
 * @returns {{
 *   valid: boolean,
 *   count: number,
 *   rows: any[],
 *   errors: Array<{ row: number, code: string, message: string, details?: unknown }>,
 *   headers: { recognised: Record<string, string>, ignored: Array<{ column: number, header: string }> },
 *   notice: string,
 * }}
 */
export function parsePurchaseCsv(text) {
  const input = String(text ?? '');
  const errors = [];
  const notice =
    'CSV only; save an Excel workbook as CSV first. Amounts are rupees. ' +
    'Rows are not written anywhere until you send them to reconciliation.';

  if (Buffer.byteLength(input, 'utf8') > MAX_BYTES) {
    return {
      valid: false,
      count: 0,
      rows: [],
      errors: [
        {
          row: 0,
          code: 'FILE_TOO_LARGE',
          message: `purchase register exceeds ${MAX_BYTES} bytes; split it by period`,
        },
      ],
      headers: { recognised: {}, ignored: [] },
      notice,
    };
  }

  const table = parseCsv(input);
  if (table.length < 2) {
    return {
      valid: false,
      count: 0,
      rows: [],
      errors: [{ row: 0, code: 'EMPTY', message: 'CSV needs a header row and at least one data row' }],
      headers: { recognised: {}, ignored: [] },
      notice,
    };
  }

  if (table[0].length > MAX_COLUMNS) {
    return {
      valid: false,
      count: 0,
      rows: [],
      errors: [
        {
          row: 1,
          code: 'TOO_MANY_COLUMNS',
          message: `purchase register has ${table[0].length} columns; the limit is ${MAX_COLUMNS}`,
        },
      ],
      headers: { recognised: {}, ignored: [] },
      notice,
    };
  }

  if (table.length - 1 > MAX_ROWS) {
    return {
      valid: false,
      count: 0,
      rows: [],
      errors: [
        {
          row: 0,
          code: 'TOO_MANY_ROWS',
          message: `purchase register has ${table.length - 1} rows; the limit is ${MAX_ROWS}`,
        },
      ],
      headers: { recognised: {}, ignored: [] },
      notice,
    };
  }

  const headers = mapPurchaseHeaders(table[0]);
  if (headers.columns.supplierGstin === undefined) {
    errors.push({
      row: 1,
      code: 'HEADER',
      message: 'no supplier GSTIN column was recognised',
    });
  }
  if (headers.columns.invoiceNumber === undefined) {
    errors.push({
      row: 1,
      code: 'HEADER',
      message: 'no invoice number column was recognised',
    });
  }
  if (
    headers.columns.taxableValue === undefined &&
    headers.columns.invoiceValue === undefined &&
    headers.columns.cgst === undefined &&
    headers.columns.sgst === undefined &&
    headers.columns.igst === undefined
  ) {
    errors.push({
      row: 1,
      code: 'HEADER',
      message: 'no taxable value, invoice value or tax column was recognised',
    });
  }
  if (errors.length > 0) {
    return {
      valid: false,
      count: 0,
      rows: [],
      errors,
      headers: { recognised: headers.recognised, ignored: headers.ignored },
      notice,
    };
  }

  const rows = [];
  for (let index = 1; index < table.length; index += 1) {
    const source = table[index];
    const record = {};
    for (const [field, column] of Object.entries(headers.columns)) {
      record[field] = source[column] ?? '';
    }
    const rowNumber = index + 1;
    const supplierGstin = String(record.supplierGstin ?? '').trim().toUpperCase();
    const invoiceNumber = String(record.invoiceNumber ?? '').trim();

    if (!supplierGstin) {
      errors.push({ row: rowNumber, code: 'GSTIN_REQUIRED', message: 'supplier GSTIN is blank' });
      continue;
    }
    const validation = validateGstin(supplierGstin);
    if (!validation.valid) {
      errors.push({
        row: rowNumber,
        code: 'GSTIN',
        message: `${supplierGstin} is not a valid GSTIN: ${validation.errors.map((error) => error.message).join('; ')}`,
      });
      continue;
    }
    if (!invoiceNumber) {
      errors.push({ row: rowNumber, code: 'INVOICE_NUMBER_REQUIRED', message: 'invoice number is blank' });
      continue;
    }

    const cgst = amount(record.cgst);
    const sgst = amount(record.sgst);
    const igst = amount(record.igst);
    const cess = amount(record.cess);
    const taxableValue = amount(record.taxableValue);
    const tax = cgst + sgst + igst + cess;
    const invoiceValue =
      record.invoiceValue === undefined || String(record.invoiceValue).trim() === ''
        ? Number((taxableValue + tax).toFixed(2))
        : amount(record.invoiceValue);
    const invoiceDate = parseDate(record.invoiceDate);

    if (!invoiceDate && String(record.invoiceDate ?? '').trim() !== '') {
      errors.push({
        row: rowNumber,
        code: 'DATE',
        message: `invoice date ${JSON.stringify(record.invoiceDate)} is not a recognised date`,
      });
    }

    rows.push({
      sourceRow: rowNumber,
      supplierGstin,
      supplierName: String(record.supplierName ?? '').trim() || null,
      invoiceNumber,
      invoiceDate,
      invoiceValue,
      taxableValue,
      cgst,
      sgst,
      igst,
      cess,
      placeOfSupply: String(record.placeOfSupply ?? '').trim() || null,
      reverseCharge: truthy(record.reverseCharge),
      documentType: documentType(record.documentType),
      itcAvailable: itcAvailable(record.itcAvailable),
      totals: {
        grandTotal: invoiceValue,
        taxableValue,
        cgst,
        sgst,
        igst,
        cess,
      },
    });
  }

  return {
    valid: errors.length === 0,
    count: rows.length,
    rows,
    errors,
    headers: { recognised: headers.recognised, ignored: headers.ignored },
    notice,
  };
}
