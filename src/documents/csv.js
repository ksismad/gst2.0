/**
 * CSV import and export for invoice registers.
 *
 * One row per invoice line. Rows with the same invoice number are grouped
 * into one invoice, which is how a sales register is normally exported.
 * The parser handles quoted fields, embedded commas/newlines and CRLF.
 */

const HEADER_ALIASES = {
  invoicenumber: 'invoiceNumber',
  invoiceno: 'invoiceNumber',
  invoicedate: 'invoiceDate',
  date: 'invoiceDate',
  invoicetype: 'invoiceType',
  type: 'invoiceType',
  suppliergstin: 'supplierGstin',
  gstin: 'supplierGstin',
  recipientgstin: 'recipientGstin',
  buyergstin: 'recipientGstin',
  customergstin: 'recipientGstin',
  recipientname: 'recipientName',
  buyer: 'recipientName',
  customername: 'recipientName',
  placeofsupply: 'placeOfSupply',
  pos: 'placeOfSupply',
  reversecharge: 'reverseCharge',
  rcm: 'reverseCharge',
  description: 'description',
  item: 'description',
  particulars: 'description',
  hsn: 'hsn',
  hsnsac: 'hsn',
  uqc: 'uqc',
  unit: 'uqc',
  quantity: 'quantity',
  qty: 'quantity',
  unitprice: 'unitPrice',
  price: 'unitPrice',
  rateperunit: 'unitPrice',
  gstrate: 'rate',
  rate: 'rate',
  taxrate: 'rate',
  discount: 'discount',
  cessrate: 'cessRate',
  cess: 'cessRate',
};

const REQUIRED = ['invoiceNumber', 'invoiceDate', 'description', 'unitPrice', 'rate'];

function normalizeHeader(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** @param {string} text @returns {string[][]} */
export function parseCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (character === '\r') {
      // handled by the following \n, or ends a lone-CR row
      if (input[index + 1] !== '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      }
    } else {
      field += character;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value.trim() !== ''));
}

function numberOrUndefined(value) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const number = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(number) ? number : undefined;
}

function booleanOf(value) {
  return ['1', 'true', 'y', 'yes', 'rcm'].includes(String(value ?? '').trim().toLowerCase());
}

/**
 * Parse a sales-register CSV into raw invoice inputs suitable for
 * `computeInvoice`, `buildGstr1` or `salesReport`.
 *
 * @param {string} text
 * @returns {{ invoices: any[], errors: Array<{ row: number, code: string, message: string }> }}
 */
export function parseInvoiceCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) {
    return { invoices: [], errors: [{ row: 0, code: 'EMPTY', message: 'CSV needs a header row and at least one data row' }] };
  }

  const headers = rows[0].map((header) => HEADER_ALIASES[normalizeHeader(header)] ?? null);
  const errors = [];
  const missing = REQUIRED.filter((field) => !headers.includes(field));
  if (missing.length > 0) {
    return {
      invoices: [],
      errors: [{ row: 1, code: 'HEADER', message: `missing required column(s): ${missing.join(', ')}` }],
    };
  }

  const byNumber = new Map();
  const provisional = [];
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index];
    const record = {};
    headers.forEach((field, column) => {
      if (field) record[field] = row[column] ?? '';
    });
    const invoiceNumber = String(record.invoiceNumber ?? '').trim();
    if (!invoiceNumber) {
      errors.push({ row: index + 1, code: 'INVOICE_NUMBER', message: 'invoice number is required' });
      continue;
    }
    const line = {
      description: String(record.description ?? '').trim(),
      hsn: String(record.hsn ?? '').replace(/\D/g, ''),
      uqc: String(record.uqc ?? 'OTH').trim() || 'OTH',
      quantity: numberOrUndefined(record.quantity) ?? 1,
      unitPrice: String(record.unitPrice ?? '').trim(),
      rate: numberOrUndefined(record.rate),
    };
    if (line.rate === undefined) {
      errors.push({ row: index + 1, code: 'RATE', message: `invoice ${invoiceNumber} line has no GST rate` });
      continue;
    }
    const discount = numberOrUndefined(record.discount);
    if (discount !== undefined) line.discount = discount;
    const cessRate = numberOrUndefined(record.cessRate);
    if (cessRate !== undefined) line.cessRate = cessRate;

    let entry = byNumber.get(invoiceNumber);
    if (!entry) {
      entry = {
        invoiceNumber,
        invoiceDate: String(record.invoiceDate ?? '').trim(),
        invoiceType: String(record.invoiceType ?? 'B2B').trim().toUpperCase() || 'B2B',
        supplierGstin: String(record.supplierGstin ?? '').trim().toUpperCase(),
        placeOfSupply: String(record.placeOfSupply ?? '').trim(),
        lines: [],
      };
      const recipientGstin = String(record.recipientGstin ?? '').trim().toUpperCase();
      if (recipientGstin) entry.recipientGstin = recipientGstin;
      const recipientName = String(record.recipientName ?? '').trim();
      if (recipientName) entry.recipientName = recipientName;
      if (booleanOf(record.reverseCharge)) entry.reverseCharge = true;
      byNumber.set(invoiceNumber, entry);
      provisional.push(entry);
    }
    entry.lines.push(line);
  }

  return { invoices: provisional, errors };
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const EXPORT_HEADERS = [
  'invoiceNumber',
  'invoiceDate',
  'invoiceType',
  'supplierGstin',
  'recipientGstin',
  'recipientName',
  'placeOfSupply',
  'description',
  'hsn',
  'uqc',
  'quantity',
  'unitPrice',
  'rate',
  'discount',
  'cessRate',
  'reverseCharge',
];

/**
 * Flatten computed invoices back into a one-row-per-line CSV register.
 * @param {any[]} invoices
 */
export function invoicesToCsv(invoices) {
  const lines = [EXPORT_HEADERS.join(',')];
  for (const invoice of invoices ?? []) {
    for (const line of invoice.lines ?? []) {
      lines.push(
        [
          invoice.invoiceNumber,
          invoice.invoiceDate,
          invoice.invoiceType,
          invoice.supplierGstin,
          invoice.recipientGstin,
          invoice.recipientName,
          invoice.placeOfSupply?.code,
          line.description,
          line.hsn,
          line.uqc,
          line.quantity,
          line.unitPrice,
          line.rate,
          line.discount,
          line.cessRate,
          invoice.reverseCharge ? 'Y' : 'N',
        ].map(csvCell).join(','),
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
