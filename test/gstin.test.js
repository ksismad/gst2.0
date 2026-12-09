import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateGstin,
  gstinCheckDigit,
  isValidGstin,
  normalizeGstin,
  validateGstin,
} from '../src/domain/gstin.js';
import { stateCodeOf, stateOf } from '../src/domain/states.js';

const PAN = 'AAGCB7383J';

test('generated GSTIN round-trips through validation', () => {
  const gstin = generateGstin('29', PAN);
  assert.equal(gstin.length, 15);
  assert.match(gstin, /^29AAGCB7383J1Z[0-9A-Z]$/);
  const result = validateGstin(gstin);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.stateCode, '29');
  assert.equal(result.stateName, 'Karnataka');
  assert.equal(result.pan, PAN);
  assert.equal(result.panEntityType, 'Company');
  assert.equal(result.registrationSuffix, '1');
  assert.equal(result.checksumOk, true);
});

test('check digit is deterministic and case-insensitive input is normalised', () => {
  const upper = generateGstin('27', PAN, '2');
  const lower = `${upper.slice(0, 14)}${upper[14].toLowerCase()}`;
  assert.equal(normalizeGstin(lower), upper);
  assert.equal(gstinCheckDigit(upper.slice(0, 14)), upper[14]);
  assert.equal(isValidGstin(` ${upper.slice(0, 7)}-${upper.slice(7)} `), true);
});

test('a single wrong character is a checksum failure', () => {
  const gstin = generateGstin('07', 'AAACR5055K');
  const wrong = `${gstin.slice(0, 14)}${gstin[14] === 'A' ? 'B' : 'A'}`;
  const result = validateGstin(wrong);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.code === 'CHECKSUM'));
});

test('structural errors are reported with codes', () => {
  assert.equal(validateGstin('').errors[0].code, 'LENGTH');
  assert.equal(validateGstin('29AAGCB7383J1Z').errors[0].code, 'LENGTH');
  const badFormat = validateGstin('29AAGCB7383J1X5');
  assert.equal(badFormat.errors[0].code, 'FORMAT');
  assert.equal(validateGstin('98AAGCB7383J1Z0').errors[0].code, 'STATE_CODE');
});

test('TDS and TCS registrations are not rejected as malformed', () => {
  const tds = validateGstin('27ABCFE1234F1D5');
  assert.equal(tds.valid, true, JSON.stringify(tds.errors));
  assert.equal(tds.layout, 'pan');
  assert.equal(tds.registrationType, 'tds');
  assert.equal(tds.identifierType, 'PAN');
  assert.equal(tds.pan, 'ABCFE1234F');

  const tcs = validateGstin('27ABCFE1234F1C7');
  assert.equal(tcs.valid, true, JSON.stringify(tcs.errors));
  assert.equal(tcs.registrationType, 'tcs');
  assert.equal(tcs.stateName, 'Maharashtra');
});

test('a deductor registered on its TAN exposes the TAN, not a PAN', () => {
  const result = validateGstin('27MUMA12345B1D5');
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.identifierType, 'TAN');
  assert.equal(result.tan, 'MUMA12345B');
  assert.equal(result.pan, null);
  assert.equal(result.panEntityType, null);
  assert.equal(result.registrationType, 'tds');
  assert.ok(result.warnings.some((warning) => warning.code === 'TAN_REGISTRATION'));
});

test('non-resident OIDAR and UIN layouts are parsed rather than guessed', () => {
  const oidar = validateGstin('9917USA29016OS6');
  assert.equal(oidar.valid, true, JSON.stringify(oidar.errors));
  assert.equal(oidar.layout, 'non_resident');
  assert.equal(oidar.stateName, null);
  assert.equal(oidar.holderCode, 'USA');
  assert.equal(oidar.registrationYear, 2017);
  assert.equal(oidar.pan, null);
  assert.ok(oidar.warnings.some((warning) => warning.code === 'NON_RESIDENT'));

  const uin = validateGstin('2317UNO00001UND');
  assert.equal(uin.valid, true, JSON.stringify(uin.errors));
  assert.equal(uin.layout, 'uin');
  assert.equal(uin.stateName, 'Madhya Pradesh');
  assert.equal(uin.holderCode, 'UNO');
  assert.equal(uin.registrationYear, 2017);
  assert.ok(uin.warnings.some((warning) => warning.code === 'UIN'));
});

test('the retired state code 28 is kept but flagged', () => {
  const result = validateGstin('28AAGCB7383J1Z6');
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.stateName, 'Andhra Pradesh (retired)');
  assert.ok(result.warnings.some((warning) => warning.code === 'RETIRED_STATE'));
});

test('generate rejects a malformed PAN', () => {
  assert.throws(() => generateGstin('29', 'AAGCB738'), /pan must match/);
  assert.throws(() => generateGstin('2X', PAN), /stateCode/);
  assert.throws(() => generateGstin('29', PAN, '0'), /suffix/);
});

test('state lookups accept codes, names and aliases', () => {
  assert.equal(stateCodeOf('7'), '07');
  assert.equal(stateCodeOf('Delhi'), '07');
  assert.equal(stateCodeOf('nct of delhi'), '07');
  assert.equal(stateCodeOf('karnataka'), '29');
  assert.equal(stateCodeOf('Atlantis'), null);
  assert.equal(stateOf('38').name, 'Ladakh');
});
