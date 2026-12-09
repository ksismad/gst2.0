/**
 * Transport crypto for the NIC adapters.
 *
 * `aes-256-gcm-v1` is this toolkit's own envelope: base64(iv[12] || tag[16]
 * || ciphertext), AES-256-GCM, key = the AppKey bytes. It exists so the
 * adapters and the mock server can exercise encrypted transport end to end.
 *
 * NIC's production IRP/EWB schemes are versioned and change; confirm the
 * current specification during onboarding before enabling encryption against
 * production. The adapters keep the envelope pluggable for that reason.
 */

import { createCipheriv, createDecipheriv, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

export const ENVELOPE = 'aes-256-gcm-v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * @param {string} appKey exactly 32 bytes when UTF-8 encoded
 * @returns {Buffer}
 */
function keyBytes(appKey) {
  const key = Buffer.from(String(appKey ?? ''), 'utf8');
  if (key.length !== 32) {
    throw new RangeError('AppKey must be exactly 32 bytes (NIC uses a 32-character key)');
  }
  return key;
}

/**
 * @param {unknown} payload
 * @param {string} appKey
 * @returns {string} base64 envelope
 */
export function encryptPayload(payload, appKey) {
  const key = keyBytes(appKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

/**
 * @param {string} envelope base64
 * @param {string} appKey
 * @returns {unknown} parsed JSON
 */
export function decryptPayload(envelope, appKey) {
  const key = keyBytes(appKey);
  const raw = Buffer.from(String(envelope ?? ''), 'base64');
  if (raw.length < IV_BYTES + TAG_BYTES) throw new TypeError('encrypted payload is too short');
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}

/** @param {number} [bytes] */
export function generateAppKey(bytes = 32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const raw = randomBytes(bytes);
  let key = '';
  for (let index = 0; index < bytes; index += 1) key += alphabet[raw[index] % alphabet.length];
  return key;
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

/**
 * Compact HS256 JWT. Used by GSP-style gateways; NIC direct APIs use their
 * own AuthToken handshake.
 *
 * @param {Record<string, unknown>} payload
 * @param {string} secret
 * @param {{ expiresInSeconds?: number, issuedAt?: number }} [options]
 */
export function signJwtHs256(payload, secret, options = {}) {
  const now = options.issuedAt ?? Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const body = { iat: now, exp: now + (options.expiresInSeconds ?? 3600), ...payload };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(body))}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64url(signature)}`;
}

/** Constant-time comparison for tokens/checksums. */
export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
