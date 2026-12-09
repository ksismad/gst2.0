/**
 * GSTN / GSP session adapter.
 *
 * This talks to a licensed GST Suvidha Provider (GSP) or an authorised
 * GSTN API. It does NOT log in to gst.gov.in with a taxpayer password and
 * does NOT solve CAPTCHAs. The provider issues a token after the taxpayer
 * authorises the connection on the provider's own screen, and the token is
 * what this client uses. That is the lawful equivalent of a "portal session".
 *
 * Endpoints are configuration because each GSP versions its paths.
 */

import { validateGstin } from '../domain/gstin.js';
import { GstApiError, requestJson } from './http.js';

export const GSP_RETURN_TYPES = Object.freeze([
  'GSTR1',
  'GSTR3B',
  'GSTR2B',
  'GSTR4',
  'GSTR6',
  'GSTR7',
  'GSTR8',
  'GSTR9',
  'GSTR9C',
]);

function parseExpiry(value) {
  if (value === undefined || value === null) return Date.now() + 60 * 60 * 1000;
  if (typeof value === 'number') return value > 1e12 ? value : value * 1000;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? Date.now() + 60 * 60 * 1000 : parsed;
}

export class GstnClient {
  /**
   * @param {{
   *   baseUrl: string,
   *   credentials: { clientId: string, clientSecret: string, appKey?: string },
   *   paths?: Record<string, any>,
   *   timeoutMs?: number,
   *   retries?: number,
   *   fetchImpl?: typeof fetch,
   * }} options
   */
  constructor(options) {
    if (!options?.baseUrl) throw new TypeError('baseUrl is required');
    if (!options.credentials?.clientId || !options.credentials?.clientSecret) {
      throw new TypeError('credentials.clientId and credentials.clientSecret are required');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.credentials = options.credentials;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.retries = options.retries ?? 1;
    this.fetchImpl = options.fetchImpl;
    this.paths = {
      token: '/gsp/v1/token',
      sessions: '/gsp/v1/sessions',
      sessionById: (id) => `/gsp/v1/sessions/${encodeURIComponent(id)}`,
      returnByPeriod: (type, period) => `/gsp/v1/returns/${encodeURIComponent(type)}/${encodeURIComponent(period)}`,
      ...(options.paths ?? {}),
    };
    this.token = null;
    this.tokenExpiry = 0;
    this.session = null;
  }

  get connected() {
    return Boolean(this.session && this.session.expiresAt > Date.now());
  }

  #url(path) {
    return `${this.baseUrl}${path}`;
  }

  /** @param {boolean} [force] */
  async authenticate(force = false) {
    if (!force && this.token && Date.now() < this.tokenExpiry - 60_000) return this.token;
    const response = await requestJson(this.#url(this.paths.token), {
      method: 'POST',
      body: {
        client_id: this.credentials.clientId,
        client_secret: this.credentials.clientSecret,
      },
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    const body = response.body ?? {};
    if (!body.access_token) {
      throw new GstApiError('GSP token response had no access_token', { status: response.status, body });
    }
    this.token = body.access_token;
    this.tokenExpiry = parseExpiry(body.expires_in === undefined ? body.expiresAt : Date.now() + Number(body.expires_in) * 1000);
    return this.token;
  }

  /**
   * Create a provider session for one taxpayer GSTIN. The taxpayer must have
   * authorised this client with the provider first; no portal password is
   * accepted or stored here.
   *
   * @param {string} gstin
   */
  async createSession(gstin) {
    const check = validateGstin(gstin);
    if (!check.valid) {
      throw new GstApiError('cannot create a session for an invalid GSTIN', {
        code: 'GSTIN',
        body: check.errors,
      });
    }
    const token = await this.authenticate();
    const response = await requestJson(this.#url(this.paths.sessions), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: { gstin: check.gstin },
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    const body = response.body ?? {};
    const sessionId = body.sessionId ?? body.session_id;
    if (!sessionId) {
      throw new GstApiError('GSP session response had no sessionId', { status: response.status, body });
    }
    this.session = {
      sessionId,
      gstin: check.gstin,
      expiresAt: parseExpiry(body.expiresAt ?? body.expires_at),
    };
    return { ...this.session };
  }

  #requireSession(gstin) {
    if (!this.connected) {
      throw new GstApiError('no active GSP session; create one first', { code: 'GSP_SESSION_REQUIRED' });
    }
    if (gstin && validateGstin(gstin).gstin !== this.session.gstin) {
      throw new GstApiError('the active session belongs to a different GSTIN', { code: 'GSP_SESSION_GSTIN' });
    }
    return this.session;
  }

  #sessionHeaders() {
    return {
      authorization: `Bearer ${this.token}`,
      'x-session-id': this.session.sessionId,
    };
  }

  /**
   * Download a return or report as JSON.
   * @param {{ returnType: string, period: string }} input
   */
  async download({ returnType, period }) {
    const type = String(returnType ?? '').toUpperCase();
    if (!GSP_RETURN_TYPES.includes(type)) {
      throw new GstApiError(`unsupported return type ${returnType}`, { code: 'RETURN_TYPE' });
    }
    if (!/^\d{6}$/.test(String(period ?? ''))) {
      throw new GstApiError('period must be MMYYYY', { code: 'PERIOD' });
    }
    const session = this.#requireSession();
    const path = `${this.paths.returnByPeriod(type, period)}?gstin=${encodeURIComponent(session.gstin)}`;
    const response = await requestJson(this.#url(path), {
      method: 'GET',
      headers: this.#sessionHeaders(),
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    return response.body;
  }

  /**
   * Upload a prepared return document to the provider.
   * @param {{ returnType: string, period: string, document: unknown }} input
   */
  async upload({ returnType, period, document }) {
    const type = String(returnType ?? '').toUpperCase();
    if (!GSP_RETURN_TYPES.includes(type)) {
      throw new GstApiError(`unsupported return type ${returnType}`, { code: 'RETURN_TYPE' });
    }
    if (!/^\d{6}$/.test(String(period ?? ''))) {
      throw new GstApiError('period must be MMYYYY', { code: 'PERIOD' });
    }
    if (!document || typeof document !== 'object') {
      throw new GstApiError('document must be an object', { code: 'DOCUMENT' });
    }
    const session = this.#requireSession();
    const path = `${this.paths.returnByPeriod(type, period)}?gstin=${encodeURIComponent(session.gstin)}`;
    const response = await requestJson(this.#url(path), {
      method: 'POST',
      headers: this.#sessionHeaders(),
      body: { gstin: session.gstin, returnType: type, period, document },
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    return response.body;
  }

  async closeSession() {
    if (!this.session) return { closed: false };
    const session = this.session;
    try {
      await requestJson(this.#url(this.paths.sessionById(session.sessionId)), {
        method: 'DELETE',
        headers: this.#sessionHeaders(),
        timeoutMs: this.timeoutMs,
        retries: 0,
        fetchImpl: this.fetchImpl,
      });
    } finally {
      this.session = null;
    }
    return { closed: true, sessionId: session.sessionId };
  }
}
