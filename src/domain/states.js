/**
 * GST state codes as published by the GST Council / GSTN.
 *
 * Codes are strings on purpose: GSTN documents put them in JSON as strings
 * ("27", not 27), and leading zeros matter ("01" is Jammu & Kashmir).
 *
 * Code 25 (Daman and Diu) is retained as a legacy entry because pre-2020
 * records still reference it; new registrations use 26.
 */

/** @typedef {{ code: string, name: string, type: 'state' | 'ut' | 'other', aliases?: string[] }} GstState */

/** @type {GstState[]} */
export const STATES = [
  { code: '01', name: 'Jammu and Kashmir', type: 'ut', aliases: ['jammu & kashmir', 'j&k', 'jk'] },
  { code: '02', name: 'Himachal Pradesh', type: 'state', aliases: ['hp'] },
  { code: '03', name: 'Punjab', type: 'state' },
  { code: '04', name: 'Chandigarh', type: 'ut' },
  { code: '05', name: 'Uttarakhand', type: 'state', aliases: ['uttaranchal'] },
  { code: '06', name: 'Haryana', type: 'state' },
  { code: '07', name: 'Delhi', type: 'ut', aliases: ['nct of delhi', 'new delhi'] },
  { code: '08', name: 'Rajasthan', type: 'state' },
  { code: '09', name: 'Uttar Pradesh', type: 'state', aliases: ['up'] },
  { code: '10', name: 'Bihar', type: 'state' },
  { code: '11', name: 'Sikkim', type: 'state' },
  { code: '12', name: 'Arunachal Pradesh', type: 'state' },
  { code: '13', name: 'Nagaland', type: 'state' },
  { code: '14', name: 'Manipur', type: 'state' },
  { code: '15', name: 'Mizoram', type: 'state' },
  { code: '16', name: 'Tripura', type: 'state' },
  { code: '17', name: 'Meghalaya', type: 'state' },
  { code: '18', name: 'Assam', type: 'state' },
  { code: '19', name: 'West Bengal', type: 'state', aliases: ['wb', 'bengal'] },
  { code: '20', name: 'Jharkhand', type: 'state' },
  { code: '21', name: 'Odisha', type: 'state', aliases: ['orissa'] },
  { code: '22', name: 'Chhattisgarh', type: 'state', aliases: ['chattisgarh'] },
  { code: '23', name: 'Madhya Pradesh', type: 'state', aliases: ['mp'] },
  { code: '24', name: 'Gujarat', type: 'state' },
  { code: '25', name: 'Daman and Diu', type: 'ut', aliases: ['daman & diu', 'legacy'] },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', type: 'ut', aliases: ['dadra & nagar haveli', 'dnh', 'dd'] },
  { code: '27', name: 'Maharashtra', type: 'state' },
  { code: '28', name: 'Andhra Pradesh (retired)', type: 'state', aliases: ['andhra pradesh old'] },
  { code: '29', name: 'Karnataka', type: 'state' },
  { code: '30', name: 'Goa', type: 'state' },
  { code: '31', name: 'Lakshadweep', type: 'ut' },
  { code: '32', name: 'Kerala', type: 'state' },
  { code: '33', name: 'Tamil Nadu', type: 'state', aliases: ['tn'] },
  { code: '34', name: 'Puducherry', type: 'ut', aliases: ['pondicherry'] },
  { code: '35', name: 'Andaman and Nicobar Islands', type: 'ut', aliases: ['andaman & nicobar', 'a&n'] },
  { code: '36', name: 'Telangana', type: 'state' },
  { code: '37', name: 'Andhra Pradesh', type: 'state', aliases: ['ap'] },
  { code: '38', name: 'Ladakh', type: 'ut' },
  { code: '96', name: 'Other Country', type: 'other', aliases: ['foreign', 'export'] },
  { code: '97', name: 'Other Territory', type: 'other', aliases: ['other'] },
  { code: '99', name: 'Other Countries (OIDAR/UIN)', type: 'other', aliases: ['oidar', 'uin', 'non-resident'] },
];

/** @type {Map<string, GstState>} */
const byCode = new Map(STATES.map((s) => [s.code, s]));

/** @type {Map<string, GstState>} */
const byName = new Map();
for (const state of STATES) {
  byName.set(normalizeName(state.name), state);
  for (const alias of state.aliases ?? []) byName.set(normalizeName(alias), state);
}

function normalizeName(value) {
  return String(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Resolve a state code or name to its canonical 2-digit code.
 * @param {string | number} input
 * @returns {string | null}
 */
export function stateCodeOf(input) {
  if (input === null || input === undefined) return null;
  const text = String(input).trim();
  if (/^\d{1,2}$/.test(text)) {
    const code = text.padStart(2, '0');
    return byCode.has(code) ? code : null;
  }
  return byName.get(normalizeName(text))?.code ?? null;
}

/**
 * @param {string | number} input
 * @returns {GstState | null}
 */
export function stateOf(input) {
  const code = stateCodeOf(input);
  return code === null ? null : byCode.get(code) ?? null;
}

/** @param {string | number} input */
export function stateNameOf(input) {
  return stateOf(input)?.name ?? null;
}

/** @param {string | number} input */
export function isUnionTerritory(input) {
  return stateOf(input)?.type === 'ut';
}
