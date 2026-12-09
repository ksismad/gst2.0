/**
 * Extract invoice facts from text.
 *
 * This is deliberately text-only. It does not read PDFs, images or scanned
 * documents: run OCR or a PDF text extractor first and paste the text here.
 * Every field carries its confidence and the line it came from, and a field
 * that cannot be read is returned as null rather than guessed.
 *
 * Patterns are original, informed by the public shapes of Indian tax invoices
 * and the field vocabulary used by open-source extractors such as
 * gstextract-core. The checksum, date and amount rules are enforced locally.
 */

import { validateGstin } from '../domain/gstin.js';

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const INVOICE_NUMBER_PATTERNS = [
  {
    confidence: 'high',
    regex:
      /\b(?:TAX\s+)?INVOICE\s*(?:NO\.?|NUMBER|#|ID|CODE)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_.]*)/i,
  },
  {
    confidence: 'high',
    regex:
      /\b(?:INV|BILL|DOC|REF|VOUCHER)\.?\s*(?:NO\.?|NUMBER|#|ID)?\s*[:\-]\s*([A-Z0-9][A-Z0-9/\-_.]*)/i,
  },
  {
    confidence: 'medium',
    regex: /(?:^|\n)\s*#\s*[:\-]\s*([A-Z0-9][A-Z0-9/\-_.]*)/i,
  },
];

const DATE_KEYWORD =
  /(?:INVOICE\s*DATE|INV\s*DATE|BILL\s*DATE|DATE\s*OF\s*INVOICE|DOCUMENT\s*DATE|DATED)/i;
const DATE_EXCLUDE =
  /(?:DUE\s*DATE|DELIVERY\s*DATE|P\.?O\.?\s*DATE|PAYMENT\s*DATE|EXPIRY\s*DATE)/i;

const MONTHS = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const TOTAL_KEYWORD =
  /(?:GRAND\s*TOTAL|G\.?\s*TOTAL|INVOICE\s*(?:VALUE|TOTAL)|TOTAL\s*(?:AMOUNT|VALUE|PAYABLE|DUE)?|NET\s*(?:PAYABLE|AMOUNT)|AMOUNT\s*(?:PAYABLE|DUE)|BILL\s*AMOUNT)/i;
const TOTAL_EXCLUDE =
  /(?:SUB\s*TOTAL|TAXABLE|ASSESSABLE|ROUND\s*OFF|DISCOUNT|ADVANCE|BALANCE\s*DUE|TDS|TCS|QUANTITY|QTY|ITEMS?|PCS|NOS)/i;
const TAXABLE_KEYWORD =
  /(?:TAXABLE\s*(?:VALUE|AMOUNT)|SUB\s*TOTAL|ASSESSABLE\s*VALUE)/i;

function amountAfterKeyword(lines, keyword, options = {}) {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (options.exclude?.test(line)) continue;
    const match = keyword.exec(line);
    if (!match) continue;
    const rest = line.slice(match.index + match[0].length);
    const value = firstAmount(rest) ?? firstAmount(lines[index + 1] ?? '');
    if (value !== null) return { value, line: index + 1, text: line.trim() };
  }
  return null;
}

function firstAmount(text) {
  if (!text) return null;
  const regex = /(?:RS\.?|INR|₹)?\s*(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const after = text.slice(match.index + match[0].length);
    const before = text.slice(Math.max(0, match.index - 4), match.index);
    if (/^\s*%/.test(after) || /@\s*$/.test(before)) continue;
    const value = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function isoDate(year, month, day) {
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

function monthNumber(name) {
  return MONTHS[String(name).slice(0, 3).toUpperCase()] ?? null;
}

function parseDate(text) {
  if (!text) return null;
  let match = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) return isoDate(match[1], match[2], match[3]);

  match = /(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})/.exec(text);
  if (match) return isoDate(match[3], match[2], match[1]);

  match = /(\d{1,2})[\s\-]([A-Z]{3,9})[\s\-](\d{2,4})/i.exec(text);
  if (match) {
    const month = monthNumber(match[2]);
    const rawYear = Number(match[3]);
    const year = rawYear < 100 ? (rawYear < 70 ? 2000 + rawYear : 1900 + rawYear) : rawYear;
    if (month) return isoDate(year, month, match[1]);
  }

  match = /([A-Z]{3,9})\s+(\d{1,2}),?\s+(\d{4})/i.exec(text);
  if (match) {
    const month = monthNumber(match[1]);
    if (month) return isoDate(match[3], month, match[2]);
  }
  return null;
}

function findDate(lines) {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (DATE_EXCLUDE.test(line)) continue;
    const keyword = DATE_KEYWORD.exec(line);
    if (!keyword) continue;
    const value = parseDate(line.slice(keyword.index + keyword[0].length)) ?? parseDate(line);
    if (value) return { value, confidence: 'high', line: index + 1, text: line.trim() };
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (DATE_EXCLUDE.test(line)) continue;
    const value = parseDate(line);
    if (value) return { value, confidence: 'medium', line: index + 1, text: line.trim() };
  }
  return null;
}

function cleanInvoiceNumber(value) {
  const text = String(value ?? '')
    .trim()
    .replace(/[.,;:]+$/, '');
  if (!text) return null;
  if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(text)) return null;
  if (/^(GSTIN|GST|DATE|TOTAL|AMOUNT|TAX)$/i.test(text)) return null;
  return text;
}

function findInvoiceNumber(lines) {
  for (const pattern of INVOICE_NUMBER_PATTERNS) {
    for (let index = 0; index < lines.length; index += 1) {
      const match = pattern.regex.exec(lines[index]);
      const value = cleanInvoiceNumber(match?.[1]);
      if (value) {
        return { value, confidence: pattern.confidence, line: index + 1, text: lines[index].trim() };
      }
    }
  }
  return null;
}

const SELLER_CONTEXT = /(?:SUPPLIER|SOLD\s*BY|SELLER|M\/S|BILLED\s*BY|VENDOR|LEGAL\s*NAME)/i;
const BUYER_CONTEXT = /(?:BILL\s*TO|BUYER|CUSTOMER|CONSIGNEE|SHIPPED\s*TO|RECIPIENT)/i;

function findGstins(text, lines) {
  const candidates = [];
  const seen = new Set();
  GSTIN_RE.lastIndex = 0;
  let match;
  while ((match = GSTIN_RE.exec(text)) !== null) {
    const value = match[0];
    if (seen.has(value)) continue;
    seen.add(value);
    const validation = validateGstin(value);
    const prefix = text.slice(Math.max(0, match.index - 140), match.index);
    const lineIndex = text.slice(0, match.index).split('\n').length;
    const context = lines[lineIndex - 1] ?? '';
    candidates.push({
      value,
      valid: validation.valid,
      stateName: validation.stateName,
      pan: validation.pan,
      line: lineIndex,
      text: context.trim(),
      sellerScore: SELLER_CONTEXT.test(prefix) ? 2 : 0,
      buyerScore: BUYER_CONTEXT.test(prefix) ? 2 : 0,
      errors: validation.errors,
    });
  }
  candidates.sort(
    (a, b) =>
      Number(b.valid) - Number(a.valid) ||
      b.sellerScore - b.buyerScore - (a.sellerScore - a.buyerScore) ||
      a.line - b.line,
  );
  return candidates;
}

function findSupplierName(lines) {
  const regex = /^\s*(?:M\/S\.?|SOLD\s+BY|SELLER|SUPPLIER|BILLED\s+BY)\s*[:\-]?\s*(.{2,80})/i;
  for (let index = 0; index < lines.length; index += 1) {
    const match = regex.exec(lines[index]);
    if (!match) continue;
    const value = match[1]
      .replace(/\s{2,}.*$/, '')
      .replace(/[.,;:]+$/, '')
      .trim();
    if (value && !/^(GSTIN|ADDRESS|DATE)/i.test(value)) {
      return { value, confidence: 'medium', line: index + 1, text: lines[index].trim() };
    }
  }
  return null;
}

function field(value, confidence, evidence = null) {
  return value === null || value === undefined || value === ''
    ? null
    : { value, confidence, evidence };
}

function evidenceOf(hit) {
  return hit ? { line: hit.line, text: hit.text } : null;
}

/**
 * @param {string} text
 */
export function extractInvoiceText(text) {
  const input = String(text ?? '');
  if (!input.trim()) {
    return {
      valid: false,
      complete: false,
      fields: {},
      missing: [],
      warnings: [{ code: 'EMPTY', message: 'paste some invoice text first' }],
      note: 'Text only. No PDF, image or OCR parsing.',
    };
  }

  const lines = input.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim());
  const upper = input.toUpperCase();
  const warnings = [];
  const missing = [];

  const gstins = findGstins(upper, input.split(/\r?\n/));
  const primaryGstin = gstins[0] ?? null;
  if (!primaryGstin) {
    missing.push('supplierGstin');
    warnings.push({ code: 'NO_GSTIN', message: 'no GSTIN-shaped value was found' });
  } else if (!primaryGstin.valid) {
    warnings.push({
      code: 'INVALID_GSTIN',
      message: `${primaryGstin.value} failed validation: ${primaryGstin.errors.map((error) => error.message).join('; ')}`,
    });
  }
  if (gstins.filter((candidate) => candidate.valid).length > 1) {
    warnings.push({
      code: 'MULTIPLE_GSTINS',
      message: `found ${gstins.filter((candidate) => candidate.valid).length} valid GSTINs; the first supplier-side one was selected`,
    });
  }

  const invoiceNumber = findInvoiceNumber(lines);
  if (!invoiceNumber) missing.push('invoiceNumber');

  const date = findDate(lines);
  if (!date) missing.push('invoiceDate');

  const taxableHit = amountAfterKeyword(lines, TAXABLE_KEYWORD);
  const totalHit = amountAfterKeyword(lines, TOTAL_KEYWORD, { exclude: TOTAL_EXCLUDE });
  const cgstHit = amountAfterKeyword(lines, /(?:\bCGST\b|CENTRAL\s+(?:TAX|GST))/i);
  const sgstHit = amountAfterKeyword(lines, /(?:\bSGST\b|\bUTGST\b|STATE\s*(?:TAX|GST))/i);
  const igstHit = amountAfterKeyword(lines, /(?:\bIGST\b|INTEGRATED\s*(?:TAX|GST))/i);
  const cessHit = amountAfterKeyword(lines, /\bCESS\b/i);
  const supplierName = findSupplierName(lines);

  const taxableValue = taxableHit?.value ?? null;
  const taxTotal =
    (cgstHit?.value ?? 0) + (sgstHit?.value ?? 0) + (igstHit?.value ?? 0) + (cessHit?.value ?? 0);
  let totalValue = totalHit?.value ?? null;
  let totalConfidence = totalHit ? 'high' : null;
  if (totalValue === null && taxableValue !== null && taxTotal > 0) {
    totalValue = Number((taxableValue + taxTotal).toFixed(2));
    totalConfidence = 'low';
    warnings.push({
      code: 'DERIVED_TOTAL',
      message: 'no total was printed; total is taxable value plus the taxes found',
    });
  }

  for (const key of ['taxableValue', 'totalValue']) {
    if ((key === 'taxableValue' ? taxableValue : totalValue) === null) missing.push(key);
  }

  if (
    totalValue !== null &&
    taxableValue !== null &&
    taxTotal > 0 &&
    Math.abs(totalValue - (taxableValue + taxTotal)) > 2
  ) {
    warnings.push({
      code: 'TOTAL_MISMATCH',
      message: `total ${totalValue} does not equal taxable ${taxableValue} plus tax ${taxTotal.toFixed(2)}`,
    });
  }

  const fields = {
    supplierGstin: primaryGstin
      ? {
          value: primaryGstin.value,
          confidence: primaryGstin.valid ? 'high' : 'low',
          evidence: { line: primaryGstin.line, text: primaryGstin.text },
          stateName: primaryGstin.stateName,
          pan: primaryGstin.pan,
        }
      : null,
    supplierName: field(supplierName?.value, supplierName?.confidence, evidenceOf(supplierName)),
    invoiceNumber: field(invoiceNumber?.value, invoiceNumber?.confidence, evidenceOf(invoiceNumber)),
    invoiceDate: field(date?.value, date?.confidence, evidenceOf(date)),
    taxableValue: field(taxableValue, taxableHit ? 'high' : null, evidenceOf(taxableHit)),
    cgst: field(cgstHit?.value, cgstHit ? 'high' : null, evidenceOf(cgstHit)),
    sgst: field(sgstHit?.value, sgstHit ? 'high' : null, evidenceOf(sgstHit)),
    igst: field(igstHit?.value, igstHit ? 'high' : null, evidenceOf(igstHit)),
    cess: field(cessHit?.value, cessHit ? 'high' : null, evidenceOf(cessHit)),
    totalValue: field(totalValue, totalConfidence, evidenceOf(totalHit)),
  };

  const high = Object.values(fields).filter((entry) => entry?.confidence === 'high').length;
  const filled = Object.values(fields).filter(Boolean).length;
  const confidence = high >= 5 ? 'high' : filled >= 4 ? 'medium' : 'low';

  return {
    valid: Boolean(primaryGstin?.valid || invoiceNumber || date),
    complete: missing.length === 0,
    confidence,
    fields,
    gstinCandidates: gstins.map((candidate) => ({
      value: candidate.value,
      valid: candidate.valid,
      stateName: candidate.stateName,
      line: candidate.line,
    })),
    missing,
    warnings,
    note:
      'Text only, with no OCR or PDF parsing. Check each field and its evidence line before importing. ' +
      'A missing field stays missing; it is never invented.',
  };
}
