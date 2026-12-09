/**
 * Realtime compliance state for a party.
 *
 * The client master says who a party is. This module says where that party
 * stands today: which statutory returns were due, which are filed or overdue,
 * what the electronic ledgers last showed, which notices are open, and how
 * fresh the last portal sync is.
 *
 * Facts come from the caller: filing records, ledger snapshots, notices and
 * sync records. Nothing is inferred from a GSTIN. A missing fact stays
 * "unknown" rather than being treated as compliant.
 *
 * Amounts here are rupee report figures, already rounded at their own
 * boundary. They are summed, never re-derived, so no tax arithmetic happens in
 * this module.
 */

import { dueDate, parseFp } from '../documents/common.js';
import { validateGstin } from './gstin.js';

export const COMPLIANCE_SOURCES = Object.freeze(['gsp', 'portal_import', 'manual', 'sandbox']);
export const LEDGER_KINDS = Object.freeze(['cash', 'credit', 'liability']);
export const NOTICE_STATUSES = Object.freeze(['open', 'replied', 'closed']);
export const SYNC_SCOPES = Object.freeze(['returns', 'ledgers', 'notices', 'full']);
export const RISK_LEVELS = Object.freeze(['healthy', 'watch', 'high']);

const DAY = 86_400_000;
const LEDGER_FIELDS = Object.freeze(['igst', 'cgst', 'sgst', 'cess', 'interest', 'penalty', 'fee', 'other']);

function text(value, max = 240) {
  const trimmed = String(value ?? '').trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
}

function isoDate(value) {
  if (!value) return null;
  const parsed = new Date(String(value).trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function timestamp(value) {
  if (!value) return null;
  const parsed = new Date(String(value).trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function rupees(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 0;
  const parsed = Number(String(value).replace(/[₹,\s]/g, ''));
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function normaliseEnum(value, allowed, fallback) {
  const candidate = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return allowed.includes(candidate) ? candidate : fallback;
}

/** `GSTR-1`, `gstr 1` and `GSTR1` are the same return. */
export function normaliseReturnType(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
}

function periodOf(value) {
  const iso = String(value ?? '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return `${iso.slice(5, 7)}${iso.slice(0, 4)}`;
  return /^\d{6}$/.test(iso) ? iso : null;
}

function monthStart(iso, months) {
  const date = new Date(`${iso}T00:00:00Z`);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)).toISOString().slice(0, 10);
}

function monthEnd(iso, months) {
  const date = new Date(`${iso}T00:00:00Z`);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0)).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / DAY);
}

/**
 * Normalise one electronic-ledger snapshot.
 *
 * @param {any} input
 */
export function buildLedgerSnapshot(input = {}) {
  const check = validateGstin(input.gstin ?? '');
  const errors = [...check.errors];
  const warnings = [];
  const kind = normaliseEnum(input.kind, LEDGER_KINDS, 'cash');
  const asOf = isoDate(input.asOf ?? input.date);
  if (!asOf) errors.push({ code: 'LEDGER_DATE', message: 'asOf must be a valid date' });

  const source = input.balances ?? input;
  const balances = {};
  for (const field of LEDGER_FIELDS) balances[field] = rupees(source[field]);
  const total = round2(LEDGER_FIELDS.reduce((sum, field) => sum + balances[field], 0));
  if (kind !== 'liability' && total < 0) {
    warnings.push({ code: 'NEGATIVE_BALANCE', message: `a ${kind} ledger balance is normally not negative; check the source download` });
  }

  return {
    valid: errors.length === 0,
    snapshot: {
      gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      kind,
      asOf,
      balances,
      total,
      source: normaliseEnum(input.source, COMPLIANCE_SOURCES, 'manual'),
      reference: text(input.reference, 80),
      recordedAt: timestamp(input.recordedAt) ?? new Date().toISOString(),
    },
    errors,
    warnings,
  };
}

/**
 * Normalise one demand or intimation notice.
 *
 * @param {any} input
 */
export function buildNotice(input = {}) {
  const check = validateGstin(input.gstin ?? '');
  const errors = [...check.errors];
  const warnings = [];
  const issuedAt = isoDate(input.issuedAt ?? input.date);
  if (!issuedAt) errors.push({ code: 'NOTICE_DATE', message: 'issuedAt must be a valid date' });
  const replyBy = isoDate(input.replyBy ?? input.dueDate);
  const status = normaliseEnum(input.status, NOTICE_STATUSES, 'open');
  if (status === 'open' && !replyBy) {
    warnings.push({ code: 'REPLY_DATE_MISSING', message: 'an open notice has no reply due date' });
  }
  const demand = rupees(input.demand ?? input.amount);
  if (!text(input.reference) && !text(input.subject)) {
    warnings.push({ code: 'NOTICE_REFERENCE_MISSING', message: 'record the notice reference or subject so it can be traced to the portal' });
  }

  return {
    valid: errors.length === 0,
    notice: {
      id: text(input.id, 80) ?? null,
      gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      reference: text(input.reference, 80),
      type: text(input.type, 40) ?? 'notice',
      subject: text(input.subject, 240),
      issuedAt,
      replyBy,
      status,
      demand,
      section: text(input.section, 40),
      notes: text(input.notes, 2000),
      source: normaliseEnum(input.source, COMPLIANCE_SOURCES, 'manual'),
      recordedAt: timestamp(input.recordedAt) ?? new Date().toISOString(),
    },
    errors,
    warnings,
  };
}

/**
 * Normalise one sync record: when data last came from a provider or an import,
 * what it covered, and whether the run finished.
 *
 * @param {any} input
 */
export function buildSyncRecord(input = {}) {
  const check = validateGstin(input.gstin ?? '');
  const errors = [...check.errors];
  const at = timestamp(input.at ?? input.syncedAt ?? input.lastSyncAt);
  if (!at) errors.push({ code: 'SYNC_TIME', message: 'at must be a valid timestamp' });
  const returnTypes = [...new Set((Array.isArray(input.returnTypes) ? input.returnTypes : []).map(normaliseReturnType).filter(Boolean))];
  const periods = [...new Set((Array.isArray(input.periods) ? input.periods : []).map((period) => String(period)).filter((period) => /^\d{6}$/.test(period)))];

  return {
    valid: errors.length === 0,
    record: {
      gstin: check.gstin ?? String(input.gstin ?? '').toUpperCase(),
      at,
      source: normaliseEnum(input.source, COMPLIANCE_SOURCES, 'manual'),
      scope: normaliseEnum(input.scope, SYNC_SCOPES, 'returns'),
      returnTypes,
      periods,
      status: String(input.status ?? 'complete').toLowerCase() === 'partial' ? 'partial' : 'complete',
      failures: Array.isArray(input.failures) ? input.failures.length : 0,
      reference: text(input.reference, 120),
      recordedAt: new Date().toISOString(),
    },
    errors,
  };
}

/**
 * Statutory return obligations whose due date falls in a window.
 *
 * This walks every period in the window rather than only the next few months,
 * so a party's recent past can be reported. It covers the regular, QRMP,
 * composition, ISD, TDS, TCS, non-resident and OIDAR schemes, and the annual
 * returns. Extension notifications are not applied.
 *
 * @param {any} client
 * @param {{ from?: string, to?: string, today?: string }} [options]
 */
export function obligationWindow(client = {}, options = {}) {
  const today = isoDate(options.today) ?? new Date().toISOString().slice(0, 10);
  const from = isoDate(options.from) ?? monthStart(today, -12);
  const to = isoDate(options.to) ?? monthEnd(today, 1);
  const scheme = client.scheme ?? 'regular';
  const turnover = Number(client.aggregateTurnover ?? 0);
  const qrmp = Boolean(client.qrmp);
  const rows = [];

  const push = (kind, period, due, label) => {
    if (!due || due < from || due > to) return;
    rows.push({ kind, period, dueDate: due, label });
  };

  const start = parseFp(periodOf(monthStart(from, -1)));
  const end = parseFp(periodOf(to));
  for (let index = start.year * 12 + start.month - 1; index <= end.year * 12 + end.month - 1; index += 1) {
    const period = `${String((index % 12) + 1).padStart(2, '0')}${Math.floor(index / 12)}`;
    const month = Number(period.slice(0, 2));
    const next = new Date(Date.UTC(Number(period.slice(2)), month, 1));
    const nextIso = (day) => new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), day)).toISOString().slice(0, 10);

    if (scheme === 'composition') {
      if (month % 3 === 0) push('CMP08', period, nextIso(18), 'Composition quarterly statement');
      continue;
    }
    if (scheme === 'regular') {
      if (qrmp && month % 3 !== 0) {
        push('GSTR1', period, nextIso(13), 'IFF (B2B only)');
      } else if (qrmp) {
        push('GSTR1', period, nextIso(13), 'Quarterly GSTR-1');
        push('GSTR3B', period, nextIso(turnover > 5_00_00_000 ? 24 : 22), 'Quarterly GSTR-3B');
      } else {
        push('GSTR1', period, nextIso(11), 'GSTR-1');
        push('GSTR3B', period, nextIso(turnover <= 5_00_00_000 ? 20 : turnover <= 20_00_00_000 ? 22 : 24), 'GSTR-3B');
      }
      continue;
    }
    if (scheme === 'isd') push('GSTR6', period, nextIso(13), 'ISD distribution return');
    else if (scheme === 'tds') push('GSTR7', period, nextIso(10), 'TDS return');
    else if (scheme === 'tcs') push('GSTR8', period, nextIso(10), 'TCS return');
    else if (scheme === 'non_resident') push('GSTR5', period, nextIso(20), 'Non-resident return');
    else if (scheme === 'oidar') push('GSTR5A', period, nextIso(20), 'OIDAR return');
  }

  const startYear = parseFp(periodOf(from)).year;
  const endYear = Number(parseFp(periodOf(to)).year);
  for (let year = startYear - 1; year <= endYear; year += 1) {
    if (scheme === 'composition') push('GSTR4', `${year}-${String((year + 1) % 100).padStart(2, '0')}`, `${year + 1}-04-30`, 'Composition annual return');
    if (scheme === 'regular' || scheme === 'isd') push('GSTR9', `${year}-${String((year + 1) % 100).padStart(2, '0')}`, `${year + 1}-12-31`, 'Annual return');
  }

  const seen = new Set();
  return rows
    .filter((row) => {
      const key = `${row.kind}|${row.period}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.kind.localeCompare(b.kind));
}

/** Status of one obligation given the recorded filings. */
function obligationStatus(obligation, filing, today) {
  if (!filing) return obligation.dueDate < today ? 'overdue' : 'pending';
  const status = String(filing.status ?? 'pending').toLowerCase();
  if (status === 'not_applicable') return 'not_applicable';
  if (status === 'filed') {
    const filedAt = isoDate(filing.filedAt);
    return filedAt && filedAt > obligation.dueDate ? 'filed_late' : 'filed';
  }
  if (status === 'late') return 'filed_late';
  return 'filed';
}

function filingIndex(filings = []) {
  const index = new Map();
  for (const filing of filings) {
    const type = normaliseReturnType(filing.returnType);
    if (!type) continue;
    const period = periodOf(filing.period) ?? String(filing.period ?? '');
    index.set(`${type}|${period}`, filing);
  }
  return index;
}

/** Accept either a normalised snapshot or a raw ledger row. */
function asLedgerSnapshot(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.balances && entry.kind) return entry;
  const built = buildLedgerSnapshot(entry);
  return built.valid || built.snapshot.asOf ? built.snapshot : null;
}

function asNotice(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return entry.issuedAt && entry.status ? entry : buildNotice(entry).notice;
}

function asSyncRecord(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return entry.at && entry.scope ? entry : buildSyncRecord(entry).record;
}

function latestByKind(snapshots = []) {
  const latest = {};
  for (const snapshot of snapshots) {
    const kind = snapshot.kind ?? 'cash';
    if (!latest[kind] || String(snapshot.asOf ?? '') > String(latest[kind].asOf ?? '')) latest[kind] = snapshot;
  }
  return latest;
}

function ledgerTotals(balances = {}) {
  return round2(LEDGER_FIELDS.reduce((sum, field) => sum + rupees(balances[field]), 0));
}

/** Age in hours between two timestamps, or null when unparseable. */
export function syncAgeHours(at, now = new Date().toISOString()) {
  const then = new Date(at);
  const current = new Date(now);
  if (Number.isNaN(then.getTime()) || Number.isNaN(current.getTime())) return null;
  return Math.round(((current - then) / 3_600_000) * 10) / 10;
}

/** @param {number | null} ageHours */
export function syncFreshness(ageHours, options = {}) {
  if (ageHours === null || ageHours === undefined) return 'never';
  if (ageHours < 0) return 'unknown';
  if (ageHours <= (options.freshHours ?? 24)) return 'fresh';
  if (ageHours <= (options.staleHours ?? 96)) return 'aging';
  return 'stale';
}

function riskOf(entry) {
  const reasons = [];
  if (entry.counts.overdue > 0) {
    reasons.push({ code: 'OVERDUE_FILINGS', weight: Math.min(50, entry.counts.overdue * 25), message: `${entry.counts.overdue} return(s) past their due date with no filing recorded` });
  }
  if (entry.notices.open > 0) {
    reasons.push({ code: 'OPEN_NOTICES', weight: Math.min(30, entry.notices.open * 15), message: `${entry.notices.open} notice(s) still open` });
  }
  if (entry.sync.freshness === 'never') reasons.push({ code: 'NEVER_SYNCED', weight: 10, message: 'no portal or import sync has been recorded' });
  else if (entry.sync.freshness === 'stale') reasons.push({ code: 'STALE_SYNC', weight: 8, message: `last sync was ${Math.floor((entry.sync.ageHours ?? 0) / 24)} day(s) ago` });
  if (entry.ledger.stale) reasons.push({ code: 'STALE_LEDGER', weight: 6, message: 'ledger snapshot is more than 30 days old' });
  if (entry.completeness.score < 100) reasons.push({ code: 'PROFILE_INCOMPLETE', weight: Math.round((100 - entry.completeness.score) / 10), message: `profile is ${entry.completeness.score}% complete` });
  const score = Math.min(100, reasons.reduce((sum, reason) => sum + reason.weight, 0));
  const level = score >= 50 ? 'high' : score > 0 ? 'watch' : 'healthy';
  return { score, level, reasons };
}

/**
 * Realtime compliance snapshot for one party.
 *
 * @param {any} client
 * @param {{
 *   filings?: any[],
 *   ledgers?: any[],
 *   notices?: any[],
 *   syncs?: any[],
 *   invoices?: any[],
 *   today?: string,
 *   from?: string,
 *   to?: string,
 * }} [input]
 */
export function partyCompliance(client = {}, input = {}) {
  const today = isoDate(input.today) ?? new Date().toISOString().slice(0, 10);
  const gstin = client.gstin ?? client.id ?? null;
  const filings = (input.filings ?? []).filter((filing) => !gstin || String(filing.gstin ?? '').toUpperCase() === String(gstin).toUpperCase());
  const index = filingIndex(filings);
  const obligations = obligationWindow(client, { from: input.from, to: input.to, today }).map((obligation) => {
    const filing = index.get(`${obligation.kind}|${obligation.period}`) ?? null;
    const status = obligationStatus(obligation, filing, today);
    return {
      ...obligation,
      status,
      daysLeft: daysBetween(today, obligation.dueDate),
      filedAt: filing ? isoDate(filing.filedAt) : null,
      arn: filing?.arn ?? filing?.ackNo ?? null,
      taxPaid: filing?.taxPaid === undefined || filing?.taxPaid === null ? null : rupees(filing.taxPaid),
    };
  });

  const counts = { filed: 0, filed_late: 0, overdue: 0, pending: 0, not_applicable: 0 };
  for (const obligation of obligations) counts[obligation.status] += 1;
  const assessed = counts.filed + counts.filed_late + counts.overdue;
  const complianceRate = assessed === 0 ? null : round2(((counts.filed + counts.filed_late) / assessed) * 100);
  const nextDue = obligations.find((obligation) => obligation.status === 'pending') ?? null;

  const ledgers = (input.ledgers ?? []).map(asLedgerSnapshot).filter(Boolean);
  const byKind = latestByKind(ledgers.filter((snapshot) => !gstin || String(snapshot.gstin ?? '').toUpperCase() === String(gstin).toUpperCase()));
  const asOfDates = Object.values(byKind).map((snapshot) => snapshot.asOf).filter(Boolean).sort();
  const ledgerAsOf = asOfDates.length ? asOfDates[asOfDates.length - 1] : null;
  const ledger = {
    asOf: ledgerAsOf,
    ageDays: ledgerAsOf ? daysBetween(ledgerAsOf, today) : null,
    stale: ledgerAsOf ? daysBetween(ledgerAsOf, today) > 30 : false,
    cash: byKind.cash ? { total: ledgerTotals(byKind.cash.balances), balances: byKind.cash.balances } : null,
    credit: byKind.credit ? { total: ledgerTotals(byKind.credit.balances), balances: byKind.credit.balances } : null,
    liability: byKind.liability ? { total: ledgerTotals(byKind.liability.balances), balances: byKind.liability.balances } : null,
  };

  const notices = (input.notices ?? []).map(asNotice).filter(Boolean).filter((notice) => !gstin || String(notice.gstin ?? '').toUpperCase() === String(gstin).toUpperCase());
  const openNotices = notices
    .filter((notice) => (notice.status ?? 'open') === 'open')
    .sort((a, b) => String(a.replyBy ?? '9999').localeCompare(String(b.replyBy ?? '9999')));
  const noticeState = {
    total: notices.length,
    open: openNotices.length,
    outstanding: round2(openNotices.reduce((sum, notice) => sum + rupees(notice.demand), 0)),
    nextReplyBy: openNotices.find((notice) => notice.replyBy)?.replyBy ?? null,
    items: openNotices.slice(0, 12),
  };

  const syncs = (input.syncs ?? []).map(asSyncRecord).filter(Boolean).filter((record) => !gstin || String(record.gstin ?? '').toUpperCase() === String(gstin).toUpperCase());  const latestSync = syncs.reduce((latest, record) => (!latest || String(record.at ?? '') > String(latest.at ?? '') ? record : latest), null);
  const ageHours = latestSync ? syncAgeHours(latestSync.at, `${today}T23:59:59Z`) : null;
  const sync = {
    lastSyncAt: latestSync?.at ?? null,
    source: latestSync?.source ?? null,
    scope: latestSync?.scope ?? null,
    status: latestSync?.status ?? null,
    ageHours,
    freshness: syncFreshness(ageHours),
    periods: latestSync?.periods ?? [],
    returnTypes: latestSync?.returnTypes ?? [],
    failures: latestSync?.failures ?? 0,
  };

  const invoices = (input.invoices ?? []).filter((invoice) => !gstin || String(invoice.supplierGstin ?? invoice.gstin ?? '').toUpperCase() === String(gstin).toUpperCase());
  const books = invoices.reduce(
    (acc, invoice) => {
      const totals = invoice.totals ?? {};
      acc.count += 1;
      acc.taxable += rupees(totals.taxableValue);
      acc.tax += rupees(totals.totalTax);
      acc.total += rupees(totals.grandTotal ?? totals.invoiceValue);
      const date = isoDate(invoice.invoiceDate);
      if (date && (!acc.lastInvoiceDate || date > acc.lastInvoiceDate)) acc.lastInvoiceDate = date;
      return acc;
    },
    { count: 0, taxable: 0, tax: 0, total: 0, lastInvoiceDate: null },
  );
  books.taxable = round2(books.taxable);
  books.tax = round2(books.tax);
  books.total = round2(books.total);

  const missing = [];
  if (!client.legalName) missing.push('Legal name');
  if (!client.registrationDate) missing.push('Registration date');
  if (!(client.addresses ?? []).some((address) => address.type === 'principal' && address.line1)) missing.push('Principal address');
  if (!(client.contacts ?? []).some((contact) => contact.email || contact.phone)) missing.push('Contact email or phone');
  if (client.aggregateTurnover === null || client.aggregateTurnover === undefined) missing.push('Aggregate turnover');
  if ((client.bankAccounts ?? []).length === 0) missing.push('Bank account');
  if ((client.signatories ?? []).length === 0) missing.push('Authorised signatory');
  const completeness = { score: Math.max(0, 100 - missing.reduce((sum, label) => sum + (label === 'Legal name' ? 15 : 10), 0)), missing };

  const entry = {
    gstin,
    name: client.legalName ?? client.tradeName ?? gstin,
    asOf: today,
    status: client.status ?? 'active',
    scheme: client.scheme ?? 'regular',
    stateCode: client.stateCode ?? null,
    obligations,
    counts,
    complianceRate,
    nextDue,
    ledger,
    notices: noticeState,
    sync,
    books,
    completeness,
  };
  entry.risk = riskOf(entry);
  return entry;
}

/**
 * Portfolio view across every client in the book.
 *
 * @param {{ clients?: any[], filings?: any[], ledgers?: any[], notices?: any[], syncs?: any[], invoices?: any[], today?: string }} [input]
 */
export function complianceDashboard(input = {}) {
  const clients = Array.isArray(input.clients) ? input.clients : [];
  const partyInput = {
    filings: input.filings,
    ledgers: input.ledgers,
    notices: input.notices,
    syncs: input.syncs,
    invoices: input.invoices,
    today: input.today,
  };
  const parties = clients.map((client) => partyCompliance(client, partyInput));
  const today = isoDate(input.today) ?? new Date().toISOString().slice(0, 10);

  const totals = {
    clients: parties.length,
    healthy: 0,
    watch: 0,
    high: 0,
    overdueFilings: 0,
    dueNext7: 0,
    openNotices: 0,
    outstandingDemand: 0,
    ledgerCash: 0,
    ledgerCredit: 0,
    staleSyncs: 0,
    neverSynced: 0,
    booksTaxable: 0,
    booksTax: 0,
  };
  const upcoming = [];
  for (const party of parties) {
    totals[party.risk.level] += 1;
    totals.overdueFilings += party.counts.overdue;
    totals.openNotices += party.notices.open;
    totals.outstandingDemand += party.notices.outstanding;
    totals.ledgerCash += party.ledger.cash?.total ?? 0;
    totals.ledgerCredit += party.ledger.credit?.total ?? 0;
    totals.booksTaxable += party.books.taxable;
    totals.booksTax += party.books.tax;
    if (party.sync.freshness === 'never') totals.neverSynced += 1;
    else if (party.sync.freshness === 'stale') totals.staleSyncs += 1;

    for (const obligation of party.obligations) {
      if (obligation.status !== 'pending') continue;
      if (obligation.daysLeft <= 7) totals.dueNext7 += 1;
      upcoming.push({
        gstin: party.gstin,
        name: party.name,
        kind: obligation.kind,
        period: obligation.period,
        label: obligation.label,
        dueDate: obligation.dueDate,
        daysLeft: obligation.daysLeft,
      });
    }
  }
  for (const key of ['outstandingDemand', 'ledgerCash', 'ledgerCredit', 'booksTaxable', 'booksTax']) totals[key] = round2(totals[key]);
  upcoming.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  return {
    asOf: today,
    totals,
    parties: parties
      .map((party) => ({
        gstin: party.gstin,
        name: party.name,
        status: party.status,
        scheme: party.scheme,
        complianceRate: party.complianceRate,
        counts: party.counts,
        nextDue: party.nextDue,
        openNotices: party.notices.open,
        syncFreshness: party.sync.freshness,
        lastSyncAt: party.sync.lastSyncAt,
        ledgerCash: party.ledger.cash?.total ?? null,
        ledgerCredit: party.ledger.credit?.total ?? null,
        books: party.books,
        risk: party.risk,
      }))
      .sort((a, b) => b.risk.score - a.risk.score || a.name.localeCompare(b.name)),
    upcoming: upcoming.slice(0, 50),
    attention: parties.filter((party) => party.risk.level !== 'healthy').sort((a, b) => b.risk.score - a.risk.score).slice(0, 20),
  };
}
