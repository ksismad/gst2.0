/**
 * NIC e-invoice (IRP) adapter.
 *
 * The payload builder follows the published e-invoice schema (Version 1.1),
 * which is stable and documented. The client is deliberately thin: NIC
 * versions its handshake and encryption, so base URL, paths and encryption
 * are configuration, not assumptions baked into the code.
 *
 * Validate payloads locally before sending; the portal rejects far less
 * helpfully than `validateEInvoicePayload` does.
 */

import { validateGstin } from '../domain/gstin.js';
import { stateCodeOf } from '../domain/states.js';
import { einvoiceDate } from '../documents/common.js';
import { GstApiError, requestJson } from './http.js';
import { encryptPayload } from './crypto.js';

export const EINVOICE_VERSION = '1.1';
const SUPPLY_TYPES = new Set(['B2B', 'SEZWP', 'SEZWOP', 'EXPWP', 'EXPWOP', 'DEXP', 'B2C']);
const DOC_TYPES = new Set(['INV', 'CRN', 'DBN']);

function rupees(value) {
  return Number(Number(value ?? 0).toFixed(2));
}

function sumBy(list, selector) {
  return rupees(list.reduce((total, row) => total + Number(selector(row) ?? 0), 0));
}

/**
 * @param {any} invoice output of computeInvoice()
 * @param {{
 *   seller: { gstin?: string, legalName: string, tradeName?: string, address1: string, address2?: string, location: string, pincode: string, stateCode?: string, phone?: string, email?: string },
 *   buyer?: { gstin?: string, legalName: string, tradeName?: string, address1: string, address2?: string, location: string, pincode: string, stateCode?: string, phone?: string, email?: string },
 *   supplyType?: string,
 *   docType?: 'INV' | 'CRN' | 'DBN',
 *   ecommerceGstin?: string,
 *   igstOnIntra?: boolean,
 * }} options
 */
export function buildEInvoicePayload(invoice, options) {
  if (!invoice || typeof invoice !== 'object') throw new TypeError('invoice is required');
  if (!options?.seller) throw new TypeError('seller details are required');
  const seller = options.seller;
  const buyer = options.buyer ?? {
    legalName: invoice.recipientName ?? 'Unregistered Buyer',
    address1: '',
    location: '',
    pincode: '',
  };

  const supplyType =
    options.supplyType ??
    (invoice.invoiceType === 'EXPORT_WP'
      ? 'EXPWP'
      : invoice.invoiceType === 'EXPORT_WOP'
        ? 'EXPWOP'
        : invoice.invoiceType === 'B2C'
          ? 'B2C'
          : 'B2B');

  const sellerState = stateCodeOf(seller.stateCode ?? invoice.supplierState);
  const pos = invoice.placeOfSupply?.code ?? null;

  const itemList = invoice.lines.map((line, index) => ({
    SlNo: String(index + 1),
    PrdDesc: line.description || 'Goods',
    IsServc: line.uqc === 'OTH' ? 'Y' : 'N',
    HsnCd: String(line.hsn ?? ''),
    Qty: rupees(line.quantity),
    Unit: line.uqc ?? 'OTH',
    UnitPrice: rupees(line.unitPrice),
    TotAmt: rupees(line.grossAmount),
    Discount: rupees(line.discount),
    AssAmt: rupees(line.taxableValue),
    GstRt: rupees(line.rate),
    IgstAmt: rupees(line.igst),
    CgstAmt: rupees(line.cgst),
    SgstAmt: rupees(line.sgst),
    CesRt: rupees(line.cessRate),
    CesAmt: rupees(line.cess),
    TotItemVal: rupees(line.total),
  }));

  const payload = {
    Version: EINVOICE_VERSION,
    TranDtls: {
      TaxSch: 'GST',
      SupTyp: supplyType,
      RegRev: invoice.reverseCharge ? 'Y' : 'N',
      ...(options.ecommerceGstin ? { EcmGstin: options.ecommerceGstin } : {}),
      ...(options.igstOnIntra ? { IgstOnIntra: 'Y' } : {}),
    },
    DocDtls: {
      Typ: options.docType ?? 'INV',
      No: String(invoice.invoiceNumber ?? ''),
      Dt: invoice.invoiceDate ? einvoiceDate(invoice.invoiceDate) : '',
    },
    SellerDtls: {
      Gstin: String(seller.gstin ?? invoice.supplierGstin ?? '').toUpperCase(),
      LglNm: seller.legalName,
      ...(seller.tradeName ? { TrdNm: seller.tradeName } : {}),
      Addr1: seller.address1,
      ...(seller.address2 ? { Addr2: seller.address2 } : {}),
      Loc: seller.location,
      Pin: Number(seller.pincode),
      Stcd: sellerState ?? '',
      ...(seller.phone ? { Ph: seller.phone } : {}),
      ...(seller.email ? { Em: seller.email } : {}),
    },
    BuyerDtls: {
      Gstin: String(buyer.gstin ?? invoice.recipientGstin ?? 'URP').toUpperCase(),
      LglNm: buyer.legalName,
      ...(buyer.tradeName ? { TrdNm: buyer.tradeName } : {}),
      Pos: pos ?? '',
      Addr1: buyer.address1,
      ...(buyer.address2 ? { Addr2: buyer.address2 } : {}),
      Loc: buyer.location,
      Pin: buyer.pincode ? Number(buyer.pincode) : 0,
      Stcd: stateCodeOf(buyer.stateCode ?? invoice.recipientState ?? pos) ?? '',
      ...(buyer.phone ? { Ph: buyer.phone } : {}),
      ...(buyer.email ? { Em: buyer.email } : {}),
    },
    ItemList: itemList,
    ValDtls: {
      AssVal: rupees(invoice.totals.taxableValue),
      CgstVal: rupees(invoice.totals.cgst),
      SgstVal: rupees(invoice.totals.sgst),
      IgstVal: rupees(invoice.totals.igst),
      CesVal: rupees(invoice.totals.cess),
      Discount: sumBy(invoice.lines, (line) => line.discount),
      RndOffAmt: rupees(invoice.totals.roundOff),
      TotInvVal: rupees(invoice.totals.grandTotal),
    },
  };

  return { payload, validation: validateEInvoicePayload(payload) };
}

/**
 * Validate an e-invoice payload against the published mandatory fields and
 * the arithmetic the IRP checks.
 * @param {any} payload
 */
export function validateEInvoicePayload(payload) {
  const errors = [];
  const warnings = [];
  const add = (path, code, message) => errors.push({ path, code, message });

  if (!payload || typeof payload !== 'object') {
    add('', 'PAYLOAD', 'payload must be an object');
    return { valid: false, errors, warnings };
  }
  if (String(payload.Version ?? '') !== EINVOICE_VERSION) {
    warnings.push({ path: 'Version', code: 'VERSION', message: `expected schema version ${EINVOICE_VERSION}` });
  }
  if (payload.TranDtls?.TaxSch !== 'GST') add('TranDtls.TaxSch', 'TAX_SCH', 'must be GST');
  if (!SUPPLY_TYPES.has(payload.TranDtls?.SupTyp)) add('TranDtls.SupTyp', 'SUP_TYP', 'invalid supply type');
  if (!['Y', 'N'].includes(payload.TranDtls?.RegRev)) add('TranDtls.RegRev', 'REG_REV', 'must be Y or N');

  if (!DOC_TYPES.has(payload.DocDtls?.Typ)) add('DocDtls.Typ', 'DOC_TYPE', 'must be INV, CRN or DBN');
  if (!payload.DocDtls?.No) add('DocDtls.No', 'DOC_NO', 'document number is required');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(payload.DocDtls?.Dt ?? ''))) {
    add('DocDtls.Dt', 'DOC_DATE', 'must be DD/MM/YYYY');
  }

  const sellerGstin = String(payload.SellerDtls?.Gstin ?? '');
  if (!validateGstin(sellerGstin).valid) add('SellerDtls.Gstin', 'GSTIN', 'invalid seller GSTIN');
  if (!payload.SellerDtls?.LglNm) add('SellerDtls.LglNm', 'NAME', 'legal name is required');
  if (!payload.SellerDtls?.Addr1) add('SellerDtls.Addr1', 'ADDRESS', 'address line 1 is required');
  if (!payload.SellerDtls?.Loc) add('SellerDtls.Loc', 'LOCATION', 'location is required');
  if (!/^\d{6}$/.test(String(payload.SellerDtls?.Pin ?? ''))) add('SellerDtls.Pin', 'PIN', 'pin must be 6 digits');

  const isB2c = payload.TranDtls?.SupTyp === 'B2C' || payload.BuyerDtls?.Gstin === 'URP';
  const buyerGstin = String(payload.BuyerDtls?.Gstin ?? '');
  if (!isB2c && !validateGstin(buyerGstin).valid) add('BuyerDtls.Gstin', 'GSTIN', 'invalid buyer GSTIN');
  if (!payload.BuyerDtls?.LglNm) add('BuyerDtls.LglNm', 'NAME', 'buyer legal name is required');
  if (!stateCodeOf(payload.BuyerDtls?.Pos)) add('BuyerDtls.Pos', 'POS', 'invalid place of supply');
  if (payload.BuyerDtls?.Pin && !/^\d{6}$/.test(String(payload.BuyerDtls.Pin))) {
    add('BuyerDtls.Pin', 'PIN', 'pin must be 6 digits');
  }

  const items = payload.ItemList;
  if (!Array.isArray(items) || items.length === 0) {
    add('ItemList', 'ITEMS', 'at least one item is required');
  } else {
    if (items.length > 1000) add('ItemList', 'ITEM_LIMIT', 'IRP accepts at most 1000 items per document');
    items.forEach((item, index) => {
      const path = `ItemList[${index}]`;
      if (!/^\d{4}$|^\d{6}$|^\d{8}$/.test(String(item.HsnCd ?? ''))) {
        add(`${path}.HsnCd`, 'HSN', 'HSN must be 4, 6 or 8 digits');
      }
      if (!(item.AssAmt > 0)) add(`${path}.AssAmt`, 'VALUE', 'assessable value must be positive');
      if (typeof item.GstRt !== 'number' || item.GstRt < 0) add(`${path}.GstRt`, 'RATE', 'invalid GST rate');
      if (!(item.Qty > 0)) warnings.push({ path: `${path}.Qty`, code: 'QTY', message: 'quantity is zero' });
    });
  }

  const values = payload.ValDtls ?? {};
  const valTotal =
    Number(values.AssVal ?? 0) +
    Number(values.CgstVal ?? 0) +
    Number(values.SgstVal ?? 0) +
    Number(values.IgstVal ?? 0) +
    Number(values.CesVal ?? 0) +
    Number(values.RndOffAmt ?? 0);
  if (Math.abs(valTotal - Number(values.TotInvVal ?? 0)) > 1) {
    add('ValDtls.TotInvVal', 'TOTAL', 'invoice total does not equal assessable value plus taxes and round-off');
  }

  const supplierState = validateGstin(sellerGstin).stateCode;
  const pos = stateCodeOf(payload.BuyerDtls?.Pos);
  if (supplierState && pos) {
    const intra = supplierState === pos;
    if (intra && Number(values.IgstVal ?? 0) > 0) add('ValDtls.IgstVal', 'TAX_SPLIT', 'intra-state invoice cannot carry IGST');
    if (!intra && (Number(values.CgstVal ?? 0) > 0 || Number(values.SgstVal ?? 0) > 0)) {
      add('ValDtls', 'TAX_SPLIT', 'inter-state invoice cannot carry CGST/SGST');
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/** @param {string} value */
function parseExpiry(value) {
  if (value === undefined || value === null) return Date.now() + 6 * 60 * 60 * 1000;
  if (typeof value === 'number') return value > 1e12 ? value : value * 1000;
  const ddmm = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(value));
  if (ddmm) {
    return Date.UTC(Number(ddmm[3]), Number(ddmm[2]) - 1, Number(ddmm[1]), Number(ddmm[4]), Number(ddmm[5]), Number(ddmm[6]));
  }
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? Date.now() + 6 * 60 * 60 * 1000 : parsed;
}

export class IrpClient {
  /**
   * @param {{
   *   baseUrl: string,
   *   credentials: { clientId?: string, clientSecret?: string, username?: string, password?: string, appKey?: string },
   *   encryption?: boolean,
   *   paths?: Record<string, any>,
   *   timeoutMs?: number,
   *   retries?: number,
   *   fetchImpl?: typeof fetch,
   * }} options
   */
  constructor(options) {
    if (!options?.baseUrl) throw new TypeError('baseUrl is required');
    if (!options.credentials?.appKey) throw new TypeError('credentials.appKey is required');
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.credentials = options.credentials;
    this.encryption = options.encryption ?? false;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.retries = options.retries ?? 1;
    this.fetchImpl = options.fetchImpl;
    this.paths = {
      authenticate: '/eic/v1/authenticate',
      invoice: '/eic/v1/invoices',
      cancel: '/eic/v1/invoices/cancel',
      byIrn: (irn) => `/eic/v1/invoices/irn/${encodeURIComponent(irn)}`,
      ...(options.paths ?? {}),
    };
    this.token = null;
    this.tokenExpiry = 0;
  }

  #url(path) {
    return `${this.baseUrl}${path}`;
  }

  /** @param {boolean} [force] */
  async authenticate(force = false) {
    if (!force && this.token && Date.now() < this.tokenExpiry - 60_000) return this.token;
    const response = await requestJson(this.#url(this.paths.authenticate), {
      method: 'POST',
      body: {
        UserName: this.credentials.username,
        Password: this.credentials.password,
        ClientId: this.credentials.clientId,
        ClientSecret: this.credentials.clientSecret,
        AppKey: this.credentials.appKey,
        ForceRefreshAccessToken: force,
      },
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    const body = response.body ?? {};
    if (!body.AuthToken) throw new GstApiError('IRP authenticate returned no AuthToken', { status: response.status, body });
    this.token = body.AuthToken;
    this.tokenExpiry = parseExpiry(body.TokenExpiry);
    return this.token;
  }

  async #send(method, path, payload) {
    const token = await this.authenticate();
    const body = this.encryption ? { encrypted: encryptPayload(payload, this.credentials.appKey) } : payload;
    const response = await requestJson(this.#url(path), {
      method,
      headers: { AuthToken: token, ...(this.encryption ? { 'X-Encrypted': '1' } : {}) },
      body,
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    return response.body;
  }

  /**
   * @param {any} invoice computeInvoice() output
   * @param {Parameters<typeof buildEInvoicePayload>[1]} options seller/buyer and document options
   */
  async generateIrn(invoice, options) {
    const { payload, validation } = buildEInvoicePayload(invoice, options);
    if (!validation.valid) {
      const error = new GstApiError('e-invoice payload failed local validation', {
        code: 'LOCAL_VALIDATION',
        body: validation,
      });
      error.validation = validation;
      throw error;
    }
    const body = await this.#send('POST', this.paths.invoice, payload);
    return {
      irn: body.Irn,
      ackNo: body.AckNo,
      ackDate: body.AckDt,
      signedInvoice: body.SignedInvoice,
      signedQrCode: body.SignedQRCode,
      status: body.Status ?? 'ACT',
      raw: body,
    };
  }

  /**
   * @param {{ irn: string, reason?: '1' | '2' | '3' | '4', remark?: string }} input
   * reasons: 1 duplicate, 2 data entry mistake, 3 order cancelled, 4 others
   */
  async cancelIrn({ irn, reason = '4', remark = '' }) {
    if (!/^[a-f0-9]{64}$/i.test(String(irn ?? ''))) throw new TypeError('irn must be a 64-character hex string');
    if (!['1', '2', '3', '4'].includes(String(reason))) throw new TypeError('reason must be 1, 2, 3 or 4');
    if (String(remark).length > 100) throw new TypeError('remark must be at most 100 characters');
    const body = await this.#send('POST', this.paths.cancel, { Irn: irn, CnlRsn: String(reason), CnlRem: remark });
    return { irn, cancelledOn: body.CnlDt, status: body.Status ?? 'CANC', raw: body };
  }

  /** @param {string} irn */
  async getIrn(irn) {
    const token = await this.authenticate();
    const response = await requestJson(this.#url(this.paths.byIrn(irn)), {
      method: 'GET',
      headers: { AuthToken: token },
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      fetchImpl: this.fetchImpl,
    });
    return response.body;
  }
}
