/**
 * NIC e-way bill adapter and payload builder.
 *
 * EWB payloads are flatter than e-invoice payloads and depend on transport
 * mode. The builder covers road transport (the common case); rail/air/ship
 * need transporter-specific fields, which are passed through from `options`.
 */

import { validateGstin } from '../domain/gstin.js';
import { stateCodeOf } from '../domain/states.js';
import { einvoiceDate } from '../documents/common.js';
import { GstApiError, requestJson } from './http.js';

const SUB_SUPPLY_TYPES = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9']);

function rupees(value) {
  return Number(Number(value ?? 0).toFixed(2));
}

/**
 * @param {any} invoice computeInvoice() output
 * @param {{
 *   seller: { gstin?: string, tradeName: string, address1: string, address2?: string, location: string, pincode: string, stateCode?: string },
 *   buyer: { gstin?: string, tradeName: string, address1: string, address2?: string, location: string, pincode: string, stateCode?: string },
 *   supplyType?: 'O' | 'I',
 *   subSupplyType?: string,
 *   transporterId?: string,
 *   transporterName?: string,
 *   transportMode?: 1 | 2 | 3 | 4,
 *   distanceKm?: number,
 *   vehicleNo?: string,
 *   vehicleType?: 'R' | 'C',
 *   transDocNo?: string,
 *   transDocDate?: string,
 *   transactionType?: 1 | 2 | 3 | 4,
 * }} options
 */
export function buildEwbPayload(invoice, options) {
  if (!invoice || typeof invoice !== 'object') throw new TypeError('invoice is required');
  if (!options?.seller || !options?.buyer) throw new TypeError('seller and buyer details are required');

  const supplyType = options.supplyType ?? 'O';
  const transactionType = options.transactionType ?? 1;
  const sellerState = stateCodeOf(options.seller.stateCode ?? invoice.supplierState);
  const buyerState = stateCodeOf(options.buyer.stateCode ?? invoice.recipientState ?? invoice.placeOfSupply?.code);

  const itemList = invoice.lines.map((line, index) => ({
    itemNo: index + 1,
    productName: line.description || 'Goods',
    productDesc: line.description || 'Goods',
    hsnCode: String(line.hsn ?? ''),
    quantity: rupees(line.quantity),
    qtyUnit: line.uqc ?? 'OTH',
    taxableAmount: rupees(line.taxableValue),
    sgstRate: rupees(line.sgst > 0 ? line.rate / 2 : 0),
    cgstRate: rupees(line.cgst > 0 ? line.rate / 2 : 0),
    igstRate: rupees(line.igst > 0 ? line.rate : 0),
    cessRate: rupees(line.cessRate ?? 0),
    cessNonAdvol: 0,
  }));

  const payload = {
    supplyType,
    subSupplyType: options.subSupplyType ?? '1',
    docType: 'INV',
    docNo: String(invoice.invoiceNumber ?? ''),
    docDate: invoice.invoiceDate ? einvoiceDate(invoice.invoiceDate) : '',
    transactionType,
    fromGstin: String(options.seller.gstin ?? invoice.supplierGstin ?? 'URP').toUpperCase(),
    fromTrdName: options.seller.tradeName ?? options.seller.legalName,
    fromAddr1: options.seller.address1,
    fromAddr2: options.seller.address2 ?? '',
    fromPlace: options.seller.location,
    fromPincode: Number(options.seller.pincode),
    fromStateCode: sellerState ?? '',
    toGstin: String(options.buyer.gstin ?? invoice.recipientGstin ?? 'URP').toUpperCase(),
    toTrdName: options.buyer.tradeName ?? options.buyer.legalName,
    toAddr1: options.buyer.address1,
    toAddr2: options.buyer.address2 ?? '',
    toPlace: options.buyer.location,
    toPincode: Number(options.buyer.pincode),
    toStateCode: buyerState ?? '',
    totalValue: rupees(invoice.totals.taxableValue),
    cgstValue: rupees(invoice.totals.cgst),
    sgstValue: rupees(invoice.totals.sgst),
    igstValue: rupees(invoice.totals.igst),
    cessValue: rupees(invoice.totals.cess),
    cessNonAdvolValue: 0,
    totInvValue: rupees(invoice.totals.grandTotal),
    transMode: options.transportMode ?? 1,
    transDistance: options.distanceKm ?? 0,
    ...(options.transporterId ? { transporterId: options.transporterId } : {}),
    ...(options.transporterName ? { transporterName: options.transporterName } : {}),
    ...(options.vehicleNo ? { vehicleNo: options.vehicleNo.toUpperCase() } : {}),
    ...(options.vehicleType ? { vehicleType: options.vehicleType } : {}),
    ...(options.transDocNo ? { transDocNo: options.transDocNo } : {}),
    ...(options.transDocDate ? { transDocDate: einvoiceDate(options.transDocDate) } : {}),
    itemList,
  };

  return { payload, validation: validateEwbPayload(payload) };
}

/** @param {any} payload */
export function validateEwbPayload(payload) {
  const errors = [];
  const warnings = [];
  const add = (path, code, message) => errors.push({ path, code, message });

  if (!payload || typeof payload !== 'object') {
    add('', 'PAYLOAD', 'payload must be an object');
    return { valid: false, errors, warnings };
  }
  if (!['O', 'I'].includes(payload.supplyType)) add('supplyType', 'SUPPLY_TYPE', 'must be O or I');
  if (!SUB_SUPPLY_TYPES.has(String(payload.subSupplyType))) add('subSupplyType', 'SUB_SUPPLY', 'must be 1-9');
  if (![1, 2, 3, 4].includes(Number(payload.transactionType))) add('transactionType', 'TXN_TYPE', 'must be 1-4');
  if (!payload.docNo) add('docNo', 'DOC_NO', 'document number is required');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(payload.docDate ?? ''))) add('docDate', 'DOC_DATE', 'must be DD/MM/YYYY');

  for (const [side, prefix] of [['from', 'from'], ['to', 'to']]) {
    const gstin = String(payload[`${side}Gstin`] ?? '');
    if (gstin !== 'URP' && !validateGstin(gstin).valid) add(`${prefix}Gstin`, 'GSTIN', `invalid ${side} GSTIN`);
    if (!String(payload[`${prefix}Pincode`] ?? '').match(/^\d{6}$/)) add(`${prefix}Pincode`, 'PIN', 'pincode must be 6 digits');
    if (!payload[`${prefix}StateCode`]) add(`${prefix}StateCode`, 'STATE', 'state code is required');
    if (!payload[`${prefix}TrdName`]) add(`${prefix}TrdName`, 'NAME', 'trade name is required');
  }

  if (Number(payload.transMode) === 1) {
    if (!payload.vehicleNo) add('vehicleNo', 'VEHICLE', 'vehicle number is required for road transport');
    else if (!/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(String(payload.vehicleNo).replace(/\s|-/g, ''))) {
      warnings.push({ path: 'vehicleNo', code: 'VEHICLE_FORMAT', message: 'vehicle number does not look like a standard Indian registration' });
    }
    if (!(Number(payload.transDistance) > 0)) add('transDistance', 'DISTANCE', 'distance is required for road transport');
  }
  if (payload.transporterId && !validateGstin(payload.transporterId).valid) {
    add('transporterId', 'TRANSPORTER', 'transporter GSTIN is invalid');
  }

  const items = payload.itemList;
  if (!Array.isArray(items) || items.length === 0) add('itemList', 'ITEMS', 'at least one item is required');
  else {
    items.forEach((item, index) => {
      const path = `itemList[${index}]`;
      if (!/^\d{4,8}$/.test(String(item.hsnCode ?? ''))) add(`${path}.hsnCode`, 'HSN', 'HSN must be 4 to 8 digits');
      if (!(Number(item.taxableAmount) > 0)) add(`${path}.taxableAmount`, 'VALUE', 'taxable amount must be positive');
    });
  }

  const totalTax = Number(payload.cgstValue) + Number(payload.sgstValue) + Number(payload.igstValue) + Number(payload.cessValue);
  if (Math.abs(Number(payload.totalValue) + totalTax - Number(payload.totInvValue)) > 1) {
    warnings.push({ path: 'totInvValue', code: 'TOTAL', message: 'invoice total differs from taxable value plus tax by more than ₹1' });
  }

  return { valid: errors.length === 0, errors, warnings };
}

export class EwbClient {
  /**
   * @param {{
   *   baseUrl?: string,
   *   credentials: { username: string, password: string, appKey: string },
   *   paths?: Record<string, string>,
   *   timeoutMs?: number,
   *   fetchImpl?: typeof fetch,
   * }} options
   */
  constructor(options) {
    this.baseUrl = (options?.baseUrl ?? 'https://ewb.gst.gov.in').replace(/\/+$/, '');
    if (!options?.credentials?.username || !options.credentials?.password || !options.credentials?.appKey) {
      throw new TypeError('EWB credentials require username, password and appKey');
    }
    this.credentials = options.credentials;
    this.paths = {
      authenticate: '/ewbapi/authenticate',
      generate: '/ewbapi/generate',
      cancel: '/ewbapi/cancel',
      get: '/ewbapi/get',
      ...(options.paths ?? {}),
    };
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl;
    this.token = null;
  }

  async authenticate() {
    if (this.token) return this.token;
    const response = await requestJson(`${this.baseUrl}${this.paths.authenticate}`, {
      method: 'POST',
      body: {
        action: 'ACCESSTOKEN',
        username: this.credentials.username,
        password: this.credentials.password,
        appkey: this.credentials.appKey,
      },
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    const token = response.body?.authtoken;
    if (!token) throw new GstApiError('EWB authenticate returned no authtoken', { status: response.status, body: response.body });
    this.token = token;
    return token;
  }

  /** @param {any} invoice @param {Parameters<typeof buildEwbPayload>[1]} options */
  async generate(invoice, options) {
    const { payload, validation } = buildEwbPayload(invoice, options);
    if (!validation.valid) {
      const error = new GstApiError('e-way bill payload failed local validation', { code: 'LOCAL_VALIDATION', body: validation });
      error.validation = validation;
      throw error;
    }
    const token = await this.authenticate();
    const response = await requestJson(`${this.baseUrl}${this.paths.generate}`, {
      method: 'POST',
      headers: { authtoken: token },
      body: payload,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    return {
      ewbNo: response.body?.ewayBillNo ?? response.body?.ewbNo,
      ewbDate: response.body?.ewayBillDate ?? response.body?.ewbDate,
      validUpto: response.body?.validUpto,
      raw: response.body,
    };
  }

  /** @param {{ ewbNo: string | number, reason?: string, remark?: string }} input */
  async cancel({ ewbNo, reason = '4', remark = '' }) {
    const token = await this.authenticate();
    const response = await requestJson(`${this.baseUrl}${this.paths.cancel}`, {
      method: 'POST',
      headers: { authtoken: token },
      body: { ewbNo: String(ewbNo), cnlRsn: String(reason), cnlRem: remark },
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    return response.body;
  }

  /** @param {string | number} ewbNo */
  async get(ewbNo) {
    const token = await this.authenticate();
    const response = await requestJson(`${this.baseUrl}${this.paths.get}?ewbNo=${encodeURIComponent(String(ewbNo))}`, {
      method: 'GET',
      headers: { authtoken: token },
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    return response.body;
  }
}
