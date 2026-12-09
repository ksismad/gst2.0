/**
 * Arithmetic and tax-split checks over an IRP INV-01 payload.
 *
 * The IRP rejects a document whose lines do not add up. This module finds the
 * same problems before the payload is sent, and names the exact field so the
 * caller can fix the source rather than guess at a rejected document.
 *
 * Money is compared in rupees with a tolerance because a real invoice rounds
 * each line, each tax head and the invoice total independently. Comparisons
 * use a small epsilon so a delta of exactly the tolerance still passes.
 *
 * The tax-split check uses the place of supply, not the buyer's registered
 * state. Those differ for bill-to/ship-to, SEZ and some services; where the
 * document does not let this module decide, it says so instead of guessing.
 */

const EPSILON = 1e-9;
const DEFAULT_TOLERANCE = 1;

const ZERO_RATED_SUPPLY_TYPES = new Set(['EXPWP', 'EXPWOP', 'SEZWP', 'SEZWOP', 'DEXP']);

const ITEM_TOTAL_FORMULA = 'AssAmt + CgstAmt + SgstAmt + IgstAmt + CesAmt + StateCesAmt + OthChrg';
const INVOICE_TOTAL_FORMULA = 'AssVal + CgstVal + SgstVal + IgstVal + CesVal + StCesVal + RndOffAmt';

function amount(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function finding(field, check, severity, message, extra = {}) {
  return { field, check, severity, message, ...extra };
}

function compare(field, actual, expected, tolerance, check, formula, extra = {}) {
  const delta = round2(actual - expected);
  if (Math.abs(delta) <= tolerance + EPSILON) return null;
  const leaf = field.includes('.') ? field.slice(field.lastIndexOf('.') + 1) : field;
  return finding(
    field,
    check,
    'error',
    `${leaf} is ${round2(actual)} but ${formula} = ${round2(expected)} (delta ${delta} exceeds tolerance ${tolerance})`,
    { actual: round2(actual), expected: round2(expected), delta, formula },
  );
}

/**
 * Validate the arithmetic of a built e-invoice payload.
 *
 * @param {any} payload IRP INV-01 payload
 * @param {{ tolerance?: number }} [options]
 */
export function checkEInvoiceArithmetic(payload, options = {}) {
  const tolerance = Number.isFinite(options.tolerance) ? Math.max(0, options.tolerance) : DEFAULT_TOLERANCE;
  const errors = [];
  const warnings = [];
  const notes = [];

  if (!payload || typeof payload !== 'object') {
    return {
      valid: false,
      errors: [finding('', 'PAYLOAD', 'error', 'payload must be an object')],
      warnings,
      notes,
    };
  }

  const items = Array.isArray(payload.ItemList) ? payload.ItemList : [];
  const values = payload.ValDtls ?? {};

  // 1. Every line's total is its assessable value plus its own taxes and charges.
  items.forEach((item, index) => {
    const expected =
      amount(item.AssAmt) +
      amount(item.CgstAmt) +
      amount(item.SgstAmt) +
      amount(item.IgstAmt) +
      amount(item.CesAmt) +
      amount(item.StateCesAmt) +
      amount(item.OthChrg);
    const problem = compare(
      `ItemList[${index}].TotItemVal`,
      amount(item.TotItemVal),
      expected,
      tolerance,
      'item_total',
      ITEM_TOTAL_FORMULA,
    );
    if (problem) errors.push(problem);
  });

  // 2. The document total is the sum of the document-level heads and round-off.
  const expectedTotal =
    amount(values.AssVal) +
    amount(values.CgstVal) +
    amount(values.SgstVal) +
    amount(values.IgstVal) +
    amount(values.CesVal) +
    amount(values.StCesVal) +
    amount(values.RndOffAmt);
  const totalProblem = compare(
    'ValDtls.TotInvVal',
    amount(values.TotInvVal),
    expectedTotal,
    tolerance,
    'invoice_total',
    INVOICE_TOTAL_FORMULA,
  );
  if (totalProblem) errors.push(totalProblem);

  // 3. Every document-level head equals the sum of the same head across lines.
  const heads = [
    ['AssVal', 'AssAmt'],
    ['CgstVal', 'CgstAmt'],
    ['SgstVal', 'SgstAmt'],
    ['IgstVal', 'IgstAmt'],
    ['CesVal', 'CesAmt'],
    ['StCesVal', 'StateCesAmt'],
  ];
  for (const [totalField, itemField] of heads) {
    const expected = items.reduce((sum, item) => sum + amount(item[itemField]), 0);
    const problem = compare(
      `ValDtls.${totalField}`,
      amount(values[totalField]),
      expected,
      tolerance,
      'val_dtls_sum',
      `sum of ItemList[].${itemField}`,
    );
    if (problem) errors.push(problem);
  }

  // 4. Tax split per line, against the place of supply.
  const reverseCharge = payload.TranDtls?.RegRev === 'Y';
  const supplyType = String(payload.TranDtls?.SupTyp ?? '');
  const placeOfSupply = String(payload.BuyerDtls?.Pos ?? '');
  const sellerState = String(payload.SellerDtls?.Stcd ?? '');

  if (reverseCharge) {
    notes.push({
      field: 'TranDtls.RegRev',
      check: 'tax_split',
      severity: 'info',
      message:
        'Tax-split check skipped: reverse charge is Y, so the supplier does not put tax on the invoice face.',
    });
  } else if (ZERO_RATED_SUPPLY_TYPES.has(supplyType)) {
    notes.push({
      field: 'TranDtls.SupTyp',
      check: 'tax_split',
      severity: 'info',
      message: `Tax-split check skipped: ${supplyType} supplies are zero-rated or deemed exports with their own treatment.`,
    });
  } else if (!/^\d{2}$/.test(placeOfSupply)) {
    notes.push({
      field: 'BuyerDtls.Pos',
      check: 'tax_split',
      severity: 'info',
      message: 'Tax-split check skipped: place of supply is missing, so intra-state and inter-state cannot be decided.',
    });
  } else {
    const intra = sellerState === placeOfSupply && payload.TranDtls?.IgstOnIntra !== 'Y';

    // The document-level heads must agree with the same intra/inter decision.
    if (intra && amount(values.IgstVal) > tolerance + EPSILON) {
      errors.push(
        finding(
          'ValDtls.IgstVal',
          'tax_split',
          'error',
          'an intra-state invoice cannot carry IGST at the document level',
          { actual: round2(amount(values.IgstVal)) },
        ),
      );
    }
    if (!intra && (amount(values.CgstVal) > tolerance + EPSILON || amount(values.SgstVal) > tolerance + EPSILON)) {
      errors.push(
        finding(
          'ValDtls',
          'tax_split',
          'error',
          'an inter-state invoice cannot carry CGST or SGST at the document level',
          { actual: { cgst: round2(amount(values.CgstVal)), sgst: round2(amount(values.SgstVal)) } },
        ),
      );
    }

    items.forEach((item, index) => {
      const taxable = amount(item.AssAmt);
      const rate = amount(item.GstRt);
      if (taxable === 0) return;
      const expectations = intra
        ? [
            ['CgstAmt', (taxable * rate) / 2 / 100, 'AssAmt x GstRt / 2 / 100'],
            ['SgstAmt', (taxable * rate) / 2 / 100, 'AssAmt x GstRt / 2 / 100'],
            ['IgstAmt', 0, '0 (intra-state supply)'],
          ]
        : [
            ['CgstAmt', 0, '0 (inter-state supply)'],
            ['SgstAmt', 0, '0 (inter-state supply)'],
            ['IgstAmt', (taxable * rate) / 100, 'AssAmt x GstRt / 100'],
          ];
      for (const [field, expected, formula] of expectations) {
        const problem = compare(
          `ItemList[${index}].${field}`,
          amount(item[field]),
          expected,
          tolerance,
          'tax_split',
          formula,
        );
        if (problem) errors.push(problem);
      }

      // Cess is warning-only: compound and state-specific cess rates exist.
      const cessRate = amount(item.CesRt);
      if (cessRate > 0) {
        const expectedCess = (taxable * cessRate) / 100;
        const delta = round2(amount(item.CesAmt) - expectedCess);
        if (Math.abs(delta) > tolerance + EPSILON) {
          warnings.push(
            finding(
              `ItemList[${index}].CesAmt`,
              'cess',
              'warning',
              `CesAmt is ${round2(amount(item.CesAmt))} but AssAmt x CesRt / 100 = ${round2(expectedCess)}; confirm the cess basis`,
              { actual: round2(amount(item.CesAmt)), expected: round2(expectedCess), delta },
            ),
          );
        }
      } else if (amount(item.CesAmt) > 0) {
        warnings.push(
          finding(
            `ItemList[${index}].CesRt`,
            'cess',
            'warning',
            'CesAmt is charged but CesRt is zero or missing',
            { actual: round2(amount(item.CesAmt)) },
          ),
        );
      }
    });

    notes.push({
      field: 'BuyerDtls.Pos',
      check: 'tax_split',
      severity: 'info',
      message:
        'Tax split is checked against the place of supply. Bill-to/ship-to and special service rules are not modelled, so confirm those before relying on this check.',
    });
  }

  return { valid: errors.length === 0, errors, warnings, notes, tolerance };
}
