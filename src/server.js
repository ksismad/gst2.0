#!/usr/bin/env node
/**
 * Local HTTP API for the toolkit.
 *
 * Binds to loopback by default. It is a local service: there is no
 * multi-tenant auth, no credential storage, and no filing on your behalf.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateGstin, generateGstin } from './domain/gstin.js';
import { STATES } from './domain/states.js';
import { defaultHsnIndex, SAMPLE_DATA_NOTICE } from './domain/rates.js';
import { computeInvoice, GstValidationError } from './domain/tax-engine.js';
import { buildGstr1, validateGstr1 } from './documents/gstr1.js';
import { buildGstr3b, computeLiability } from './documents/gstr3b.js';
import { dueDate } from './documents/common.js';
import { parseCsv, parseInvoiceCsv } from './documents/csv.js';
import { partiesFromRows, buildParty } from './domain/party.js';
import { salesReport } from './documents/reports.js';
import { IrpClient } from './providers/irp.js';
import { EwbClient } from './providers/ewb.js';
import { GstnClient } from './providers/gstn.js';
import { GstApiError } from './providers/http.js';

const MAX_BODY = 8 * 1024 * 1024;

const PUBLIC_DIR = new URL('./public/', import.meta.url);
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
    body = await readFile(fileURLToPath(new URL(name, PUBLIC_DIR)));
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
  });
  return gstnClient;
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
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    });
    return response.end();
  }

  if (method === 'GET' && path === '/healthz') {
    return send(response, 200, {
      status: 'ok',
      service: 'gst-forge',
      providers: { irp: Boolean(irpFromEnv()), ewb: Boolean(ewbFromEnv()), gsp: Boolean(gstnFromEnv()) },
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
        gstr3b: '3.1, 4, 5 plus s.49 ITC set-off',
        einvoice: 'IRP client and e-invoice 1.1 payload builder',
        ewaybill: 'EWB client and road payload builder',
        hsn: 'longest-prefix lookup with importable dataset',
        clientMaster: 'GSTIN-validated client records, CSV import and export',
        registerImport: 'sales-register CSV to computed invoices',
        reports: 'sales, rate-wise, HSN, party, type and month summaries',
        gstnSession: 'licensed GSP token session, return download and upload',
      },
      notImplemented: {
        gstr9: 'annual return and reconciliation',
        gstr9c: 'reconciliation statement',
        gstr2bReconciliation: 'ITC matching against 2A/2B',
        ims: 'Invoice Management System actions',
        isd: 'GSTR-6 distribution',
        filing: 'upload/filing is done on gst.gov.in',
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

  if (method === 'POST' && path === '/api/v1/reports/sales') {
    const body = await readBody(request);
    const invoices = Array.isArray(body.invoices) ? body.invoices : [];
    if (invoices.length === 0) return fail(response, 400, 'INVOICES_REQUIRED', 'body.invoices must be a non-empty array');
    return send(response, 200, salesReport(invoices));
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

  if (path === '/api/v1/gstn/session' || path.startsWith('/api/v1/gstn/returns/')) {
    const client = gstnFromEnv();
    if (!client) return gspNotConfigured(response);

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
      if (method === 'GET') {
        return send(response, 200, await client.download({ returnType, period }));
      }
      if (method === 'POST') {
        const body = await readBody(request);
        return send(response, 200, await client.upload({ returnType, period, document: body.document ?? body }));
      }
    }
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
        'POST /api/v1/gstr1/validate',
        'POST /api/v1/gstr3b/build',
        'POST /api/v1/itc/setoff',
        'POST /api/v1/parties/validate',
        'POST /api/v1/parties/import',
        'POST /api/v1/import/invoices/csv',
        'POST /api/v1/reports/sales',
        'GET /api/v1/gstn/session',
        'POST /api/v1/gstn/session',
        'DELETE /api/v1/gstn/session',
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

async function dispatch(request, response) {
  try {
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

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const app = await startServer();
  console.log(`gst-forge API listening on ${app.url}`);
  console.log('Local only. Returns computed documents; file them on gst.gov.in.');
}
