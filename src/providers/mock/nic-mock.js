/**
 * Local mock of the NIC IRP and EWB endpoints.
 *
 * This server is a test harness, not NIC. It shares the request/response
 * field names with the published APIs so the real adapters can be exercised
 * end to end, including the encrypted envelope.
 */

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { stableStringify } from '../../documents/common.js';
import { validateGstin } from '../../domain/gstin.js';
import { decryptPayload } from '../crypto.js';
import { validateEInvoicePayload } from '../irp.js';
import { validateEwbPayload } from '../ewb.js';

export const MOCK_APP_KEY = '0123456789abcdef0123456789abcdef';
const MAX_BODY = 4 * 1024 * 1024;

function send(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  response.end(text);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('request body too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { statusCode: 400 });
  }
}

/** Read a body and unwrap the encrypted envelope when one is present. */
async function readPayload(request, appKey) {
  const body = await readJson(request);
  if (body && typeof body === 'object' && typeof body.encrypted === 'string') {
    try {
      return decryptPayload(body.encrypted, appKey);
    } catch {
      throw Object.assign(new Error('could not decrypt payload with the shared AppKey'), {
        statusCode: 400,
        code: 'DECRYPTION_ERROR',
      });
    }
  }
  return body;
}

function requireToken(request, expectedPrefix) {
  const token = request.headers.authtoken ?? request.headers.authtoken?.toString();
  if (!token || !String(token).startsWith(expectedPrefix)) {
    throw Object.assign(new Error('missing or invalid AuthToken'), { statusCode: 401, code: 'AUTHENTICATION_ERROR' });
  }
}

/**
 * @param {{ appKey?: string }} [options]
 */
export function createMockNic(options = {}) {
  const appKey = options.appKey ?? MOCK_APP_KEY;
  /** @type {Map<string, any>} */
  const invoices = new Map();
  /** @type {Map<string, any>} */
  const ewayBills = new Map();
  /** @type {Map<string, any>} */
  const gspSessions = new Map();
  /** @type {Map<string, any>} */
  const gspReturns = new Map();
  let ewbCounter = 311000000000;

  function requireGspSession(request) {
    const token = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!token.startsWith('mock-gsp-')) {
      throw Object.assign(new Error('missing or invalid GSP bearer token'), { statusCode: 401, code: 'AUTHENTICATION_ERROR' });
    }
    const sessionId = String(request.headers['x-session-id'] ?? '');
    const session = gspSessions.get(sessionId);
    if (!session) {
      throw Object.assign(new Error('unknown or closed GSP session'), { statusCode: 401, code: 'GSP_SESSION_REQUIRED' });
    }
    return session;
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://mock.local');
      const path = url.pathname;

      if (request.method === 'POST' && path === '/eic/v1/authenticate') {
        const body = await readJson(request);
        if (!body.ClientId || !body.ClientSecret || !body.AppKey) {
          return send(response, 401, { error: { code: 'AUTHENTICATION_ERROR', message: 'ClientId, ClientSecret and AppKey are required' } });
        }
        return send(response, 200, {
          AuthToken: `mock-irp-${createHash('sha256').update(String(body.ClientId)).digest('hex').slice(0, 16)}`,
          TokenExpiry: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
        });
      }

      if (request.method === 'POST' && path === '/eic/v1/invoices') {
        requireToken(request, 'mock-irp-');
        const body = await readPayload(request, appKey);
        const validation = validateEInvoicePayload(body);
        if (!validation.valid) {
          return send(response, 400, { error: { code: 'INVALID_PAYLOAD', message: 'payload failed validation', details: validation.errors } });
        }
        const irn = createHash('sha256').update(stableStringify(body)).digest('hex');
        const existing = invoices.get(irn);
        if (existing && existing.status === 'ACT') {
          return send(response, 200, {
            Irn: irn,
            AckNo: existing.ackNo,
            AckDt: existing.ackDate,
            SignedInvoice: existing.signedInvoice,
            SignedQRCode: existing.signedQrCode,
            Status: 'ACT',
          });
        }
        const ackNo = String(Date.now());
        const ackDate = new Date().toISOString();
        const record = {
          irn,
          ackNo,
          ackDate,
          signedInvoice: Buffer.from(`SIGNED:${irn}`).toString('base64'),
          signedQrCode: Buffer.from(`QR:${body.SellerDtls.Gstin}:${body.DocDtls.No}`).toString('base64'),
          status: 'ACT',
          payload: body,
        };
        invoices.set(irn, record);
        return send(response, 200, {
          Irn: irn,
          AckNo: ackNo,
          AckDt: ackDate,
          SignedInvoice: record.signedInvoice,
          SignedQRCode: record.signedQrCode,
          Status: 'ACT',
        });
      }

      if (request.method === 'GET' && path.startsWith('/eic/v1/invoices/irn/')) {
        requireToken(request, 'mock-irp-');
        const irn = decodeURIComponent(path.slice('/eic/v1/invoices/irn/'.length));
        const record = invoices.get(irn);
        if (!record) return send(response, 404, { error: { code: 'IRN_NOT_FOUND', message: 'IRN not found' } });
        return send(response, 200, {
          Irn: record.irn,
          AckNo: record.ackNo,
          AckDt: record.ackDate,
          Status: record.status,
          SignedInvoice: record.signedInvoice,
          SignedQRCode: record.signedQrCode,
          DocDtls: record.payload.DocDtls,
          SellerDtls: record.payload.SellerDtls,
          BuyerDtls: record.payload.BuyerDtls,
          ItemList: record.payload.ItemList,
          ValDtls: record.payload.ValDtls,
        });
      }

      if (request.method === 'POST' && path === '/eic/v1/invoices/cancel') {
        requireToken(request, 'mock-irp-');
        const body = await readPayload(request, appKey);
        const record = invoices.get(body.Irn);
        if (!record) return send(response, 404, { error: { code: 'IRN_NOT_FOUND', message: 'IRN not found' } });
        if (record.status === 'CANC') return send(response, 400, { error: { code: 'ALREADY_CANCELLED', message: 'IRN already cancelled' } });
        if (!['1', '2', '3', '4'].includes(String(body.CnlRsn))) {
          return send(response, 400, { error: { code: 'INVALID_REASON', message: 'CnlRsn must be 1-4' } });
        }
        record.status = 'CANC';
        record.cancelledAt = new Date().toISOString();
        record.cancelReason = String(body.CnlRsn);
        record.cancelRemark = String(body.CnlRem ?? '');
        return send(response, 200, { Irn: record.irn, CnlDt: record.cancelledAt, Status: 'CANC' });
      }

      if (request.method === 'POST' && path === '/ewbapi/authenticate') {
        const body = await readJson(request);
        if (body.action !== 'ACCESSTOKEN' || !body.username || !body.password || !body.appkey) {
          return send(response, 401, { error: { code: 'AUTHENTICATION_ERROR', message: 'invalid EWB credentials' } });
        }
        return send(response, 200, { authtoken: 'mock-ewb-token', sek: null });
      }

      if (request.method === 'POST' && path === '/ewbapi/generate') {
        requireToken(request, 'mock-ewb-');
        const body = await readJson(request);
        const validation = validateEwbPayload(body);
        if (!validation.valid) {
          return send(response, 400, { error: { code: 'INVALID_PAYLOAD', message: 'payload failed validation', details: validation.errors } });
        }
        const ewbNo = String(++ewbCounter);
        const now = new Date().toISOString();
        ewayBills.set(ewbNo, { ewbNo, ewbDate: now, validUpto: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), payload: body });
        return send(response, 200, { ewayBillNo: ewbNo, ewayBillDate: now, validUpto: ewayBills.get(ewbNo).validUpto });
      }

      if (request.method === 'POST' && path === '/ewbapi/cancel') {
        requireToken(request, 'mock-ewb-');
        const body = await readJson(request);
        const record = ewayBills.get(String(body.ewbNo));
        if (!record) return send(response, 404, { error: { code: 'EWB_NOT_FOUND', message: 'e-way bill not found' } });
        record.cancelled = true;
        return send(response, 200, { ewbNo: record.ewbNo, cancelledDate: new Date().toISOString(), status: 'CANCELLED' });
      }

      if (request.method === 'GET' && path === '/ewbapi/get') {
        requireToken(request, 'mock-ewb-');
        const record = ewayBills.get(url.searchParams.get('ewbNo') ?? '');
        if (!record) return send(response, 404, { error: { code: 'EWB_NOT_FOUND', message: 'e-way bill not found' } });
        return send(response, 200, record);
      }

      // ---- GSP / GSTN session stand-in -------------------------------------
      if (request.method === 'POST' && path === '/gsp/v1/token') {
        const body = await readJson(request);
        if (!body.client_id || !body.client_secret) {
          return send(response, 401, { error: { code: 'AUTHENTICATION_ERROR', message: 'client_id and client_secret are required' } });
        }
        const token = `mock-gsp-${createHash('sha256').update(String(body.client_id)).digest('hex').slice(0, 16)}`;
        return send(response, 200, { access_token: token, token_type: 'Bearer', expires_in: 3600 });
      }

      if (request.method === 'POST' && path === '/gsp/v1/sessions') {
        const token = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        if (!token.startsWith('mock-gsp-')) {
          return send(response, 401, { error: { code: 'AUTHENTICATION_ERROR', message: 'missing GSP bearer token' } });
        }
        const body = await readJson(request);
        const check = validateGstin(body.gstin);
        if (!check.valid) {
          return send(response, 422, { error: { code: 'GSTIN', message: 'invalid GSTIN', details: check.errors } });
        }
        const sessionId = `gsp-session-${createHash('sha256').update(`${check.gstin}:${Date.now()}`).digest('hex').slice(0, 16)}`;
        const session = {
          sessionId,
          gstin: check.gstin,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        };
        gspSessions.set(sessionId, session);
        return send(response, 200, session);
      }

      if (request.method === 'DELETE' && path.startsWith('/gsp/v1/sessions/')) {
        const session = requireGspSession(request);
        gspSessions.delete(session.sessionId);
        return send(response, 200, { closed: true, sessionId: session.sessionId });
      }

      if (path.startsWith('/gsp/v1/returns/')) {
        const session = requireGspSession(request);
        const [, , , , returnType, period] = path.split('/');
        if (!/^\d{6}$/.test(period ?? '')) {
          return send(response, 400, { error: { code: 'PERIOD', message: 'period must be MMYYYY' } });
        }
        const key = `${session.gstin}|${returnType}|${period}`;
        if (request.method === 'GET') {
          const stored = gspReturns.get(key);
          return send(response, 200, {
            gstin: session.gstin,
            returnType,
            period,
            status: stored ? 'FILED_DRAFT' : 'NOT_DOWNLOADED',
            document: stored?.document ?? null,
            notice: 'mock GSP response; not GSTN data',
          });
        }
        if (request.method === 'POST') {
          const body = await readJson(request);
          const ackNo = String(Date.now());
          const ackDate = new Date().toISOString();
          gspReturns.set(key, { document: body.document, ackNo, ackDate });
          return send(response, 200, {
            status: 'RECEIVED',
            ackNo,
            ackDate,
            gstin: session.gstin,
            returnType,
            period,
            notice: 'mock GSP acknowledgement; not a GSTN filing receipt',
          });
        }
      }

      return send(response, 404, { error: { code: 'NOT_FOUND', message: `no mock route for ${request.method} ${path}` } });
    } catch (error) {
      return send(response, error.statusCode ?? 500, {
        error: { code: error.code ?? 'MOCK_ERROR', message: error.message },
      });
    }
  });

  return {
    server,
    appKey,
    state: { invoices, ewayBills },
    handler: server.listeners('request')[0],
  };
}

/**
 * Start the mock on an ephemeral port (default).
 * @param {{ port?: number, host?: string, appKey?: string }} [options]
 */
export async function startMockNic(options = {}) {
  const mock = createMockNic({ appKey: options.appKey });
  const port = options.port ?? 0;
  const host = options.host ?? '127.0.0.1';
  await new Promise((resolve, reject) => {
    mock.server.once('error', reject);
    mock.server.listen(port, host, resolve);
  });
  const address = mock.server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    ...mock,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((resolve) => mock.server.close(resolve)),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.MOCK_NIC_PORT ?? 4100);
  const mock = await startMockNic({ port });
  console.log(`mock NIC listening on ${mock.url}`);
  console.log('This is a test double. It is not the NIC IRP or EWB service.');
}
