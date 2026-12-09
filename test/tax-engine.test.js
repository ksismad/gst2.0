import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInvoice, computeLine, GstValidationError, summariseByRate } from '../src/domain/tax-engine.js';
import { applyRate, formatINR, roundToRupee, toPaise, toRupees } from '../src/domain/money.js';
import { generateGstin } from '../src/domain/gstin.js';
import { determinePlaceOfSupply, classifySupply } from '../src/domain/place-of-supply.js';

const SUPPLIER = generateGstin('27', 'AAGCB7383J');
const BUYER_IN = generateGstin('27', 'AAACR5055K');
const BUYER_OUT = generateGstin('29', 'AAACR5055K');

test('money keeps exact paise and rounds half up', () => {
  assert.equal(toPaise('19.99'), 1999n);
  assert.equal(toPaise(0.1), 10n);
  assert.equal(toRupees(1999n), 19.99);
  assert.equal(applyRate(100000n, 18), 18000n);
  assert.equal(applyRate(999n, 18), 180n); // 179.82 -> 180
  assert.equal(roundToRupee(118050n), 118100n);
  assert.equal(formatINR(123456789n, { symbol: true }), '₹12,34,567.89');
  assert.throws(() => toPaise('1.234'), /at most 2 decimal places/);
});

test('intra-state line splits CGST and SGST at half the rate each', () => {
  const line = computeLine({ unitPrice: '1000', rate: 18, hsn: '8471' }, { classification: 'intra' });
  assert.equal(line.taxableValuePaise, 100000n);
  assert.equal(line.cgstPaise, 9000n);
  assert.equal(line.sgstPaise, 9000n);
  assert.equal(line.igstPaise, 0n);
  assert.equal(line.totalPaise, 118000n);
  assert.equal(line.cgst, 90);
});

test('inter-state line carries IGST and no CGST/SGST', () => {
  const line = computeLine({ unitPrice: 1000, rate: 18 }, { classification: 'inter' });
  assert.equal(line.igstPaise, 18000n);
  assert.equal(line.cgstPaise, 0n);
  assert.equal(line.totalPaise, 118000n);
});

test('cess applies on the taxable value, not on tax', () => {
  const line = computeLine({ unitPrice: 1000, rate: 28, cessRate: 12 }, { classification: 'inter' });
  assert.equal(line.igstPaise, 28000n);
  assert.equal(line.cessPaise, 12000n);
  assert.equal(line.totalPaise, 140000n);
});

test('percentage and amount discounts reduce the taxable value', () => {
  const percent = computeLine({ unitPrice: 1000, discount: 10, discountType: 'percent', rate: 18 }, { classification: 'intra' });
  assert.equal(percent.taxableValuePaise, 90000n);
  assert.equal(percent.cgstPaise, 8100n);

  const amount = computeLine({ unitPrice: 1000, discount: '50.50', rate: 18 }, { classification: 'intra' });
  assert.equal(amount.taxableValuePaise, 94950n);
});

test('tax-inclusive pricing backs out the taxable value', () => {
  const line = computeLine({ unitPrice: '1180.00', rate: 18, taxIncluded: true }, { classification: 'intra' });
  assert.equal(line.taxableValuePaise, 100000n);
  assert.equal(line.cgstPaise, 9000n);
  assert.equal(line.sgstPaise, 9000n);
  assert.equal(line.totalPaise, 118000n);
});

test('tax-inclusive odd amounts and cess-only lines still add up', () => {
  const gst = computeLine(
    { unitPrice: '1121.37', rate: 18, cessRate: 12, taxIncluded: true },
    { classification: 'intra' },
  );
  assert.equal(gst.totalPaise, gst.grossAmountPaise);
  assert.equal(gst.taxableValuePaise + gst.totalTaxPaise, gst.grossAmountPaise);

  const cessOnly = computeLine(
    { unitPrice: '1121.37', rate: 0, cessRate: 12, taxIncluded: true },
    { classification: 'intra' },
  );
  assert.equal(cessOnly.cgstPaise, 0n);
  assert.equal(cessOnly.sgstPaise, 0n);
  assert.equal(cessOnly.igstPaise, 0n);
  assert.ok(cessOnly.cessPaise > 0n);
  assert.equal(cessOnly.totalPaise, cessOnly.grossAmountPaise);
});

test('quantity uses three-decimal milli-units', () => {
  const line = computeLine({ quantity: '1.250', unitPrice: '80.00', rate: 5 }, { classification: 'intra' });
  assert.equal(line.grossAmountPaise, 10000n);
  assert.equal(line.taxableValuePaise, 10000n);
});

test('invoice totals, classification and round-off are consistent', () => {
  const invoice = computeInvoice({
    invoiceNumber: 'INV-1',
    invoiceDate: '2026-07-15',
    invoiceType: 'B2B',
    supplierGstin: SUPPLIER,
    recipientGstin: BUYER_OUT,
    recipientName: 'Buyer',
    placeOfSupply: '29',
    lines: [{ description: 'Widget', hsn: '8471', quantity: 2, unitPrice: '500.00', rate: 18 }],
  });
  assert.equal(invoice.valid, true, JSON.stringify(invoice.errors));
  assert.equal(invoice.classification, 'inter');
  assert.equal(invoice.totals.cgstPaise, 0n);
  assert.equal(invoice.totals.igstPaise, 18000n);
  assert.equal(invoice.totals.grandTotalPaise, 118000n);
  assert.equal(invoice.totals.roundOffPaise, 0n);
});

test('round-off is a whole-rupee adjustment', () => {
  const invoice = computeInvoice({
    invoiceType: 'B2C',
    supplierGstin: SUPPLIER,
    placeOfSupply: '27',
    lines: [{ unitPrice: '999.99', rate: 18 }],
  });
  const before = invoice.totals.taxableValuePaise + invoice.totals.totalTaxPaise;
  assert.equal(invoice.totals.grandTotalPaise % 100n, 0n);
  assert.equal(invoice.totals.grandTotalPaise, roundToRupee(before));
  assert.equal(invoice.totals.roundOffPaise, invoice.totals.grandTotalPaise - before);
});

test('B2B without a recipient GSTIN is an error, B2C is not', () => {
  const base = {
    supplierGstin: SUPPLIER,
    placeOfSupply: '27',
    invoiceNumber: 'INV-2',
    invoiceDate: '2026-07-15',
    lines: [{ unitPrice: 100, rate: 18 }],
  };
  const b2b = computeInvoice({ ...base, invoiceType: 'B2B' });
  assert.equal(b2b.valid, false);
  assert.ok(b2b.errors.some((error) => error.code === 'RECIPIENT_GSTIN'));
  const b2c = computeInvoice({ ...base, invoiceType: 'B2C' });
  assert.equal(b2c.valid, true);
  assert.equal(b2c.classification, 'intra');
});

test('supplier state is derived from a valid supplier GSTIN', () => {
  const invoice = computeInvoice({
    invoiceType: 'B2C',
    supplierGstin: SUPPLIER,
    recipientState: '27',
    lines: [{ unitPrice: 100, rate: 18 }],
  });
  assert.equal(invoice.supplierState, '27');
  assert.equal(invoice.placeOfSupply.code, '27');
});

test('place of supply rules pick the documented basis', () => {
  assert.equal(
    determinePlaceOfSupply({ supplierState: '27', recipientState: '29', recipientRegistered: true, goods: false }).basis,
    'IGST s.12(2)(a): registered recipient location',
  );
  assert.equal(
    determinePlaceOfSupply({ supplierState: '27', recipientState: '29', goods: true }).basis,
    'IGST s.10(1)(a): recipient location as delivery destination',
  );
  assert.equal(
    determinePlaceOfSupply({ supplierState: '27', goods: false, recipientRegistered: true }).confident,
    false,
  );
  assert.equal(classifySupply('27', '29'), 'inter');
  assert.equal(classifySupply('27', '27'), 'intra');
  assert.equal(classifySupply(null, '27'), null);
});

test('rate summary groups lines by rate', () => {
  const lines = [
    computeLine({ unitPrice: 100, rate: 18 }, { classification: 'intra' }),
    computeLine({ unitPrice: 100, rate: 18 }, { classification: 'intra' }),
    computeLine({ unitPrice: 100, rate: 5 }, { classification: 'intra' }),
  ];
  const summary = summariseByRate(lines);
  assert.equal(summary.length, 2);
  const byRate = new Map(summary.map((row) => [row.rate, row.taxableValuePaise]));
  assert.equal(byRate.get(18), 20000n);
  assert.equal(byRate.get(5), 10000n);
});

test('non-standard rates warn without blocking', () => {
  const invoice = computeInvoice({
    invoiceType: 'B2C',
    supplierGstin: SUPPLIER,
    placeOfSupply: '27',
    lines: [{ unitPrice: 100, rate: 17 }],
  });
  assert.equal(invoice.valid, true);
  assert.ok(invoice.lines[0].warnings.some((warning) => warning.code === 'NON_STANDARD_RATE'));
});

test('exports default the place of supply to Other Country', () => {
  const invoice = computeInvoice({
    invoiceType: 'EXPORT_WP',
    supplierGstin: SUPPLIER,
    lines: [{ unitPrice: 1000, rate: 0 }],
  });
  assert.equal(invoice.placeOfSupply.code, '96');
  assert.equal(invoice.classification, 'inter');
});

test('invoice output survives jsonSafe round-trips', async () => {
  const { jsonSafe } = await import('../src/documents/common.js');
  const invoice = computeInvoice({
    invoiceType: 'B2C',
    supplierGstin: SUPPLIER,
    placeOfSupply: '27',
    lines: [{ unitPrice: 100, rate: 18 }],
  });
  const roundTrip = JSON.parse(JSON.stringify(jsonSafe(invoice)));
  assert.equal(roundTrip.totals.grandTotalPaise, '11800');
});

test('invalid structural input fails fast', () => {
  assert.throws(() => computeInvoice({}), GstValidationError);
  assert.throws(
    () => computeInvoice({ invoiceType: 'B2C', supplierGstin: SUPPLIER, placeOfSupply: '27', lines: [] }),
    /at least one line/,
  );
  assert.throws(
    () => computeInvoice({ invoiceType: 'B2C', supplierGstin: SUPPLIER, lines: [{ unitPrice: 100, rate: 18 }] }),
    /place of supply/,
  );
});
