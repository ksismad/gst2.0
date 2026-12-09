/**
 * Exact money arithmetic for GST documents.
 *
 * All internal amounts are integer paise (BigInt) so that
 * `19.99 * 18%` never drifts. Public results expose rupee numbers with at
 * most two decimals.
 */

/** @typedef {bigint} Paise */

/**
 * Parse a decimal string or finite number into a scaled integer.
 * Rejects values with more precision than the target scale instead of
 * silently rounding, so callers decide when rounding happens.
 *
 * @param {string | number} value
 * @param {number} scale decimal places (1..6)
 * @param {string} [field] field name for error messages
 * @returns {bigint}
 */
export function parseScaled(value, scale, field = 'value') {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
    throw new RangeError(`scale must be an integer between 0 and 6, got ${scale}`);
  }
  let text;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${field} must be a finite number`);
    text = value.toFixed(scale);
  } else if (typeof value === 'string') {
    text = value.trim();
    if (text === '') throw new TypeError(`${field} must not be empty`);
  } else {
    throw new TypeError(`${field} must be a string or number, got ${typeof value}`);
  }

  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) {
    throw new TypeError(`${field} must be a plain decimal number, got ${JSON.stringify(value)}`);
  }
  const fraction = match[3] ?? '';
  if (fraction.length > scale) {
    throw new RangeError(`${field} allows at most ${scale} decimal places, got ${JSON.stringify(value)}`);
  }
  const digits = `${match[1] ?? ''}${match[2]}${fraction.padEnd(scale, '0')}`;
  return BigInt(digits);
}

/** @param {string | number} value @returns {bigint} paise */
export function toPaise(value, field = 'amount') {
  return parseScaled(value, 2, field);
}

/** Quantity with up to three decimals (e.g. 1.250 kg). */
export function toMilli(value, field = 'quantity') {
  return parseScaled(value, 3, field);
}

/** @param {bigint} numerator @param {bigint} denominator */
export function divRoundHalfUp(numerator, denominator) {
  if (denominator <= 0n) throw new RangeError('denominator must be positive');
  if (numerator >= 0n) return (numerator + denominator / 2n) / denominator;
  return -((-numerator + denominator / 2n) / denominator);
}

/**
 * value * multiplier / divisor, rounded half-up. Used for quantity pricing
 * (milli-units) without floating point.
 * @param {bigint | number} value
 * @param {bigint | number} multiplier
 * @param {bigint | number} divisor
 */
export function mulDivRound(value, multiplier, divisor) {
  return divRoundHalfUp(BigInt(value) * BigInt(multiplier), BigInt(divisor));
}

/**
 * Apply a percentage rate to a paise amount with half-up rounding.
 * The rate itself is parsed at three decimals, covering 0.25%, 1.5%, etc.
 *
 * @param {bigint} paise
 * @param {string | number} ratePercent
 * @returns {bigint}
 */
export function applyRate(paise, ratePercent) {
  const rateMilli = parseScaled(ratePercent, 3, 'rate');
  if (rateMilli < 0n) throw new RangeError('rate must not be negative');
  if (rateMilli > 100_000n) throw new RangeError('rate must not exceed 100%');
  return divRoundHalfUp(paise * rateMilli, 100_000n);
}

/**
 * Apply a rate split into `divisor` equal parts (for CGST/SGST halves).
 * Each part is rounded independently, which is what a tax invoice does.
 *
 * @param {bigint} paise
 * @param {string | number} ratePercent
 * @param {number} divisor
 * @returns {bigint}
 */
export function applyRateDivided(paise, ratePercent, divisor) {
  if (!Number.isInteger(divisor) || divisor < 1) throw new RangeError('divisor must be a positive integer');
  const rateMilli = parseScaled(ratePercent, 3, 'rate');
  return divRoundHalfUp(paise * rateMilli, 100_000n * BigInt(divisor));
}

/**
 * Round paise to the nearest whole rupee, half-up (CGST Act s.170).
 * @param {bigint} paise
 * @returns {bigint}
 */
export function roundToRupee(paise) {
  return divRoundHalfUp(paise, 100n) * 100n;
}

/** @param {Array<bigint>} values @returns {bigint} */
export function sum(values) {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

/** Rupee number for JSON, always 2 decimals when serialised. */
export function toRupees(paise) {
  return Number(paise) / 100;
}

/** @param {bigint} paise */
export function formatINR(paise, { symbol = false, grouping = true } = {}) {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = abs / 100n;
  const fraction = String(abs % 100n).padStart(2, '0');
  let whole = String(rupees);
  if (grouping) {
    const last3 = whole.slice(-3);
    const rest = whole.slice(0, -3);
    whole = rest === '' ? last3 : `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
  }
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${whole}.${fraction}`;
}

/** @param {bigint | null | undefined} paise */
export function nullableRupees(paise) {
  return paise === null || paise === undefined ? 0 : toRupees(paise);
}
