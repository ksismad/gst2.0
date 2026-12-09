/**
 * Rate slabs and HSN/SAC lookup.
 *
 * The bundled dataset is a small, explicitly labelled sample so the toolkit
 * runs offline. Rates change by notification; import the current CBIC data
 * with `loadHsnFile()` before filing. Lookup uses longest-prefix matching,
 * which mirrors how HSN chapters (2, 4, 6 or 8 digits) are structured.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sourceRoot } from '../paths.js';

/** Active GST rate slabs, in percent. */
export const RATE_SLABS = Object.freeze([0, 0.1, 0.25, 1.5, 3, 5, 12, 18, 28]);

export const SAMPLE_DATA_NOTICE =
  'Bundled HSN data is a sample for development. Import current CBIC rates before filing.';

const SAMPLE_PATH = join(sourceRoot(), 'data', 'hsn-sample.json');

function normalizeCode(code) {
  const digits = String(code ?? '').replace(/\D/g, '');
  if (digits.length < 2 || digits.length > 8) {
    throw new TypeError(`HSN/SAC code must contain 2 to 8 digits, got ${JSON.stringify(code)}`);
  }
  return digits;
}

/**
 * @typedef {{ hsn: string, description: string, rate: number, cessRate?: number, unit?: string, service?: boolean }} HsnEntry
 */

/** @param {HsnEntry} entry */
function assertEntry(entry, index) {
  if (!entry || typeof entry !== 'object') throw new TypeError(`HSN entry ${index} must be an object`);
  const code = normalizeCode(entry.hsn);
  if (code.length !== String(entry.hsn).replace(/\D/g, '').length) {
    throw new TypeError(`HSN entry ${index} has a malformed code`);
  }
  if (typeof entry.rate !== 'number' || !Number.isFinite(entry.rate) || entry.rate < 0 || entry.rate > 100) {
    throw new TypeError(`HSN entry ${index} has an invalid rate`);
  }
  if (entry.cessRate !== undefined && (typeof entry.cessRate !== 'number' || entry.cessRate < 0)) {
    throw new TypeError(`HSN entry ${index} has an invalid cessRate`);
  }
}

export class HsnIndex {
  /** @param {HsnEntry[]} entries */
  constructor(entries) {
    this.entries = [];
    /** @type {Map<string, HsnEntry>} */
    this.byCode = new Map();
    entries.forEach((entry, index) => {
      assertEntry(entry, index);
      const normalized = { ...entry, hsn: normalizeCode(entry.hsn) };
      this.entries.push(normalized);
      this.byCode.set(normalized.hsn, normalized);
    });
    if (this.byCode.size === 0) throw new RangeError('HSN index requires at least one entry');
  }

  /**
   * @param {string} code
   * @returns {{ entry: HsnEntry, matchedCode: string, exact: boolean } | null}
   */
  lookup(code) {
    const digits = normalizeCode(code);
    for (let length = digits.length; length >= 2; length -= 1) {
      const candidate = digits.slice(0, length);
      const entry = this.byCode.get(candidate);
      if (entry) return { entry, matchedCode: candidate, exact: candidate === digits };
    }
    return null;
  }

  /** @param {string} code */
  rateFor(code) {
    return this.lookup(code)?.entry.rate ?? null;
  }
}

let defaultIndex = null;

/** Lazily load the bundled sample dataset. */
export function defaultHsnIndex() {
  if (defaultIndex === null) {
    const raw = JSON.parse(readFileSync(SAMPLE_PATH, 'utf8'));
    defaultIndex = new HsnIndex(raw);
  }
  return defaultIndex;
}

/**
 * Load a custom dataset from a JSON file (array of entries) or CSV with
 * `hsn,description,rate,cessRate,unit` columns. CSV parsing is deliberately
 * minimal (no quoted commas); use JSON for descriptions containing commas.
 *
 * @param {string} path
 */
export function loadHsnFile(path) {
  const text = readFileSync(path, 'utf8');
  const trimmed = text.trimStart();
  if (trimmed.startsWith('[')) {
    return new HsnIndex(JSON.parse(text));
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
  const header = lines.shift().split(',').map((cell) => cell.trim().toLowerCase());
  const position = (name) => {
    const index = header.indexOf(name);
    if (index === -1) throw new TypeError(`CSV is missing required column ${name}`);
    return index;
  };
  const codeIndex = position('hsn');
  const descriptionIndex = position('description');
  const rateIndex = position('rate');
  const cessIndex = header.indexOf('cessrate');
  const unitIndex = header.indexOf('unit');
  const entries = lines.map((line) => {
    const cells = line.split(',');
    return {
      hsn: cells[codeIndex],
      description: cells[descriptionIndex],
      rate: Number(cells[rateIndex]),
      ...(cessIndex !== -1 && cells[cessIndex] !== '' ? { cessRate: Number(cells[cessIndex]) } : {}),
      ...(unitIndex !== -1 && cells[unitIndex] ? { unit: cells[unitIndex] } : {}),
    };
  });
  return new HsnIndex(entries);
}

/** @param {number} rate */
export function isStandardRate(rate) {
  return RATE_SLABS.includes(rate);
}
