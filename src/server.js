#!/usr/bin/env node
/**
 * Local HTTP API for the toolkit.
 *
 * Binds to loopback by default. It is a local service: there is no
 * multi-tenant auth, no credential storage, and no filing on your behalf.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateGstin, generateGstin } from './domain/gstin.js';
import { STATES } from './domain/states.js';
import { defaultHsnIndex, SAMPLE_DATA_NOTICE } from './domain/rates.js';
import { computeInvoice, GstValidationError } from './domain/tax-engine.js';
import { buildGstr1, validateGstr1 } from './documents/gstr1.js';
import { importGstr1 } from './documents/gstr1-import.js';
import { buildGstr3b, computeLiability } from './documents/gstr3b.js';
import { dueDate } from './documents/common.js';
import { parseCsv, parseInvoiceCsv } from './documents/csv.js';
import { partiesFromRows, buildParty } from './domain/party.js';
import {
  buildClient,
  clientsFromRows,
  clientsToCsv,
  clientDashboard,
  clientDueDates,
  clientCompleteness,
  CLIENT_STATUSES,
  CONSTITUTIONS,
  SCHEMES,
  FILING_FREQUENCIES,
  ADDRESS_TYPES,
  COMPLETENESS_FIELDS,
} from './domain/client-master.js';
import {
  buildLedgerSnapshot,
  buildNotice,
  buildSyncRecord,
  partyCompliance,
  complianceDashboard,
  obligationWindow,
  COMPLIANCE_SOURCES,
  LEDGER_KINDS,
  NOTICE_STATUSES,
  SYNC_SCOPES,
} from './domain/compliance.js';
import { salesReport } from './documents/reports.js';
import { reconcile2b, planIms } from './documents/recon.js';
import { parsePurchaseCsv } from './documents/purchase-import.js';
import { extractInvoiceText } from './documents/extract.js';
import { checkEInvoiceArithmetic } from './documents/einvoice-check.js';
import { DEFAULT_EXPOSURE_POLICY, estimateExposure } from './domain/exposure.js';
import { syncReturns } from './documents/sync.js';
import {
  GST_FORMS,
  FORM_SET_NOTICE,
  findForm,
  groupedForms,
  UPLOADABLE_RETURN_TYPES,
  DOWNLOADABLE_RETURN_TYPES,
  BUILDERS,
} from './documents/catalog.js';
import { buildGstr9, reconcileGstr9c } from './documents/annual.js';
import { SPECIAL_BUILDERS } from './documents/special.js';
import { createFileArchive } from './storage/archive.js';
import { IrpClient } from './providers/irp.js';
import { EwbClient } from './providers/ewb.js';
import { GstnClient } from './providers/gstn.js';
import { GstApiError } from './providers/http.js';
import { sourceRoot } from './paths.js';

const MAX_BODY = 8 * 1024 * 1024;

const PUBLIC_DIR = join(sourceRoot(), 'public');
const ASSETS = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/ui', ['index.html', 'text/html; charset=utf-8']],
  ['/ui/', ['index.html', 'text/html; charset=utf-8']],
  ['/ui/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/ui/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/ui/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

async function serveAsset(response, name, type) {
  let body;
  try {
    body = await readFile(join(PUBLIC_DIR, name));
  } catch {
    return fail(response, 404, 'ASSET_NOT_FOUND', `no bundled asset named ${name}`);
  }
  response.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  return response.end(body);
}

const json = (value) => JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item));

function send(response, status, body) {
  const text = json(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  response.end(text);
}

function fail(response, status, code, message, details) {
  send(response, status, { error: { code, message, ...(details === undefined ? {} : { details }) } });
}

function sendText(response, status, text, type, filename) {
  response.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(text),
    ...(filename ? { 'content-disposition': `attachment; filename="${filename}"` } : {}),
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  response.end(text);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('request body exceeds 8 MB'), { statusCode: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { statusCode: 400 });
  }
}

function irpFromEnv() {
  const env = process.env;
  if (!env.GST_IRP_BASE_URL || !env.GST_IRP_CLIENT_ID || !env.GST_IRP_CLIENT_SECRET || !env.GST_IRP_USERNAME || !env.GST_IRP_PASSWORD || !env.GST_IRP_APP_KEY) {
    return null;
  }
  return new IrpClient({
    baseUrl: env.GST_IRP_BASE_URL,
    credentials: {
      clientId: env.GST_IRP_CLIENT_ID,
      clientSecret: env.GST_IRP_CLIENT_SECRET,
      username: env.GST_IRP_USERNAME,
      password: env.GST_IRP_PASSWORD,
      appKey: env.GST_IRP_APP_KEY,
    },
    encryption: env.GST_IRP_ENCRYPTION === '1',
  });
}

function ewbFromEnv() {
  const env = process.env;
  if (!env.GST_EWB_BASE_URL || !env.GST_EWB_USERNAME || !env.GST_EWB_PASSWORD || !env.GST_EWB_APP_KEY) return null;
  return new EwbClient({
    baseUrl: env.GST_EWB_BASE_URL,
    credentials: { username: env.GST_EWB_USERNAME, password: env.GST_EWB_PASSWORD, appKey: env.GST_EWB_APP_KEY },
  });
}

/** One provider client per process; sessions are held in memory only. */
let gstnClient = null;

function gstnFromEnv() {
  if (gstnClient) return gstnClient;
  const env = process.env;
  if (!env.GST_GSP_BASE_URL || !env.GST_GSP_CLIENT_ID || !env.GST_GSP_CLIENT_SECRET) return null;
  gstnClient = new GstnClient({
    baseUrl: env.GST_GSP_BASE_URL,
    credentials: {
      clientId: env.GST_GSP_CLIENT_ID,
      clientSecret: env.GST_GSP_CLIENT_SECRET,
      appKey: env.GST_GSP_APP_KEY,
    },
    paths: gspPathsFromEnv(env.GST_GSP_PATHS),
  });
  return gstnClient;
}

/**
 * Optional endpoint overrides for a provider whose paths differ, as JSON:
 *   {"token":"/oauth/token","sessions":"/taxpayer/sessions",
 *    "sessionById":"/taxpayer/sessions/{id}",
 *    "returnByPeriod":"/returns/{type}/{period}"}
 * Paths are templates; functions cannot be expressed in an env var.
 */
function gspPathsFromEnv(text) {
  if (!text) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GstApiError('GST_GSP_PATHS is not valid JSON', { code: 'GSP_CONFIG' });
  }
  const expand = (template, values) =>
    String(template).replace(/\{(\w+)\}/g, (_match, key) => encodeURIComponent(values[key] ?? ''));
  const paths = {};
  if (parsed.token) paths.token = String(parsed.token);
  if (parsed.sessions) paths.sessions = String(parsed.sessions);
  if (parsed.sessionById) paths.sessionById = (id) => expand(parsed.sessionById, { id });
  if (parsed.returnByPeriod) paths.returnByPeriod = (type, period) => expand(parsed.returnByPeriod, { type, period });
  return paths;
}

let gstnArchiveInstance = null;
function gstnArchive() {
  gstnArchiveInstance ??= createFileArchive({ root: process.env.GST_ARCHIVE_DIR || 'data/gstn' });
  return gstnArchiveInstance;
}

/**
 * Serverless filesystems are read-only and ephemeral. Vercel sets VERCEL=1, so
 * the sync still returns documents inline but skips the disk archive unless the
 * deployment mounts writable storage and sets GST_ARCHIVE_DISABLE=0.
 */
function archiveWritable() {
  if (process.env.GST_ARCHIVE_DISABLE === '1') return false;
  if (process.env.GST_ARCHIVE_DISABLE === '0') return true;
  if (process.env.GST_ARCHIVE_DIR) return true;
  return !process.env.VERCEL;
}

function gspNotConfigured(response) {
  return fail(
    response,
    501,
    'GSP_NOT_CONFIGURED',
    'portal automation requires a licensed GSP/ASP API, not a portal password',
    'Set GST_GSP_BASE_URL, GST_GSP_CLIENT_ID and GST_GSP_CLIENT_SECRET from your provider. The taxpayer authorises the connection with the provider; this tool never accepts a gst.gov.in password or CAPTCHA. Without a provider, download returns from the portal and import the JSON.',
  );
}

function asInvoice(body) {
  return body?.invoice ?? body;
}

function preparedInvoice(input) {
  if (input && input.totals && Array.isArray(input.lines) && input.lines.every((line) => 'taxableValuePaise' in line)) {
    return input;
  }
  return computeInvoice(input);
}

async function handle(request, response) {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = request.method ?? 'GET';

  if (method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, x-api-token, authorization',
      'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
    });
    return response.end();
  }

  // Provider routes spend real credentials, so they can be locked with one env
  // var when the workbench is deployed publicly. Everything else stays open.
  const providerRoute =
    path.startsWith('/api/v1/gstn/') || path.startsWith('/api/v1/einvoice') || path === '/api/v1/ewaybill';
  const requiredToken = process.env.GST_API_TOKEN;
  if (requiredToken && providerRoute) {
    const header = request.headers['x-api-token'];
    const bearer = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const supplied = Array.isArray(header) ? header[0] : header;
    if ((supplied || bearer) !== requiredToken) {
      return fail(
        response,
        401,
        'API_TOKEN_REQUIRED',
        'provider routes are protected',
        'Send the value of GST_API_TOKEN in the x-api-token header. The workbench asks for it on the Portal tab.',
      );
    }
  }

  if (method === 'GET' && path === '/healthz') {
    return send(response, 200, {
      status: 'ok',
      service: 'gst-forge',
      providers: { irp: Boolean(irpFromEnv()), ewb: Boolean(ewbFromEnv()), gsp: Boolean(gstnFromEnv()) },
      providerRoutesProtected: Boolean(process.env.GST_API_TOKEN),
      hsnData: 'sample',
    });
  }

  if (method === 'GET' && path === '/api/v1/features') {
    return send(response, 200, {
      service: 'gst-forge',
      version: '0.1.0',
      implemented: {
        gstinValidation: 'checksum, state, PAN structure',
        taxEngine: 'intra/inter split, cess, reverse charge, tax-inclusive lines, round-off',
        gstr1: 'b2b, b2cl, b2cs, exp, cdnr, cdnur, nil, hsn, doc_issue',
        gstr1Import: 'downloaded GSTR-1 JSON summary with section counts, tax totals and HSN/amendment checks',
        gstr3b: '3.1, 4, 5 plus s.49 ITC set-off',
        einvoice: 'IRP client and e-invoice 1.1 payload builder',
        ewaybill: 'EWB client and road payload builder',
        hsn: 'longest-prefix lookup with importable dataset',
        clientMaster:
          'GSTIN-validated client records with constitution, scheme, contacts, addresses, banks, signatories, completeness scoring, compliance due dates, dashboard aggregation and CSV import/export',
        reports: 'sales, rate-wise, HSN, party, type and month summaries',
        gstr2bReconciliation:
          '2B vs purchase books with exact-then-normalised invoice matching, per-field tolerance, duplicate detection, credit/debit notes, ITC availability and IMS plan',
        registerImport: 'sales-register and purchase-register CSV to computed/reconcilable rows',
        invoiceExtraction: 'text-only invoice field extraction with confidence, evidence lines and explicit missing fields',
        einvoiceArithmetic: 'IRP payload arithmetic, document-head sums and place-of-supply tax split with named field paths',
        complianceExposure: 'late-fee and interest estimates from return due dates, filing dates and net cash liability, with an overridable policy',
        gstnSession: 'licensed GSP token session, return download and upload',
        gstnSync: 'bulk pull by period, optional draft upload and local archive',
        formsCatalog: 'public GST form set with who/frequency/purpose/due and build/download/upload support',
        gstr9: 'GSTR-9 annual preparation tables 4, 5, 6, 7, 8, 9, 14 and 18',
        gstr9c: 'GSTR-9C turnover, tax and ITC reconciliation workpaper',
        specialReturns: 'GSTR-4, CMP-08, GSTR-6, GSTR-7, GSTR-8, ITC-04, PMT-06 and DRC-03 preparation',
      },
      notImplemented: {
        filing: 'final filing stays on gst.gov.in or with the GSP',
        imsActions: 'IMS action plan only; no IMS API calls',
        dynamicViews: 'GSTR-2A is provider-side and read-only; use GSTR-2B reconciliation',
      },
      notices: [SAMPLE_DATA_NOTICE],
    });
  }

  if (method === 'GET' && path === '/api/v1/states') {
    return send(response, 200, { states: STATES });
  }

  if (method === 'GET' && path.startsWith('/api/v1/hsn/')) {
    const code = decodeURIComponent(path.slice('/api/v1/hsn/'.length));
    const index = defaultHsnIndex();
    let match;
    try {
      match = index.lookup(code);
    } catch (error) {
      return fail(response, 400, 'HSN_CODE', error.message);
    }
    if (!match) return fail(response, 404, 'HSN_NOT_FOUND', `no entry for ${code} in the loaded dataset`);
    return send(response, 200, { input: code, ...match, notice: SAMPLE_DATA_NOTICE });
  }

  if (method === 'POST' && path === '/api/v1/gstin/validate') {
    const body = await readBody(request);
    const gstin = body.gstin ?? body;
    if (typeof gstin !== 'string') return fail(response, 400, 'GSTIN_REQUIRED', 'body.gstin must be a string');
    return send(response, 200, validateGstin(gstin));
  }

  if (method === 'POST' && path === '/api/v1/gstin/generate') {
    const body = await readBody(request);
    try {
      const gstin = generateGstin(body.stateCode, body.pan, body.suffix);
      return send(response, 200, { gstin, ...validateGstin(gstin) });
    } catch (error) {
      return fail(response, 400, 'GSTIN_GENERATE', error.message);
    }
  }

  if (method === 'POST' && path === '/api/v1/parties/validate') {
    const body = await readBody(request);
    const result = buildParty(body.party ?? body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/parties/import') {
    const body = await readBody(request);
    if (typeof body.csv !== 'string') return fail(response, 400, 'CSV_REQUIRED', 'body.csv must be a CSV string');
    const parsed = partiesFromRows(parseCsv(body.csv));
    return send(response, 200, { ...parsed, count: parsed.parties.length });
  }

  if (method === 'GET' && path === '/api/v1/clients/schema') {
    return send(response, 200, {
      statuses: CLIENT_STATUSES,
      constitutions: CONSTITUTIONS,
      schemes: SCHEMES,
      filingFrequencies: FILING_FREQUENCIES,
      addressTypes: ADDRESS_TYPES,
      completenessFields: COMPLETENESS_FIELDS,
    });
  }

  if (method === 'POST' && path === '/api/v1/clients/validate') {
    const body = await readBody(request);
    const result = buildClient(body.client ?? body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/clients/import') {
    const body = await readBody(request);
    if (typeof body.csv !== 'string') return fail(response, 400, 'CSV_REQUIRED', 'body.csv must be a CSV string');
    const parsed = clientsFromRows(parseCsv(body.csv));
    return send(response, 200, { ...parsed, count: parsed.clients.length });
  }

  if (method === 'POST' && path === '/api/v1/clients/export') {
    const body = await readBody(request);
    const clients = Array.isArray(body.clients) ? body.clients : [];
    if (clients.length === 0) return fail(response, 400, 'CLIENTS_REQUIRED', 'body.clients must be a non-empty array');
    return sendText(response, 200, clientsToCsv(clients), 'text/csv; charset=utf-8', 'gst-clients.csv');
  }

  if (method === 'POST' && path === '/api/v1/clients/dashboard') {
    const body = await readBody(request);
    if (!Array.isArray(body.clients)) return fail(response, 400, 'CLIENTS_REQUIRED', 'body.clients must be an array');
    return send(response, 200, clientDashboard(body));
  }

  if (method === 'POST' && path === '/api/v1/clients/due-dates') {
    const body = await readBody(request);
    const client = body.client ?? body;
    return send(response, 200, { client: client.gstin ?? null, dueDates: clientDueDates(client, body) });
  }

  if (method === 'POST' && path === '/api/v1/clients/completeness') {
    const body = await readBody(request);
    return send(response, 200, clientCompleteness(body.client ?? body));
  }

  if (method === 'GET' && path === '/api/v1/compliance/schema') {
    return send(response, 200, {
      sources: COMPLIANCE_SOURCES,
      ledgerKinds: LEDGER_KINDS,
      noticeStatuses: NOTICE_STATUSES,
      syncScopes: SYNC_SCOPES,
      obligationStates: ['filed', 'filed_late', 'overdue', 'pending', 'not_applicable'],
      freshness: ['fresh', 'aging', 'stale', 'never', 'unknown'],
      riskLevels: ['healthy', 'watch', 'high'],
      exposure: {
        defaultPolicy: DEFAULT_EXPOSURE_POLICY,
        note: 'Late fee under s.47 and interest under s.50 are estimates. Override the policy per call and confirm the notification before paying.',
      },
      notes: 'Compliance facts come from a licensed GSP session, a portal JSON import or manual entry. Nothing here is fetched from gst.gov.in.',
    });
  }

  if (method === 'POST' && path === '/api/v1/compliance/party') {
    const body = await readBody(request);
    if (!body.client || typeof body.client !== 'object') return fail(response, 400, 'CLIENT_REQUIRED', 'body.client must be a client record');
    return send(response, 200, partyCompliance(body.client, body));
  }

  if (method === 'POST' && path === '/api/v1/compliance/dashboard') {
    const body = await readBody(request);
    if (!Array.isArray(body.clients)) return fail(response, 400, 'CLIENTS_REQUIRED', 'body.clients must be an array');
    return send(response, 200, complianceDashboard(body));
  }

  if (method === 'POST' && path === '/api/v1/compliance/obligations') {
    const body = await readBody(request);
    const client = body.client ?? body;
    return send(response, 200, { client: client.gstin ?? null, obligations: obligationWindow(client, body) });
  }

  if (method === 'POST' && path === '/api/v1/compliance/ledger') {
    const body = await readBody(request);
    const result = buildLedgerSnapshot(body.ledger ?? body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/compliance/notice') {
    const body = await readBody(request);
    const result = buildNotice(body.notice ?? body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/compliance/sync-record') {
    const body = await readBody(request);
    const result = buildSyncRecord(body.sync ?? body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/compliance/exposure') {
    const body = await readBody(request);
    if (!Array.isArray(body.returns)) return fail(response, 400, 'RETURNS_REQUIRED', 'body.returns must be an array of return periods');
    return send(response, 200, estimateExposure(body));
  }

  if (method === 'POST' && path === '/api/v1/import/invoices/csv') {
    const body = await readBody(request);
    if (typeof body.csv !== 'string') return fail(response, 400, 'CSV_REQUIRED', 'body.csv must be a CSV string');
    const parsed = parseInvoiceCsv(body.csv);
    const invoices = [];
    const errors = [...parsed.errors];
    for (const [index, raw] of parsed.invoices.entries()) {
      try {
        invoices.push({ invoice: raw, computed: computeInvoice(raw) });
      } catch (error) {
        errors.push({ row: index + 1, code: error.code ?? 'COMPUTE', message: error.message, details: error.details });
      }
    }
    return send(response, 200, { count: invoices.length, invoices, errors });
  }

  if (method === 'POST' && path === '/api/v1/import/purchases/csv') {
    const body = await readBody(request);
    if (typeof body.csv !== 'string') return fail(response, 400, 'CSV_REQUIRED', 'body.csv must be a CSV string');
    const parsed = parsePurchaseCsv(body.csv);
    return send(response, parsed.valid ? 200 : 422, parsed);
  }

  if (method === 'POST' && path === '/api/v1/extract/invoice-text') {
    const body = await readBody(request);
    if (typeof body.text !== 'string') return fail(response, 400, 'TEXT_REQUIRED', 'body.text must be a string');
    if (body.text.length > 1_000_000) {
      return fail(response, 413, 'TEXT_TOO_LARGE', 'body.text exceeds 1,000,000 characters');
    }
    return send(response, 200, extractInvoiceText(body.text));
  }

  if (method === 'POST' && path === '/api/v1/reports/sales') {
    const body = await readBody(request);
    const invoices = Array.isArray(body.invoices) ? body.invoices : [];
    if (invoices.length === 0) return fail(response, 400, 'INVOICES_REQUIRED', 'body.invoices must be a non-empty array');
    return send(response, 200, salesReport(invoices));
  }

  if (method === 'POST' && path === '/api/v1/recon/2b') {
    const body = await readBody(request);
    const portal = body.gstr2b ?? body.portal ?? (body.docdata || body.b2b ? body : null);
    if (!portal) return fail(response, 400, 'GSTR2B_REQUIRED', 'provide body.gstr2b (the downloaded 2B document)');
    let purchases = Array.isArray(body.purchases) ? body.purchases : [];
    let csvErrors = [];
    if (typeof body.purchasesCsv === 'string' && body.purchasesCsv.trim() !== '') {
      const parsed = parseInvoiceCsv(body.purchasesCsv);
      purchases = [...purchases, ...parsed.invoices];
      csvErrors = parsed.errors;
    }
    if (typeof body.purchaseRegisterCsv === 'string' && body.purchaseRegisterCsv.trim() !== '') {
      const parsed = parsePurchaseCsv(body.purchaseRegisterCsv);
      purchases = [...purchases, ...parsed.rows];
      csvErrors = [...csvErrors, ...parsed.errors];
    }
    if (purchases.length === 0) {
      return fail(response, 400, 'PURCHASES_REQUIRED', 'provide body.purchases, body.purchasesCsv or body.purchaseRegisterCsv');
    }
    const result = reconcile2b({ gstr2b: portal, purchases, tolerance: body.tolerance });
    return send(response, 200, { ...result, ims: planIms(result), csvErrors });
  }

  if (method === 'POST' && path === '/api/v1/tax/compute') {
    const body = await readBody(request);
    const invoice = preparedInvoice(asInvoice(body));
    return send(response, 200, invoice);
  }

  if (method === 'POST' && path === '/api/v1/gstr1/build') {
    const body = await readBody(request);
    const result = buildGstr1(body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/gstr1/import') {
    const body = await readBody(request);
    const document = body.document ?? body.gstr1Document ?? body;
    const result = importGstr1(document, { validate: body.validate === true });
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/gstr1/validate') {
    const body = await readBody(request);
    return send(response, 200, validateGstr1(body.document ?? body));
  }

  if (method === 'POST' && path === '/api/v1/gstr3b/build') {
    const body = await readBody(request);
    const result = buildGstr3b(body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/itc/setoff') {
    const body = await readBody(request);
    return send(response, 200, computeLiability({ liability: body.liability ?? {}, credit: body.credit ?? {} }));
  }

  if (method === 'GET' && path === '/api/v1/forms') {
    return send(response, 200, {
      categories: groupedForms(),
      forms: GST_FORMS,
      uploadable: UPLOADABLE_RETURN_TYPES,
      downloadable: DOWNLOADABLE_RETURN_TYPES,
      preparable: [...Object.keys(SPECIAL_BUILDERS), 'GSTR-9', 'GSTR-9C'],
      notice: FORM_SET_NOTICE,
    });
  }

  if (method === 'GET' && path.startsWith('/api/v1/forms/')) {
    const code = decodeURIComponent(path.slice('/api/v1/forms/'.length));
    const form = findForm(code);
    if (!form) return fail(response, 404, 'FORM_NOT_FOUND', `no GST form matches ${code}`);
    return send(response, 200, { form, builder: BUILDERS[form.code] ?? null, notice: FORM_SET_NOTICE });
  }

  if (method === 'POST' && path === '/api/v1/gstr9/build') {
    const body = await readBody(request);
    const result = buildGstr9(body);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'POST' && path === '/api/v1/gstr9c/reconcile') {
    const body = await readBody(request);
    const result = reconcileGstr9c(body);
    return send(response, result.valid ? 200 : 422, result);
  }

  const buildMatch = /^\/api\/v1\/forms\/([^/]+)\/build$/.exec(path);
  if (method === 'POST' && buildMatch) {
    const code = decodeURIComponent(buildMatch[1]);
    const form = findForm(code);
    if (!form) return fail(response, 404, 'FORM_NOT_FOUND', `no GST form matches ${code}`);
    if (!form.build) return fail(response, 501, 'BUILDER_NOT_AVAILABLE', `${form.code} is a reference or provider-side form; this workbench does not compute it`);
    const body = await readBody(request);
    let result;
    if (form.code === 'GSTR-1') result = buildGstr1(body);
    else if (form.code === 'GSTR-3B') result = buildGstr3b(body);
    else if (form.code === 'GSTR-9') result = buildGstr9(body);
    else if (form.code === 'GSTR-9C') result = reconcileGstr9c(body);
    else if (SPECIAL_BUILDERS[form.code]) result = SPECIAL_BUILDERS[form.code](body);
    else return fail(response, 501, 'BUILDER_NOT_AVAILABLE', `no preparation builder is wired for ${form.code}`);
    return send(response, result.valid ? 200 : 422, result);
  }

  if (method === 'GET' && path === '/api/v1/gstn/archive') {
    const gstin = url.searchParams.get('gstin') ?? undefined;
    if (gstin && !validateGstin(gstin).valid) return fail(response, 422, 'GSTIN', 'gstin must be a valid GSTIN');
    const limit = Number(url.searchParams.get('limit') ?? 200);
    const items = await gstnArchive().list({ gstin, limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 1000) : 200 });
    return send(response, 200, { root: gstnArchive().root, count: items.length, items });
  }

  const archiveMatch = /^\/api\/v1\/gstn\/archive\/([^/]+)\/(\d{6})$/.exec(path);
  if (method === 'GET' && archiveMatch) {
    const gstin = url.searchParams.get('gstin');
    if (!gstin) return fail(response, 400, 'GSTIN_REQUIRED', 'pass ?gstin= to select the archive');
    if (!validateGstin(gstin).valid) return fail(response, 422, 'GSTIN', 'gstin must be a valid GSTIN');
    const document = await gstnArchive().read({
      gstin,
      returnType: decodeURIComponent(archiveMatch[1]),
      period: archiveMatch[2],
    });
    if (!document) {
      return fail(response, 404, 'ARCHIVE_MISS', `no archived ${archiveMatch[1]} ${archiveMatch[2]} for ${gstin}`);
    }
    return send(response, 200, document);
  }

  if (path === '/api/v1/gstn/session' || path === '/api/v1/gstn/sync' || path.startsWith('/api/v1/gstn/returns/')) {
    const client = gstnFromEnv();
    if (!client) return gspNotConfigured(response);

    if (method === 'POST' && path === '/api/v1/gstn/sync') {
      const body = await readBody(request);
      const gstin = body.gstin ?? client.session?.gstin;
      if (!gstin) return fail(response, 400, 'GSTIN_REQUIRED', 'body.gstin is required when no session is open');
      if (!body.from || !body.to) return fail(response, 400, 'PERIOD_RANGE_REQUIRED', 'body.from and body.to are required as MMYYYY');
      if (client.connected && client.session.gstin !== validateGstin(gstin).gstin) await client.closeSession();
      const result = await syncReturns({
        client,
        gstin,
        from: body.from,
        to: body.to,
        returnTypes: body.returnTypes,
        drafts: body.drafts,
        verifyUploads: body.verifyUploads,
        maxPeriods: body.maxPeriods,
        archive: archiveWritable() ? gstnArchive() : null,
      });
      return send(response, result.ok ? 200 : 207, result);
    }

    if (method === 'GET' && path === '/api/v1/gstn/session') {
      return send(response, 200, {
        connected: client.connected,
        session: client.session
          ? { gstin: client.session.gstin, expiresAt: new Date(client.session.expiresAt).toISOString() }
          : null,
      });
    }
    if (method === 'POST' && path === '/api/v1/gstn/session') {
      const body = await readBody(request);
      const session = await client.createSession(body.gstin);
      return send(response, 200, { ...session, expiresAt: new Date(session.expiresAt).toISOString() });
    }
    if (method === 'DELETE' && path === '/api/v1/gstn/session') {
      return send(response, 200, await client.closeSession());
    }

    const match = /^\/api\/v1\/gstn\/returns\/([^/]+)\/(\d{6})$/.exec(path);
    if (match) {
      const returnType = decodeURIComponent(match[1]);
      const period = match[2];
      const ensureSession = async (gstin) => {
        if (!gstin) return;
        const check = validateGstin(gstin);
        if (!check.valid) throw new GstApiError('cannot open a session for an invalid GSTIN', { code: 'GSTIN', body: check.errors });
        if (client.connected && client.session.gstin === check.gstin) return;
        if (client.connected) await client.closeSession();
        await client.createSession(check.gstin);
      };
      const callWithSession = async (fn) => {
        try {
          return await fn();
        } catch (error) {
          if (error?.code !== 'GSP_SESSION_REQUIRED' && error?.code !== 'AUTHENTICATION_ERROR') throw error;
          const gstin = client.session?.gstin;
          if (!gstin) throw error;
          if (client.connected) await client.closeSession();
          await client.createSession(gstin);
          return fn();
        }
      };
      if (method === 'GET') {
        await ensureSession(url.searchParams.get('gstin'));
        return send(response, 200, await callWithSession(() => client.download({ returnType, period })));
      }
      if (method === 'POST') {
        const body = await readBody(request);
        await ensureSession(body.gstin);
        return send(response, 200, await callWithSession(() => client.upload({ returnType, period, document: body.document ?? body })));
      }
    }
  }

  if (method === 'POST' && path === '/api/v1/einvoice/validate') {
    const body = await readBody(request);
    const payload = body.payload ?? body;
    return send(response, 200, checkEInvoiceArithmetic(payload, { tolerance: body.tolerance }));
  }

  if (method === 'POST' && path === '/api/v1/einvoice/irn') {
    const client = irpFromEnv();
    if (!client) {
      return fail(
        response,
        501,
        'IRP_NOT_CONFIGURED',
        'e-invoice requires NIC IRP credentials',
        'Set GST_IRP_BASE_URL, GST_IRP_CLIENT_ID, GST_IRP_CLIENT_SECRET, GST_IRP_USERNAME, GST_IRP_PASSWORD and GST_IRP_APP_KEY. Ask the taxpayer to obtain sandbox credentials at the NIC IRP sandbox before using production.',
      );
    }
    const body = await readBody(request);
    const invoice = preparedInvoice(asInvoice(body));
    const result = await client.generateIrn(invoice, { seller: body.seller, buyer: body.buyer, ...(body.options ?? {}) });
    return send(response, 200, result);
  }

  if (method === 'POST' && path === '/api/v1/einvoice/cancel') {
    const client = irpFromEnv();
    if (!client) return fail(response, 501, 'IRP_NOT_CONFIGURED', 'e-invoice requires NIC IRP credentials');
    const body = await readBody(request);
    return send(response, 200, await client.cancelIrn(body));
  }

  if (method === 'GET' && path.startsWith('/api/v1/einvoice/')) {
    const client = irpFromEnv();
    if (!client) return fail(response, 501, 'IRP_NOT_CONFIGURED', 'e-invoice requires NIC IRP credentials');
    const irn = decodeURIComponent(path.slice('/api/v1/einvoice/'.length));
    return send(response, 200, await client.getIrn(irn));
  }

  if (method === 'POST' && path === '/api/v1/ewaybill') {
    const client = ewbFromEnv();
    if (!client) {
      return fail(
        response,
        501,
        'EWB_NOT_CONFIGURED',
        'e-way bill requires NIC EWB credentials',
        'Set GST_EWB_BASE_URL, GST_EWB_USERNAME, GST_EWB_PASSWORD and GST_EWB_APP_KEY.',
      );
    }
    const body = await readBody(request);
    const invoice = preparedInvoice(asInvoice(body));
    return send(response, 200, await client.generate(invoice, { seller: body.seller, buyer: body.buyer, ...(body.options ?? {}) }));
  }

  if (method === 'GET' && path === '/api/v1/due-dates') {
    const kind = url.searchParams.get('kind') ?? 'GSTR3B';
    const fp = url.searchParams.get('fp');
    const turnover = Number(url.searchParams.get('turnover') ?? 0);
    if (!fp) return fail(response, 400, 'FP_REQUIRED', 'fp query parameter is required (MMYYYY)');
    const qrmp = url.searchParams.get('qrmp') === '1';
    return send(response, 200, { kind, fp, dueDate: dueDate(kind, fp, { aggregateTurnover: turnover, qrmp }) });
  }

  if (method === 'GET' && ASSETS.has(path)) {
    const [asset, type] = ASSETS.get(path);
    return serveAsset(response, asset, type);
  }

  if (method === 'GET' && path === '/api') {
    return send(response, 200, {
      service: 'gst-forge',
      docs: ['/healthz', '/api/v1/features', '/api/v1/states', '/api/v1/hsn/:code'],
      endpoints: [
        'POST /api/v1/gstin/validate',
        'POST /api/v1/gstin/generate',
        'POST /api/v1/tax/compute',
        'POST /api/v1/gstr1/build',
        'POST /api/v1/gstr1/import',
        'POST /api/v1/gstr1/validate',
        'POST /api/v1/gstr3b/build',
        'POST /api/v1/itc/setoff',
        'GET /api/v1/forms',
        'GET /api/v1/forms/:code',
        'POST /api/v1/forms/:code/build',
        'POST /api/v1/gstr9/build',
        'POST /api/v1/gstr9c/reconcile',
        'POST /api/v1/parties/validate',
        'POST /api/v1/parties/import',
        'GET /api/v1/clients/schema',
        'POST /api/v1/clients/validate',
        'POST /api/v1/clients/import',
        'POST /api/v1/clients/export',
        'POST /api/v1/clients/dashboard',
        'POST /api/v1/clients/due-dates',
        'POST /api/v1/clients/completeness',
        'GET /api/v1/compliance/schema',
        'POST /api/v1/compliance/party',
        'POST /api/v1/compliance/dashboard',
        'POST /api/v1/compliance/obligations',
        'POST /api/v1/compliance/ledger',
        'POST /api/v1/compliance/notice',
        'POST /api/v1/compliance/sync-record',
        'POST /api/v1/compliance/exposure',
        'POST /api/v1/einvoice/validate',
        'POST /api/v1/import/invoices/csv',
        'POST /api/v1/import/purchases/csv',
        'POST /api/v1/extract/invoice-text',
        'POST /api/v1/reports/sales',
        'POST /api/v1/recon/2b',
        'GET /api/v1/gstn/session',
        'POST /api/v1/gstn/session',
        'DELETE /api/v1/gstn/session',
        'POST /api/v1/gstn/sync',
        'GET /api/v1/gstn/archive?gstin=:gstin',
        'GET /api/v1/gstn/archive/:type/:period?gstin=:gstin',
        'GET /api/v1/gstn/returns/:type/:period',
        'POST /api/v1/gstn/returns/:type/:period',
        'POST /api/v1/einvoice/irn',
        'POST /api/v1/einvoice/cancel',
        'GET /api/v1/einvoice/:irn',
        'POST /api/v1/ewaybill',
        'GET /api/v1/due-dates?kind=GSTR3B&fp=072026',
      ],
    });
  }

  return fail(response, 404, 'NOT_FOUND', `no route for ${method} ${path}`);
}

export async function dispatch(request, response) {  try {
    await handle(request, response);
  } catch (error) {
    if (error instanceof GstValidationError) {
      return fail(response, 422, error.code, error.message, error.details);
    }
    if (error instanceof GstApiError) {
      return fail(response, 502, error.code, error.message, error.body);
    }
    if (error?.statusCode) {
      return fail(response, error.statusCode, 'REQUEST', error.message);
    }
    if (error instanceof TypeError || error instanceof RangeError) {
      return fail(response, 400, 'INVALID_INPUT', error.message);
    }
    console.error(error);
    return fail(response, 500, 'INTERNAL', 'unexpected server error');
  }
}

/** @param {{ port?: number, host?: string }} [options] */
export async function startServer(options = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const server = createServer(dispatch);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    server,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
