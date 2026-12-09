import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateExposure, estimateReturnExposure } from '../src/domain/exposure.js';

test('a late GSTR-3B carries late fee and interest on the cash liability', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-3B',
    dueDate: '2026-11-20',
    filedAt: '2026-12-01',
    paidAt: '2026-12-01',
    cashPayable: { igst: 0, cgst: 5000, sgst: 5000, cess: 0 },
  }, { asOf: '2026-12-09' });
  assert.equal(row.status, 'filed_late');
  assert.equal(row.delayDays, 11);
  assert.equal(row.lateFee, 550);
  assert.equal(row.interest, 54.25);
  assert.equal(row.total, 604.25);
  assert.equal(row.complete, true);
});

test('a nil return uses the lower daily rate', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-1',
    dueDate: '2026-11-11',
    filedAt: '2026-11-20',
    nilReturn: true,
  }, { asOf: '2026-12-09' });
  assert.equal(row.delayDays, 9);
  assert.equal(row.lateFee, 180);
  assert.equal(row.interest, null);
  assert.equal(row.complete, false);
});

test('the late fee stops at its cap', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-3B',
    dueDate: '2026-01-20',
    filedAt: '2026-12-31',
    cashPayable: 1000,
  }, { asOf: '2027-01-01' });
  assert.equal(row.lateFee, 5000);
  assert.ok(row.notes.some((note) => note.code === 'CAP_APPLIED'));
});

test('the annual return is capped at a percentage of turnover', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-9',
    dueDate: '2026-12-31',
    filedAt: '2027-01-30',
    turnover: '1,00,00,000',
    cashPayable: 0,
  }, { asOf: '2027-02-01' });
  assert.equal(row.delayDays, 30);
  assert.equal(row.lateFee, 6000);
  assert.equal(row.interest, 0);

  const missing = estimateReturnExposure({
    kind: 'GSTR-9',
    dueDate: '2026-12-31',
    filedAt: '2027-01-30',
  }, { asOf: '2027-02-01' });
  assert.equal(missing.lateFee, null);
  assert.ok(missing.notes.some((note) => note.code === 'TURNOVER_REQUIRED'));
});

test('a missing cash liability leaves interest unknown rather than zero', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-3B',
    dueDate: '2026-11-20',
    filedAt: '2026-12-01',
  }, { asOf: '2026-12-09' });
  assert.equal(row.lateFee, 550);
  assert.equal(row.interest, null);
  assert.equal(row.total, null);
  assert.ok(row.notes.some((note) => note.code === 'CASH_LIABILITY_MISSING'));
});

test('an unfiled return keeps accruing and says so', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-3B',
    dueDate: '2026-11-20',
    cashPayable: 10000,
  }, { asOf: '2026-12-01' });
  assert.equal(row.status, 'overdue');
  assert.equal(row.delayDays, 11);
  assert.equal(row.interest, 54.25);
  assert.ok(row.notes.some((note) => note.code === 'STILL_ACCRUING'));
});

test('a future due date has no exposure even without a cash figure', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR3B',
    dueDate: '2026-12-20',
  }, { asOf: '2026-12-09' });
  assert.equal(row.status, 'not_due');
  assert.equal(row.lateFee, 0);
  assert.equal(row.interest, 0);
  assert.equal(row.total, 0);
  assert.equal(row.complete, true);
});

test('a return filed on time needs no cash figure to show zero interest', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR3B',
    dueDate: '2026-11-20',
    filedAt: '2026-11-18',
    nilReturn: true,
  }, { asOf: '2026-12-09' });
  assert.equal(row.status, 'filed');
  assert.equal(row.lateFee, 0);
  assert.equal(row.interest, 0);
  assert.equal(row.total, 0);
  assert.equal(row.complete, true);
});

test('a return kind without a default policy stays null', () => {
  const row = estimateReturnExposure({
    kind: 'CMP08',
    dueDate: '2026-10-18',
    filedAt: '2026-11-01',
    cashPayable: 5000,
  }, { asOf: '2026-12-09' });
  assert.equal(row.lateFee, null);
  assert.ok(row.notes.some((note) => note.code === 'NO_DEFAULT_POLICY'));
});

test('a policy override changes the arithmetic, not the facts', () => {
  const row = estimateReturnExposure({
    kind: 'GSTR-3B',
    dueDate: '2026-11-20',
    filedAt: '2026-12-01',
    paidAt: '2026-12-01',
    cashPayable: 10000,
  }, {
    asOf: '2026-12-09',
    policy: { interestRatePercent: 9, returns: { GSTR3B: { perDay: 25 } } },
  });
  assert.equal(row.lateFee, 275);
  assert.equal(row.interest, 27.12);
});

test('the portfolio total separates known from incomplete rows', () => {
  const result = estimateExposure({
    asOf: '2026-12-09',
    returns: [
      { kind: 'GSTR3B', dueDate: '2026-11-20', filedAt: '2026-12-01', paidAt: '2026-12-01', cashPayable: 10000 },
      { kind: 'GSTR1', dueDate: '2026-11-11', filedAt: '2026-11-12', nilReturn: true },
      { kind: 'GSTR1', dueDate: '2026-12-11' },
    ],
  });
  assert.equal(result.totals.known, 2);
  assert.equal(result.totals.incomplete, 1);
  assert.equal(result.totals.lateFee, 570);
  assert.equal(result.totals.interest, 54.25);
  assert.equal(result.totals.total, 624.25);
  assert.equal(result.totals.completeTotal, 604.25);
  assert.equal(result.policy.interestRatePercent, 18);
  assert.ok(result.sources.some((source) => source.code === 'INTEREST'));
});
