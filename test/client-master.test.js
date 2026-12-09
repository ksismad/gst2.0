import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildClient,
  clientCompleteness,
  clientDueDates,
  clientDashboard,
  clientsFromRows,
  clientsToCsv,
  mergeClient,
} from '../src/domain/client-master.js';

const GSTIN = '27AAGCB7383J1Z8';

function fullClient(overrides = {}) {
  return {
    gstin: GSTIN,
    legalName: 'Example Components Pvt Ltd',
    tradeName: 'Example Components',
    constitution: 'private_limited',
    status: 'active',
    scheme: 'regular',
    filingFrequency: 'monthly',
    registrationDate: '2021-04-01',
    aggregateTurnover: 3_50_00_000,
    addresses: [
      {
        type: 'principal',
        line1: '12 MIDC Estate',
        city: 'Pune',
        stateCode: '27',
        pincode: '411001',
      },
    ],
    contacts: [{ name: 'Asha Rao', designation: 'Finance head', email: 'asha@example.test', phone: '+91 20 1234 5678', primary: true }],
    bankAccounts: [{ bankName: 'Example Bank', accountNumber: '123456789012', ifsc: 'EXAM0000123', primary: true }],
    signatories: [{ name: 'Asha Rao', designation: 'Director', pan: 'ABCDE1234F' }],
    ...overrides,
  };
}

test('client identity, PAN and state come from the GSTIN', () => {
  const result = buildClient(fullClient());
  assert.equal(result.valid, true);
  assert.equal(result.client.gstin, GSTIN);
  assert.equal(result.client.pan, 'AAGCB7383J');
  assert.equal(result.client.stateCode, '27');
  assert.equal(result.client.stateName, 'Maharashtra');
  assert.equal(result.client.entityType, 'Company');
});

test('invalid GSTIN fails and keeps the explicit errors', () => {
  const result = buildClient(fullClient({ gstin: '27AAGCB7383J1Z9' }));
  assert.equal(result.valid, false);
  assert.equal(result.errors[0].code, 'CHECKSUM');
});

test('completeness explains what is missing instead of guessing', () => {
  const client = buildClient(fullClient({ contacts: [], bankAccounts: [], signatories: [] })).client;
  const completeness = clientCompleteness(client);
  assert.equal(completeness.complete, false);
  assert.ok(completeness.missing.includes('Contact person'));
  assert.ok(completeness.missing.includes('Bank account'));
  assert.ok(completeness.score < 100);
});

test('a complete client scores 100', () => {
  const client = buildClient(fullClient()).client;
  assert.equal(clientCompleteness(client).score, 100);
});

test('scheme warnings are explicit, not silent eligibility decisions', () => {
  const composition = buildClient(fullClient({ scheme: 'composition', aggregateTurnover: 2_00_00_000 }));
  assert.ok(composition.warnings.some((warning) => warning.code === 'COMPOSITION_LIMIT'));

  const qrmp = buildClient(fullClient({ qrmp: true, aggregateTurnover: 6_00_00_000 }));
  assert.ok(qrmp.warnings.some((warning) => warning.code === 'QRMP_TURNOVER'));
});

test('e-invoice defaults from turnover but can be overridden', () => {
  const high = buildClient(fullClient({ aggregateTurnover: 5_00_00_000 })).client;
  assert.equal(high.eInvoice, true);
  const optedOut = buildClient(fullClient({ aggregateTurnover: 5_00_00_000, eInvoice: false })).client;
  assert.equal(optedOut.eInvoice, false);
});

test('due dates follow the client scheme', () => {
  const regular = buildClient(fullClient()).client;
  const regularDates = clientDueDates(regular, { from: '2026-12-09', days: 60 });
  assert.ok(regularDates.some((entry) => entry.kind === 'GSTR1' && entry.dueDate === '2027-01-11'));
  assert.ok(regularDates.some((entry) => entry.kind === 'GSTR3B' && entry.dueDate === '2027-01-20'));

  const qrmp = buildClient(fullClient({ qrmp: true })).client;
  const qrmpDates = clientDueDates(qrmp, { from: '2026-12-09', days: 150 });
  assert.ok(qrmpDates.some((entry) => entry.label === 'IFF (B2B only)' && entry.dueDate === '2027-02-13'));
  assert.ok(qrmpDates.some((entry) => entry.label === 'Quarterly GSTR-1' && entry.dueDate === '2027-01-13'));

  const composition = buildClient(fullClient({ scheme: 'composition', filingFrequency: 'annual' })).client;
  const compositionDates = clientDueDates(composition, { from: '2026-12-09', days: 200 });
  assert.ok(compositionDates.some((entry) => entry.kind === 'CMP08'));
  assert.ok(compositionDates.some((entry) => entry.kind === 'GSTR4'));

  const window = clientDueDates(regular, { from: '2026-12-09', days: 30 });
  for (const entry of window) {
    assert.ok(entry.dueDate >= '2026-12-09' && entry.dueDate <= '2027-01-08', `${entry.kind} ${entry.dueDate} outside the window`);
  }
});

test('CSV import and export round-trip the master', () => {
  const csv = [
    'gstin,legalName,tradeName,constitution,status,scheme,aggregateTurnover,registrationDate,address1,city,pincode,contactName,email,phone',
    `${GSTIN},Example Components Pvt Ltd,Example Components,private_limited,active,regular,3500000,2021-04-01,12 MIDC Estate,Pune,411001,Asha Rao,asha@example.test,+91 20 1234 5678`,
  ].join('\n');
  const rows = csv.split('\n').map((line) => line.split(','));
  const parsed = clientsFromRows(rows);
  assert.equal(parsed.clients.length, 1);
  assert.equal(parsed.clients[0].gstin, GSTIN);
  assert.equal(parsed.clients[0].addresses[0].city, 'Pune');
  assert.equal(parsed.clients[0].contacts[0].email, 'asha@example.test');

  const exported = clientsToCsv(parsed.clients);
  assert.match(exported, /gstin,legalName/);
  assert.match(exported, new RegExp(GSTIN));
  assert.match(exported, /Example Components Pvt Ltd/);
});

test('merge keeps local contacts and timestamps when an incoming row is sparse', () => {
  const existing = buildClient(fullClient()).client;
  const incoming = buildClient({ gstin: GSTIN, legalName: 'Example Components Pvt Ltd', contacts: [], addresses: [] }).client;
  const merged = mergeClient(existing, incoming);
  assert.equal(merged.createdAt, existing.createdAt);
  assert.equal(merged.addresses.length, 1);
  assert.equal(merged.contacts.length, 1);
  assert.equal(merged.legalName, 'Example Components Pvt Ltd');
});

test('dashboard aggregates book value and upcoming dates per client', () => {
  const client = buildClient(fullClient()).client;
  const invoices = [
    { supplierGstin: GSTIN, invoiceDate: '2026-12-01', totals: { taxableValue: 1000, totalTax: 180, grandTotal: 1180 } },
    { supplierGstin: GSTIN, invoiceDate: '2026-12-05', totals: { taxableValue: 2000, totalTax: 360, grandTotal: 2360 } },
  ];
  const dashboard = clientDashboard({ clients: [client], invoices, today: '2026-12-09' });
  assert.equal(dashboard.totals.clients, 1);
  assert.equal(dashboard.totals.invoiceCount, 2);
  assert.equal(dashboard.totals.taxableValue, 3000);
  assert.equal(dashboard.totals.tax, 540);
  assert.equal(dashboard.clients[0].invoices.count, 2);
  assert.ok(dashboard.upcoming.length > 0);
});
