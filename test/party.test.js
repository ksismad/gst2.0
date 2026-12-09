import test from 'node:test';
import assert from 'node:assert/strict';
import { buildParty, partiesFromRows } from '../src/domain/party.js';
import { parseCsv } from '../src/documents/csv.js';
import { generateGstin } from '../src/domain/gstin.js';

const GSTIN = generateGstin('27', 'AAGCB7383J');

test('buildParty derives state and PAN from the GSTIN', () => {
  const result = buildParty({ gstin: GSTIN, legalName: 'Example Seller Pvt Ltd', pincode: '411001' });
  assert.equal(result.valid, true);
  assert.equal(result.party.stateCode, '27');
  assert.equal(result.party.stateName, 'Maharashtra');
  assert.equal(result.party.pan, 'AAGCB7383J');
  assert.equal(result.party.gstin, GSTIN);
  assert.equal(result.party.legalName, 'Example Seller Pvt Ltd');
});

test('buildParty keeps missing profile facts explicit', () => {
  const result = buildParty({ gstin: GSTIN });
  assert.equal(result.valid, true);
  assert.equal(result.party.legalName, null);
  assert.equal(result.warnings[0].code, 'LEGAL_NAME_MISSING');
});

test('buildParty rejects a bad GSTIN and bad contact fields', () => {
  const result = buildParty({ gstin: '27AAGCB7383J1Z9', pincode: '41', email: 'nope', phone: 'call me' });
  assert.equal(result.valid, false);
  const codes = result.errors.map((error) => error.code);
  assert.ok(codes.includes('CHECKSUM'));
  assert.ok(codes.includes('PINCODE'));
  assert.ok(codes.includes('EMAIL'));
  assert.ok(codes.includes('PHONE'));
});

test('partiesFromRows imports a client CSV and reports bad rows', () => {
  const csv = `gstin,legalName,city,pincode,email
${GSTIN},Example Seller Pvt Ltd,Pune,411001,seller@example.test
27AAGCB7383J1Z9,Bad Row,Pune,411001,bad@example.test
`;
  const result = partiesFromRows(parseCsv(csv));
  assert.equal(result.parties.length, 1);
  assert.equal(result.parties[0].location, 'Pune');
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].row, 3);
});

test('partiesFromRows requires a gstin column', () => {
  const result = partiesFromRows(parseCsv('name,city\nExample,Pune\n'));
  assert.equal(result.parties.length, 0);
  assert.equal(result.errors[0].code, 'HEADER');
});
