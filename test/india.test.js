import test from 'node:test';
import assert from 'node:assert/strict';
import { validateHsn, validateIfsc, validatePan } from '../src/domain/india.js';
import { buildClient } from '../src/domain/client-master.js';

test('PAN structure and entity code are read, not looked up', () => {
  const company = validatePan('aagcb7383j');
  assert.equal(company.valid, true);
  assert.equal(company.pan, 'AAGCB7383J');
  assert.equal(company.entityType, 'Company');
  assert.equal(validatePan('AAGCB738J').valid, false);
  assert.equal(validatePan('AAGC17383J').valid, false);
});

test('IFSC must have the RBI structure and only known prefixes name a bank', () => {
  const hdfc = validateIfsc('hdfc0001234');
  assert.equal(hdfc.valid, true);
  assert.equal(hdfc.ifsc, 'HDFC0001234');
  assert.equal(hdfc.bankName, 'HDFC Bank');
  assert.equal(hdfc.branchCode, '001234');
  assert.equal(validateIfsc('ZZZZ0001234').bankName, null);
  assert.equal(validateIfsc('HDFC1001234').valid, false);
});

test('HSN/SAC accepts the four public lengths and rejects gaps', () => {
  assert.equal(validateHsn('84').level, 'chapter');
  assert.equal(validateHsn('8471').level, 'heading');
  assert.equal(validateHsn('847130').level, 'subheading');
  assert.equal(validateHsn('84713010').level, 'tariff');
  assert.equal(validateHsn('84713').valid, false);
  assert.equal(validateHsn('84A1').valid, false);
  assert.equal(validateHsn('998314').service, true);
});

test('the client master rejects a PAN that contradicts the GSTIN', () => {
  const result = buildClient({
    gstin: '27AAGCB7383J1Z8',
    legalName: 'Example',
    pan: 'ABCDE1234F',
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'PAN_MISMATCH'));
});

test('the client master rejects a malformed bank IFSC and signatory PAN', () => {
  const result = buildClient({
    gstin: '27AAGCB7383J1Z8',
    legalName: 'Example',
    bankAccounts: [{ bankName: 'Bank', accountNumber: '123456789012', ifsc: 'HDFC1001234' }],
    signatories: [{ name: 'Asha Rao', pan: 'ABCD1234F' }],
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'IFSC'));
  assert.ok(result.errors.some((error) => error.code === 'SIGNATORY_PAN'));
});
