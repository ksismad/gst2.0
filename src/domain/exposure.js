/**
 * Late-fee and interest exposure for returns that are late or still unfiled.
 *
 * This is an estimate, not a demand. It applies the general central-GST
 * figures for the two common failures:
 *
 *   - late fee under s.47 for furnishing a return after its due date, with the
 *     notified daily rate and cap;
 *   - interest under s.50 on tax that was payable in cash but not paid, running
 *     from the due date to the date it was paid.
 *
 * The rates, caps and day count are policy inputs, not facts embedded in a
 * filing. A call may override any of them. When a fact the calculation needs is
 * missing — the cash liability, a turnover for the annual-return cap, or a
 * policy for that return kind — the result says so and leaves the figure null
 * instead of assuming zero.
 *
 * All money arithmetic is integer paise. Public figures are rupee numbers.
 */

import { applyRate, divRoundHalfUp, toPaise, toRupees } from './money.js';

const DAY = 86_400_000;

/** Default policy, in rupees and percent. Override per call when needed. */
export const DEFAULT_EXPOSURE_POLICY = Object.freeze({
  interestRatePercent: 18,
  dayCount: 365,
  returns: {
    GSTR1: { perDay: 50, nilPerDay: 20, cap: 5000, nilCap: 2000 },
    IFF: { perDay: 50, nilPerDay: 20, cap: 5000, nilCap: 2000 },
    GSTR3B: { perDay: 50, nilPerDay: 20, cap: 5000, nilCap: 2000 },
    GSTR9: { perDay: 200, nilPerDay: 200, capRatePercent: 0.5 },
  },
});

const POLICY_SOURCES = Object.freeze([
  { code: 'LATE_FEE', section: 'CGST Act s.47', note: 'Daily late fee, subject to the notified cap.' },
  { code: 'INTEREST', section: 'CGST Act s.50', note: 'Interest on tax payable in cash that was paid late.' },
]);

function text(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

function isoDate(value) {
  if (!value) return null;
  const parsed = new Date(String(value).trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / DAY);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** A cash liability as a number of rupees, or null when it cannot be read. */
function cashRupees(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'object') {
    const heads = ['igst', 'cgst', 'sgst', 'cess'];
    if (!heads.some((head) => value[head] !== undefined)) return null;
    return heads.reduce((sum, head) => sum + Number(value[head] ?? 0), 0);
  }
  const parsed = Number(String(value).replace(/[₹,\s]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function normaliseKind(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
}

function policyFor(kind, overrides = {}) {
  const base = DEFAULT_EXPOSURE_POLICY.returns[kind];
  const override = overrides.returns?.[kind] ?? {};
  if (!base) {
    return override && Object.keys(override).length > 0 ? override : null;
  }
  return { ...base, ...override };
}

function positive(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Estimate late fee and interest for one return.
 *
 * @param {{
 *   kind: string,
 *   period?: string,
 *   dueDate: string,
 *   filedAt?: string,
 *   paidAt?: string,
 *   cashPayable?: number | { igst?: any, cgst?: any, sgst?: any, cess?: any },
 *   nilReturn?: boolean,
 *   turnover?: number | string,
 * }} entry
 * @param {{ asOf?: string, policy?: any }} [options]
 */
export function estimateReturnExposure(entry = {}, options = {}) {
  const asOf = isoDate(options.asOf) ?? new Date().toISOString().slice(0, 10);
  const kind = normaliseKind(entry.kind);
  const dueDate = isoDate(entry.dueDate);
  const filedAt = isoDate(entry.filedAt);
  const paidAt = isoDate(entry.paidAt);
  const nilReturn = Boolean(entry.nilReturn);
  const errors = [];
  const warnings = [];
  const notes = [];

  if (!kind) errors.push({ code: 'KIND_REQUIRED', message: 'kind is required, e.g. GSTR3B' });
  if (!dueDate) errors.push({ code: 'DUE_DATE', message: 'dueDate must be a valid date' });

  const result = {
    kind,
    period: text(entry.period),
    dueDate,
    filedAt,
    paidAt,
    nilReturn,
    status: null,
    delayDays: null,
    lateFee: null,
    interest: null,
    total: null,
    complete: false,
    cashPayable: null,
    errors,
    warnings,
    notes,
  };
  if (errors.length > 0) return result;

  const filedOnTime = filedAt !== null && filedAt <= dueDate;
  const filedLate = filedAt !== null && filedAt > dueDate;
  result.status = filedAt === null
    ? asOf > dueDate
      ? 'overdue'
      : 'not_due'
    : filedLate
      ? 'filed_late'
      : 'filed';

  const lateFeeEnd = filedAt ?? asOf;
  const delayDays = asOf <= dueDate && filedAt === null ? 0 : Math.max(0, daysBetween(dueDate, lateFeeEnd));
  result.delayDays = delayDays;

  const policy = policyFor(kind, options.policy);
  if (!policy) {
    notes.push({
      code: 'NO_DEFAULT_POLICY',
      message: `no default late-fee policy for ${kind}; pass policy.returns.${kind} to estimate it`,
    });
  } else if (delayDays === 0) {
    result.lateFee = 0;
  } else {
    const perDay = positive(nilReturn ? policy.nilPerDay ?? policy.perDay : policy.perDay, null);
    let capPaise = null;
    if (policy.capRatePercent !== undefined) {
      const turnover = cashRupees(entry.turnover);
      if (turnover === null) {
        notes.push({
          code: 'TURNOVER_REQUIRED',
          message: `${kind} late fee is capped at a percentage of turnover; pass turnover to estimate it`,
        });
      } else {
        capPaise = applyRate(toPaise(turnover), policy.capRatePercent);
      }
    } else {
      const cap = positive(nilReturn ? policy.nilCap ?? policy.cap : policy.cap, null);
      capPaise = cap === null ? null : toPaise(cap);
    }

    if (perDay === null) {
      notes.push({ code: 'RATE_MISSING', message: `no daily late fee for ${kind}` });
    } else if (capPaise === null) {
      notes.push({ code: 'CAP_UNKNOWN', message: `cap for ${kind} is unknown, so late fee is left null` });
    } else {
      const accrued = BigInt(delayDays) * toPaise(perDay);
      result.lateFee = toRupees(accrued < capPaise ? accrued : capPaise);
      if (accrued > capPaise) {
        notes.push({ code: 'CAP_APPLIED', message: `late fee capped at ₹${toRupees(capPaise)}` });
      }
    }
  }

  const cash = cashRupees(entry.cashPayable);
  result.cashPayable = cash === null ? null : round2(cash);
  if (cash === null) {
    notes.push({
      code: 'CASH_LIABILITY_MISSING',
      message: 'cashPayable is required for interest; pass the net cash liability after set-off',
    });
  } else {
    const interestEnd = paidAt ?? filedAt ?? asOf;
    const interestDays = Math.max(0, daysBetween(dueDate, interestEnd));
    const rate = positive(options.policy?.interestRatePercent, DEFAULT_EXPOSURE_POLICY.interestRatePercent);
    const dayCount = Math.max(1, positive(options.policy?.dayCount, DEFAULT_EXPOSURE_POLICY.dayCount));
    if (interestDays === 0 || cash === 0) {
      result.interest = 0;
    } else {
      const rateMilli = BigInt(Math.round(rate * 1000));
      const interestPaise = divRoundHalfUp(
        toPaise(cash) * rateMilli * BigInt(interestDays),
        100_000n * BigInt(dayCount),
      );
      result.interest = toRupees(interestPaise);
      if (!paidAt && filedAt) {
        notes.push({
          code: 'PAYMENT_DATE_ASSUMED',
          message: 'paidAt was not supplied; interest is calculated to the filing date',
        });
      }
      if (!paidAt && !filedAt) {
        notes.push({
          code: 'STILL_ACCRUING',
          message: 'return is still unfiled; interest is calculated to asOf and keeps accruing',
        });
      }
    }
  }

  if (filedOnTime && result.interest === 0) {
    result.complete = true;
  }
  const known = [result.lateFee, result.interest].filter((value) => value !== null);
  result.complete = known.length === 2;
  result.total = result.complete ? round2(known[0] + known[1]) : null;

  if (result.status === 'not_due' && result.lateFee === 0 && result.interest === 0) {
    result.complete = true;
    result.total = 0;
  }

  return result;
}

/**
 * Estimate exposure across a set of returns and total what is known.
 *
 * @param {{ returns?: any[], asOf?: string, policy?: any }} [input]
 */
export function estimateExposure(input = {}) {
  const asOf = isoDate(input.asOf) ?? new Date().toISOString().slice(0, 10);
  const returns = Array.isArray(input.returns) ? input.returns : [];
  const rows = returns.map((entry) => estimateReturnExposure(entry, { asOf, policy: input.policy }));

  const totals = {
    lateFee: 0,
    interest: 0,
    total: 0,
    completeTotal: 0,
    known: 0,
    incomplete: 0,
    overdue: 0,
  };
  for (const row of rows) {
    if (row.lateFee !== null) totals.lateFee += row.lateFee;
    if (row.interest !== null) totals.interest += row.interest;
    if (row.total !== null) totals.completeTotal += row.total;
    if (row.complete) totals.known += 1;
    else totals.incomplete += 1;
    if (row.status === 'overdue') totals.overdue += 1;
  }
  totals.lateFee = round2(totals.lateFee);
  totals.interest = round2(totals.interest);
  // "total" is every known component, including a late fee whose interest is
  // still unknown. completeTotal is the narrower figure that only adds rows
  // where both components are known.
  totals.total = round2(totals.lateFee + totals.interest);
  totals.completeTotal = round2(totals.completeTotal);

  return {
    asOf,
    rows,
    totals,
    policy: {
      interestRatePercent: positive(input.policy?.interestRatePercent, DEFAULT_EXPOSURE_POLICY.interestRatePercent),
      dayCount: Math.max(1, positive(input.policy?.dayCount, DEFAULT_EXPOSURE_POLICY.dayCount)),
      returns: {
        ...DEFAULT_EXPOSURE_POLICY.returns,
        ...(input.policy?.returns ?? {}),
      },
    },
    sources: POLICY_SOURCES,
    note:
      'Estimate only, using the general central-GST late-fee and interest figures. ' +
      'Confirm the notification for the period, the state and any amnesty before paying. ' +
      'A null figure means a fact or policy was missing, never that nothing is due.',
  };
}
