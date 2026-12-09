import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLedgerSnapshot,
  buildNotice,
  buildSyncRecord,
  complianceDashboard,
  obligationWindow,
  partyCompliance,
  normaliseReturnType,
  syncFreshness,
} from '../src/domain/compliance.js';
import { buildClient } from '../src/domain/client-master.js';

const GSTIN = '27AAGCB7383J1Z8';
const OTHER = '29AAACR5055K1Z3';

function client(overrides = {}) {
  return buildClient({
    gstin: GSTIN,
    legalName: 'Example Components Pvt Ltd',
    constitution: 'private_limited',
    scheme: 'regular',
    filingFrequency: 'monthly',
    registrationDate: '2021-04-01',
    aggregateTurnover: 3_50_00_000,
    addresses: [{ type: 'principal', line1: '12 MIDC Estate', city: 'Pune', stateCode: '27', pincode: '411001' }],
    contacts: [{ name: 'Asha Rao', email: 'asha@example.test', primary: true }],
    bankAccounts: [{ bankName: 'Example Bank', accountNumber: '123456789012', ifsc: 'EXAM0000123', primary: true }],
    signatories: [{ name: 'Asha Rao', designation: 'Director' }],
    ...overrides,
  }).client;
}

test('return types are compared without punctuation', () => {
  assert.equal(normaliseReturnType('gstr-3b'), 'GSTR3B');
  assert.equal(normaliseReturnType(' GSTR 1 '), 'GSTR1');
  assert.equal(normaliseReturnType(''), null);
});

test('monthly obligations cover the window and skip duplicates', () => {
  const rows = obligationWindow(client(), { from: '2026-12-01', to: '2027-01-31', today: '2026-12-09' });
  const gstr1 = rows.filter((row) => row.kind === 'GSTR1');
  assert.deepEqual(gstr1.map((row) => row.period), ['112026', '122026']);
  assert.equal(gstr1[0].dueDate, '2026-12-11');
  assert.equal(gstr1[1].dueDate, '2027-01-11');
  assert.equal(rows.find((row) => row.kind === 'GSTR3B' && row.period === '112026').dueDate, '2026-12-20');
  assert.equal(new Set(rows.map((row) => `${row.kind}|${row.period}`)).size, rows.length);
});

test('QRMP and composition follow their own cadence', () => {
  const qrmp = obligationWindow(client({ qrmp: true }), { from: '2026-10-01', to: '2027-01-31', today: '2026-12-09' });
  assert.ok(qrmp.some((row) => row.label === 'IFF (B2B only)' && row.period === '112026' && row.dueDate === '2026-12-13'));
  assert.ok(qrmp.some((row) => row.label === 'Quarterly GSTR-1' && row.period === '122026' && row.dueDate === '2027-01-13'));

  const composition = obligationWindow(client({ scheme: 'composition' }), { from: '2026-04-01', to: '2026-12-31', today: '2026-12-09' });
  const cmp08 = composition.filter((row) => row.kind === 'CMP08');
  assert.deepEqual(cmp08.map((row) => row.period), ['032026', '062026', '092026']);
  assert.equal(cmp08[1].dueDate, '2026-07-18');
  assert.ok(composition.some((row) => row.kind === 'GSTR4' && row.period === '2025-26' && row.dueDate === '2026-04-30'));
  assert.ok(composition.some((row) => row.kind === 'GSTR4'));
});

test('scheme-specific returns are produced', () => {
  for (const [scheme, kind] of [
    ['isd', 'GSTR6'],
    ['tds', 'GSTR7'],
    ['tcs', 'GSTR8'],
    ['non_resident', 'GSTR5'],
    ['oidar', 'GSTR5A'],
  ]) {
    const rows = obligationWindow(client({ scheme }), { from: '2026-11-01', to: '2026-11-30', today: '2026-12-09' });
    assert.ok(rows.some((row) => row.kind === kind), `${scheme} should produce ${kind}`);
  }
});

test('a missing filing is overdue, never treated as compliant', () => {
  const party = partyCompliance(client(), { today: '2026-12-09', from: '2026-09-01', to: '2026-12-31' });
  assert.equal(party.counts.filed, 0);
  assert.ok(party.counts.overdue > 0);
  assert.equal(party.complianceRate, 0);
  assert.ok(party.risk.reasons.some((reason) => reason.code === 'OVERDUE_FILINGS'));
});

test('a filing after its due date counts as late, not compliant', () => {
  const party = partyCompliance(client(), {
    today: '2026-12-09',
    from: '2026-10-01',
    to: '2026-10-31',
    filings: [
      { gstin: GSTIN, returnType: 'GSTR1', period: '092026', status: 'filed', filedAt: '2026-11-15' },
      { gstin: GSTIN, returnType: 'GSTR3B', period: '092026', status: 'filed', filedAt: '2026-10-19' },
    ],
  });
  const gstr1 = party.obligations.find((row) => row.kind === 'GSTR1');
  const gstr3b = party.obligations.find((row) => row.kind === 'GSTR3B');
  assert.equal(gstr1.status, 'filed_late');
  assert.equal(gstr3b.status, 'filed');
  assert.equal(party.complianceRate, 100);
});

test('filings for another GSTIN do not affect a party', () => {
  const party = partyCompliance(client(), {
    today: '2026-12-09',
    from: '2026-10-01',
    to: '2026-12-31',
    filings: [{ gstin: OTHER, returnType: 'GSTR1', period: '102026', status: 'filed', filedAt: '2026-11-11' }],
  });
  assert.equal(party.counts.filed, 0);
  assert.equal(party.obligations.find((row) => row.kind === 'GSTR1' && row.period === '102026').status, 'overdue');
});

test('ledger snapshot validates its date and totals rupee fields', () => {
  const built = buildLedgerSnapshot({ gstin: GSTIN, kind: 'credit', asOf: '2026-12-31', igst: '1000.50', cgst: 250, sgst: '250', cess: 0 });
  assert.equal(built.valid, true);
  assert.equal(built.snapshot.total, 1500.5);
  assert.equal(built.snapshot.kind, 'credit');
  assert.equal(buildLedgerSnapshot({ gstin: GSTIN, kind: 'tm' }).valid, false);

  const negative = buildLedgerSnapshot({ gstin: GSTIN, kind: 'cash', asOf: '2026-12-31', cgst: -100 });
  assert.ok(negative.warnings.some((warning) => warning.code === 'NEGATIVE_BALANCE'));
});

test('notice keeps its demand and flags an open notice with no reply date', () => {
  const built = buildNotice({ gstin: GSTIN, reference: 'DRC-01/2026/1', issuedAt: '2026-11-20', demand: '1,23,456.78' });
  assert.equal(built.valid, true);
  assert.equal(built.notice.demand, 123456.78);
  assert.equal(built.notice.status, 'open');
  assert.ok(built.warnings.some((warning) => warning.code === 'REPLY_DATE_MISSING'));
});

test('sync freshness is graded, not binary', () => {
  assert.equal(syncFreshness(null), 'never');
  assert.equal(syncFreshness(12), 'fresh');
  assert.equal(syncFreshness(48), 'aging');
  assert.equal(syncFreshness(240), 'stale');

  const built = buildSyncRecord({ gstin: GSTIN, at: '2026-12-09T06:00:00Z', scope: 'returns', returnTypes: ['gstr-1', 'GSTR3B'], periods: ['112026'] });
  assert.equal(built.valid, true);
  assert.deepEqual(built.record.returnTypes, ['GSTR1', 'GSTR3B']);
  assert.equal(buildSyncRecord({ gstin: GSTIN, at: 'not-a-date' }).valid, false);
});

test('party snapshot combines ledgers, notices, sync and books', () => {
  const party = partyCompliance(client(), {
    today: '2026-12-09',
    from: '2026-11-01',
    to: '2026-12-31',
    filings: [{ gstin: GSTIN, returnType: 'GSTR1', period: '112026', status: 'filed', filedAt: '2026-12-09', arn: 'AA271126000001' }],
    ledgers: [
      buildLedgerSnapshot({ gstin: GSTIN, asOf: '2026-12-01', cgst: 5000, sgst: 5000 }).snapshot,
      buildLedgerSnapshot({ gstin: GSTIN, kind: 'credit', asOf: '2026-12-05', igst: 12000 }).snapshot,
    ],
    notices: [buildNotice({ gstin: GSTIN, reference: 'DRC-01/1', issuedAt: '2026-12-01', replyBy: '2026-12-20', demand: 5000 }).notice],
    syncs: [buildSyncRecord({ gstin: GSTIN, at: '2026-12-09T02:00:00Z', scope: 'full', periods: ['112026'] }).record],
    invoices: [
      { supplierGstin: GSTIN, invoiceDate: '2026-12-02', totals: { taxableValue: 1000, totalTax: 180, grandTotal: 1180 } },
      { supplierGstin: GSTIN, invoiceDate: '2026-12-05', totals: { taxableValue: 2000, totalTax: 360, grandTotal: 2360 } },
      { supplierGstin: OTHER, invoiceDate: '2026-12-06', totals: { taxableValue: 9999, totalTax: 1799.82, grandTotal: 11798.82 } },
    ],
  });
  assert.equal(party.ledger.asOf, '2026-12-05');
  assert.equal(party.ledger.cash.total, 10000);
  assert.equal(party.ledger.credit.total, 12000);
  assert.equal(party.notices.open, 1);
  assert.equal(party.notices.outstanding, 5000);
  assert.equal(party.sync.freshness, 'fresh');
  assert.equal(party.books.count, 2);
  assert.equal(party.books.taxable, 3000);
  assert.equal(party.books.lastInvoiceDate, '2026-12-05');
  assert.notEqual(party.risk.level, 'healthy');
  assert.ok(party.risk.reasons.some((reason) => reason.code === 'OPEN_NOTICES'));
  assert.ok(party.risk.reasons.some((reason) => reason.code === 'OVERDUE_FILINGS'));
});

test('dashboard ranks risky parties and keeps the calendar across the book', () => {
  const healthy = client();
  const unhealthy = client({ gstin: OTHER, legalName: 'Example Buyer Trading Pvt Ltd', stateCode: undefined });
  const dashboard = complianceDashboard({
    clients: [healthy, unhealthy],
    today: '2026-12-09',
    filings: [{ gstin: GSTIN, returnType: 'GSTR1', period: '112026', status: 'filed', filedAt: '2026-12-09' }],
    syncs: [buildSyncRecord({ gstin: GSTIN, at: '2026-12-09T02:00:00Z' }).record],
    ledgers: [buildLedgerSnapshot({ gstin: GSTIN, asOf: '2026-12-01', cgst: 100 }).snapshot],
    notices: [buildNotice({ gstin: OTHER, reference: 'ASMT-10/1', issuedAt: '2026-12-01', demand: 2500 }).notice],
  });
  assert.equal(dashboard.totals.clients, 2);
  assert.equal(dashboard.totals.openNotices, 1);
  assert.equal(dashboard.totals.outstandingDemand, 2500);
  assert.equal(dashboard.totals.ledgerCash, 100);
  assert.ok(dashboard.totals.overdueFilings > 0);
  assert.ok(dashboard.totals.neverSynced >= 1);
  assert.equal(dashboard.parties[0].gstin, OTHER);
  assert.ok(dashboard.upcoming.every((entry) => entry.daysLeft >= 0 || entry.dueDate >= '2026-12-01'));
});
