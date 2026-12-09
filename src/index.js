/**
 * gst-forge public API.
 *
 * Everything is local and synchronous except the NIC adapters. Import from
 * here rather than reaching into src/ paths.
 */

export { STATES, stateCodeOf, stateOf, stateNameOf, isUnionTerritory } from './domain/states.js';
export {
  validateGstin,
  isValidGstin,
  generateGstin,
  gstinCheckDigit,
  normalizeGstin,
  PAN_ENTITY_TYPES,
  REGISTRATION_TYPES,
} from './domain/gstin.js';
export { estimateExposure, estimateReturnExposure, DEFAULT_EXPOSURE_POLICY } from './domain/exposure.js';
export {
  parseScaled,
  toPaise,
  toMilli,
  applyRate,
  applyRateDivided,
  roundToRupee,
  divRoundHalfUp,
  mulDivRound,
  sum,
  toRupees,
  formatINR,
} from './domain/money.js';
export { HsnIndex, defaultHsnIndex, loadHsnFile, isStandardRate, RATE_SLABS, SAMPLE_DATA_NOTICE } from './domain/rates.js';
export { determinePlaceOfSupply, classifySupply, splitFor } from './domain/place-of-supply.js';
export { computeLine, computeInvoice, summariseByRate, GstValidationError } from './domain/tax-engine.js';
export { buildParty, partiesFromRows } from './domain/party.js';
export {
  buildClient,
  mergeClient,
  clientsFromRows,
  clientsToCsv,
  clientCompleteness,
  clientDueDates,
  clientDashboard,
  CLIENT_STATUSES,
  CONSTITUTIONS,
  SCHEMES,
  FILING_FREQUENCIES,
} from './domain/client-master.js';

export {
  GST_SCHEMA_VERSION,
  parseFp,
  fpOf,
  toIsoDate,
  gstrDate,
  einvoiceDate,
  isDateInPeriod,
  financialYearOf,
  dueDate,
  stableStringify,
  sha256,
  jsonSafe,
} from './documents/common.js';
export { buildGstr1, validateGstr1, B2CL_THRESHOLD_PAISE } from './documents/gstr1.js';
export { importGstr1 } from './documents/gstr1-import.js';
export { buildGstr3b, computeLiability } from './documents/gstr3b.js';
export { parseCsv, parseInvoiceCsv, invoicesToCsv } from './documents/csv.js';
export { salesReport } from './documents/reports.js';
export { reconcile2b, planIms, normalizeGstr2b } from './documents/recon.js';
export { checkEInvoiceArithmetic } from './documents/einvoice-check.js';
export { syncReturns, periodRange } from './documents/sync.js';
export {
  GST_FORMS,
  FORM_CATEGORIES,
  FORM_SET_NOTICE,
  findForm,
  groupedForms,
  UPLOADABLE_RETURN_TYPES,
  DOWNLOADABLE_RETURN_TYPES,
  BUILDERS,
} from './documents/catalog.js';
export { buildGstr9, reconcileGstr9c, normaliseAnnualGstr1 } from './documents/annual.js';
export {
  buildGstr4,
  buildCmp08,
  buildGstr6,
  buildGstr7,
  buildGstr8,
  buildItc04,
  buildPmt06,
  buildDrc03,
  SPECIAL_BUILDERS,
} from './documents/special.js';
export { createFileArchive } from './storage/archive.js';

export { IrpClient, buildEInvoicePayload, validateEInvoicePayload, EINVOICE_VERSION } from './providers/irp.js';
export { EwbClient, buildEwbPayload, validateEwbPayload } from './providers/ewb.js';
export { GstnClient, GSP_RETURN_TYPES } from './providers/gstn.js';
export { GstApiError, requestJson } from './providers/http.js';
export { encryptPayload, decryptPayload, generateAppKey, signJwtHs256, ENVELOPE } from './providers/crypto.js';
export { startServer } from './server.js';
export { startMockNic, createMockNic, MOCK_APP_KEY } from './providers/mock/nic-mock.js';
