import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInvoice } from '../src/domain/tax-engine.js';
import { generateGstin } from '../src/domain/gstin.js';
import { IrpClient, buildEInvoicePayload, validateEInvoicePayload } from '../src/providers/irp.js';
import { EwbClient, buildEwbPayload, validateEwbPayload } from '../src/providers/ewb.js';
import { startMockNic, MOCK_APP_KEY } from '../src/providers/mock/nic-mock.js';
import { GstApiError } from '../src/providers/http.js';
import { decryptPayload, encryptPayload, generateAppKey } from '../src/providers/crypto.js';

const SUPPLIER = generateGstin('27', 'AAGCB7383J');
const BUYER = generateGstin('29', 'AAACR5055K');

const seller = {
  gstin: SUPPLIER,
  legalName: 'Seller Manufacturing Pvt Ltd',
  tradeName: 'Seller Works',
  address1: 'Plot 12, MIDC',
  location: 'Pune',
  pincode: '411001',
  stateCode: '27',
  phone: '9876543210',
  email: 'billing@seller.example',
};

const buyer = {
  gstin: BUYER,
  legalName: 'Buyer Trading Pvt Ltd',
  address1: '5 Industrial Layout',
  location: 'Bengaluru',
  pincode: '560001',
  stateCode: '29',
};

function makeInvoice(overrides = {}) {
  return computeInvoice({
    invoiceNumber: 'INV-001',
    invoiceDate: '2026-07-10',
    invoiceType: 'B2B',
    supplierGstin: SUPPLIER,
    recipientGstin: BUYER,
    recipientName: 'Buyer Trading Pvt Ltd',
    placeOfSupply: '29',
    lines: [{ description: 'Widget', hsn: '8471', quantity: 2, unitPrice: '500.00', rate: 18 }],
    ...overrides,
  });
}

function clientFor(url, options = {}) {
  return new IrpClient({
    baseUrl: url,
    credentials: {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      username: 'user',
      password: 'password',
      appKey: MOCK_APP_KEY,
    },
    ...options,
  });
}

test('e-invoice payload maps invoice facts to schema fields', () => {
  const { payload, validation } = buildEInvoicePayload(makeInvoice(), { seller, buyer });
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  assert.equal(payload.Version, '1.1');
  assert.equal(payload.TranDtls.TaxSch, 'GST');
  assert.equal(payload.TranDtls.SupTyp, 'B2B');
  assert.equal(payload.DocDtls.Dt, '10/07/2026');
  assert.equal(payload.SellerDtls.Gstin, SUPPLIER);
  assert.equal(payload.BuyerDtls.Pos, '29');
  assert.equal(payload.ItemList[0].HsnCd, '8471');
  assert.equal(payload.ItemList[0].AssAmt, 1000);
  assert.equal(payload.ValDtls.TotInvVal, 1180);
});

test('validation catches an invalid HSN and a bad tax split', () => {
  const { payload } = buildEInvoicePayload(makeInvoice(), { seller, buyer });
  payload.ItemList[0].HsnCd = '12';
  payload.ValDtls.CgstVal = 90;
  const validation = validateEInvoicePayload(payload);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((error) => error.code === 'HSN'));
  assert.ok(validation.errors.some((error) => error.code === 'TAX_SPLIT'));
});

test('IRP client issues, retrieves and cancels an IRN against the mock', async (t) => {
  const mock = await startMockNic();
  t.after(() => mock.close());
  const client = clientFor(mock.url);

  const invoice = makeInvoice();
  const irn = await client.generateIrn(invoice, { seller, buyer });
  assert.match(irn.irn, /^[0-9a-f]{64}$/);
  assert.equal(irn.status, 'ACT');
  assert.ok(irn.signedInvoice);

  const details = await client.getIrn(irn.irn);
  assert.equal(details.Irn, irn.irn);
  assert.equal(details.Status, 'ACT');

  const cancelled = await client.cancelIrn({ irn: irn.irn, reason: '2', remark: 'wrong amount' });
  assert.equal(cancelled.status, 'CANC');

  const after = await client.getIrn(irn.irn);
  assert.equal(after.Status, 'CANC');
});

test('encrypted transport round-trips generate and cancel through the mock', async (t) => {
  const mock = await startMockNic();
  t.after(() => mock.close());
  const client = clientFor(mock.url, { encryption: true });
  const result = await client.generateIrn(makeInvoice(), { seller, buyer });
  assert.equal(result.status, 'ACT');
  const cancelled = await client.cancelIrn({ irn: result.irn, reason: '4', remark: 'encrypted cancel' });
  assert.equal(cancelled.status, 'CANC');
  const after = await client.getIrn(result.irn);
  assert.equal(after.Status, 'CANC');
});

test('local validation blocks the call before it reaches the network', async () => {
  const client = clientFor('http://127.0.0.1:1');
  await assert.rejects(
    () => client.generateIrn(makeInvoice({ lines: [{ description: 'Bad HSN', hsn: '1', quantity: 1, unitPrice: '100.00', rate: 18 }] }), { seller, buyer }),
    (error) => error instanceof GstApiError && error.code === 'LOCAL_VALIDATION',
  );
});

test('EWB payload and client work against the mock', async (t) => {
  const mock = await startMockNic();
  t.after(() => mock.close());
  const invoice = makeInvoice();
  const { payload, validation } = buildEwbPayload(invoice, {
    seller,
    buyer,
    distanceKm: 840,
    vehicleNo: 'KA01AB1234',
    transporterId: generateGstin('29', 'AAACR5055K'),
  });
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  assert.equal(payload.fromStateCode, '27');
  assert.equal(payload.toStateCode, '29');
  assert.equal(payload.itemList[0].igstRate, 18);

  const client = new EwbClient({
    baseUrl: mock.url,
    credentials: { username: 'user', password: 'password', appKey: MOCK_APP_KEY },
  });
  const generated = await client.generate(invoice, {
    seller,
    buyer,
    distanceKm: 840,
    vehicleNo: 'KA01AB1234',
  });
  assert.match(String(generated.ewbNo), /^\d{12}$/);
  const cancelled = await client.cancel({ ewbNo: generated.ewbNo, reason: '2', remark: 'test' });
  assert.equal(cancelled.status, 'CANCELLED');
});

test('EWB validation requires a vehicle for road transport', () => {
  const { payload } = buildEwbPayload(makeInvoice(), { seller, buyer, distanceKm: 0 });
  const validation = validateEwbPayload(payload);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((error) => error.code === 'VEHICLE'));
  assert.ok(validation.errors.some((error) => error.code === 'DISTANCE'));
});

test('encryption envelope rejects a wrong key and a truncated payload', () => {
  const key = generateAppKey();
  const envelope = encryptPayload({ hello: 'world' }, key);
  assert.deepEqual(decryptPayload(envelope, key), { hello: 'world' });
  assert.throws(() => decryptPayload(envelope, generateAppKey()), /unable to authenticate|bad decrypt/i);
  assert.throws(() => decryptPayload('AAAA', key), /too short/);
});
