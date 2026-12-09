/**
 * Sales and tax reports derived from computed invoices.
 *
 * These are working registers, not statutory returns. They aggregate exact
 * paise facts and convert to rupees once at the edge, so totals agree with
 * the invoice engine and GSTR-1 to the paisa.
 */

import { toRupees } from '../domain/money.js';
import { computeInvoice } from '../domain/tax-engine.js';

function emptyBucket() {
  return { taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n, cess: 0n, total: 0n, count: 0 };
}

function add(bucket, totals) {
  bucket.taxable += totals.taxableValuePaise ?? 0n;
  bucket.cgst += totals.cgstPaise ?? 0n;
  bucket.sgst += totals.sgstPaise ?? 0n;
  bucket.igst += totals.igstPaise ?? 0n;
  bucket.cess += totals.cessPaise ?? 0n;
  bucket.total += totals.grandTotalPaise ?? 0n;
  bucket.count += 1;
}

function rupees(bucket) {
  return {
    count: bucket.count,
    taxableValue: toRupees(bucket.taxable),
    cgst: toRupees(bucket.cgst),
    sgst: toRupees(bucket.sgst),
    igst: toRupees(bucket.igst),
    cess: toRupees(bucket.cess),
    totalTax: toRupees(bucket.cgst + bucket.sgst + bucket.igst + bucket.cess),
    invoiceValue: toRupees(bucket.total),
  };
}

function compute(raw) {
  if (raw && raw.totals && Array.isArray(raw.lines) && raw.lines.every((line) => 'taxableValuePaise' in line)) return raw;
  return computeInvoice(raw);
}

/**
 * @param {any[]} invoices raw or already-computed invoices
 */
export function salesReport(invoices = []) {
  const errors = [];
  const totals = emptyBucket();
  const byRate = new Map();
  const byHsn = new Map();
  const byParty = new Map();
  const byType = new Map();
  const byMonth = new Map();
  let lineCount = 0;

  for (const [index, raw] of invoices.entries()) {
    let invoice;
    try {
      invoice = compute(raw);
    } catch (error) {
      errors.push({ index, code: 'COMPUTE', message: error.message });
      continue;
    }
    if (!invoice.valid) {
      errors.push({
        index,
        code: 'INVALID',
        message: `${invoice.invoiceNumber ?? `invoice ${index + 1}`} has validation errors`,
        details: invoice.errors,
      });
    }
    add(totals, invoice.totals);

    const typeKey = invoice.invoiceType ?? 'B2B';
    const typeBucket = byType.get(typeKey) ?? emptyBucket();
    add(typeBucket, invoice.totals);
    byType.set(typeKey, typeBucket);

    const partyKey = invoice.recipientGstin ?? 'B2C / unregistered';
    const partyBucket = byParty.get(partyKey) ?? { ...emptyBucket(), party: partyKey, name: invoice.recipientName ?? null };
    add(partyBucket, invoice.totals);
    byParty.set(partyKey, partyBucket);

    const monthKey = invoice.invoiceDate ? String(invoice.invoiceDate).slice(0, 7) : 'unknown';
    const monthBucket = byMonth.get(monthKey) ?? emptyBucket();
    add(monthBucket, invoice.totals);
    byMonth.set(monthKey, monthBucket);

    for (const line of invoice.lines) {
      lineCount += 1;
      const rateBucket = byRate.get(line.rate) ?? { ...emptyBucket(), rate: line.rate };
      rateBucket.taxable += line.taxableValuePaise;
      rateBucket.cgst += line.cgstPaise;
      rateBucket.sgst += line.sgstPaise;
      rateBucket.igst += line.igstPaise;
      rateBucket.cess += line.cessPaise;
      rateBucket.total += line.totalPaise;
      byRate.set(line.rate, rateBucket);

      const hsnKey = `${line.hsn ?? 'missing'}|${line.uqc ?? 'OTH'}`;
      const hsnBucket = byHsn.get(hsnKey) ?? {
        ...emptyBucket(),
        hsn: line.hsn ?? null,
        uqc: line.uqc ?? 'OTH',
        quantity: 0,
        description: line.description ?? '',
      };
      hsnBucket.taxable += line.taxableValuePaise;
      hsnBucket.cgst += line.cgstPaise;
      hsnBucket.sgst += line.sgstPaise;
      hsnBucket.igst += line.igstPaise;
      hsnBucket.cess += line.cessPaise;
      hsnBucket.total += line.totalPaise;
      hsnBucket.quantity += Number(line.quantity ?? 0);
      byHsn.set(hsnKey, hsnBucket);
    }
  }

  const rateRows = [...byRate.values()]
    .sort((a, b) => a.rate - b.rate)
    .map((bucket) => ({ rate: bucket.rate, ...rupees(bucket) }));

  const hsnRows = [...byHsn.values()]
    .sort((a, b) => String(a.hsn ?? '').localeCompare(String(b.hsn ?? '')))
    .map((bucket) => ({
      hsn: bucket.hsn,
      uqc: bucket.uqc,
      quantity: Number(bucket.quantity.toFixed(3)),
      description: bucket.description,
      taxableValue: toRupees(bucket.taxable),
      cgst: toRupees(bucket.cgst),
      sgst: toRupees(bucket.sgst),
      igst: toRupees(bucket.igst),
      cess: toRupees(bucket.cess),
      invoiceValue: toRupees(bucket.total),
    }));

  const partyRows = [...byParty.values()]
    .sort((a, b) => (a.taxable === b.taxable ? 0 : a.taxable > b.taxable ? -1 : 1))
    .map((bucket) => ({ party: bucket.party, name: bucket.name, ...rupees(bucket) }));

  const typeRows = [...byType.entries()].map(([type, bucket]) => ({ type, ...rupees(bucket) }));

  const monthRows = [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, bucket]) => ({ month, ...rupees(bucket) }));

  return {
    invoiceCount: totals.count,
    lineCount,
    valid: errors.length === 0,
    totals: rupees(totals),
    byRate: rateRows,
    byHsn: hsnRows,
    byParty: partyRows,
    byType: typeRows,
    byMonth: monthRows,
    errors,
  };
}
