/**
 * Catalog of Indian GST compliance forms.
 *
 * This is a map of the public form set, not a claim that every form is fully
 * automated. Each entry says what the workbench can do with it:
 *
 *   build    - compute a preparation document from your books
 *   download - pull the provider's document through a GSP session
 *   upload   - send a document to the provider for processing/filing
 *   view     - reference only; the portal or the provider owns the action
 *
 * Due dates are the general statutory dates. Extensions, QRMP and the
 * taxpayer's turnover change them; confirm on the portal before relying on a
 * date. See docs at https://www.gst.gov.in and the CBIC notifications.
 */

/** @typedef {'returns'|'annual'|'payments'|'refunds'|'job-work'|'registration'|'e-invoice'} FormCategory */

function form(code, name, category, details) {
  return Object.freeze({
    code,
    name,
    category,
    who: details.who,
    frequency: details.frequency,
    purpose: details.purpose,
    due: details.due,
    build: details.build ?? false,
    download: details.download ?? false,
    upload: details.upload ?? false,
    notes: details.notes ?? null,
  });
}

export const FORM_CATEGORIES = Object.freeze([
  { id: 'returns', label: 'Returns and statements' },
  { id: 'annual', label: 'Annual returns and reconciliation' },
  { id: 'payments', label: 'Payments, ledgers and challans' },
  { id: 'job-work', label: 'Job work and movement' },
  { id: 'refunds', label: 'Refunds and bonds' },
  { id: 'registration', label: 'Registration and notices' },
  { id: 'e-invoice', label: 'e-Invoice and e-Way bill' },
]);

export const GST_FORMS = Object.freeze([
  form('GSTR-1', 'Details of outward supplies', 'returns', {
    who: 'Regular taxpayer',
    frequency: 'Monthly, or quarterly under QRMP',
    purpose: 'Invoice-level outward supplies, credit/debit notes, exports, nil and HSN summary.',
    due: '11th of the next month (monthly); 13th after the quarter (QRMP)',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-1A', 'Amendment of outward supplies', 'returns', {
    who: 'Regular taxpayer',
    frequency: 'Once per period, before GSTR-3B',
    purpose: 'Add or amend GSTR-1 details after the return was filed but before GSTR-3B.',
    due: 'Before filing GSTR-3B for the period',
    download: true,
    upload: true,
    notes: 'Amendments can also be reported in the next GSTR-1; GSTR-1A avoids carrying them forward.',
  }),
  form('IFF', 'Invoice Furnishing Facility', 'returns', {
    who: 'QRMP taxpayer',
    frequency: 'Monthly for the first two months of a quarter',
    purpose: 'B2B invoices and registered credit/debit notes so recipients get ITC early.',
    due: '13th of the next month',
    build: true,
    download: true,
    upload: true,
    notes: 'Only B2B, CDNR and their amendments. The quarterly GSTR-1 remains mandatory.',
  }),
  form('GSTR-2A', 'Auto-drafted inward supplies', 'returns', {
    who: 'Regular taxpayer',
    frequency: 'Monthly, dynamic',
    purpose: 'View of inward supplies and ITC based on suppliers’ GSTR-1/IFF.',
    due: 'Dynamic',
    download: true,
    notes: 'Read-only. Reconciliation uses GSTR-2B, which is static for the period.',
  }),
  form('GSTR-2B', 'Auto-drafted ITC statement', 'returns', {
    who: 'Regular taxpayer',
    frequency: 'Monthly, static',
    purpose: 'Static ITC statement used for GSTR-3B and IMS reconciliation.',
    due: 'Generated on the 14th of the next month',
    download: true,
  }),
  form('GSTR-3B', 'Monthly/quarterly summary return and payment', 'returns', {
    who: 'Regular taxpayer',
    frequency: 'Monthly, or quarterly under QRMP',
    purpose: 'Summary outward supplies, ITC, reverse charge and tax payment.',
    due: '20th of the next month (turnover up to ₹5 crore); 22nd or 24th for larger turnover; QRMP 22nd/24th after the quarter',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-3A', 'Notice to return defaulter', 'registration', {
    who: 'Taxpayer who has not filed GSTR-3B',
    frequency: 'Event based',
    purpose: 'System notice asking the defaulter to file within 15 days.',
    due: 'Within 15 days of the notice',
    download: true,
    notes: 'A notice, not a return. Filing the missing GSTR-3B is the remedy.',
  }),
  form('GSTR-4', 'Annual return for composition taxpayers', 'annual', {
    who: 'Composition taxpayer',
    frequency: 'Annual',
    purpose: 'Composition turnover, tax, ITC and payments for the financial year.',
    due: '30 April following the financial year (extensions are common)',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-4A', 'Auto-drafted composition inward supplies', 'annual', {
    who: 'Composition taxpayer',
    frequency: 'Annual, dynamic',
    purpose: 'Auto-drafted inward supplies to assist GSTR-4.',
    due: 'Dynamic',
    download: true,
  }),
  form('GSTR-5', 'Return for non-resident taxable persons', 'returns', {
    who: 'Non-resident taxable person',
    frequency: 'Monthly',
    purpose: 'Outward supplies, ITC and tax for a non-resident taxable person.',
    due: '20th of the next month',
    download: true,
    upload: true,
  }),
  form('GSTR-5A', 'OIDAR return', 'returns', {
    who: 'OIDAR service provider',
    frequency: 'Monthly',
    purpose: 'Supplies of online information and database access services to non-taxable persons in India.',
    due: '20th of the next month',
    download: true,
    upload: true,
  }),
  form('GSTR-6', 'Return for input service distributors', 'returns', {
    who: 'Input Service Distributor (ISD)',
    frequency: 'Monthly',
    purpose: 'Distribute input tax credit to units through ISD credit documents.',
    due: '13th of the next month',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-6A', 'Auto-drafted ISD inward supplies', 'returns', {
    who: 'Input Service Distributor',
    frequency: 'Monthly, dynamic',
    purpose: 'Auto-drafted inward supplies available to the ISD.',
    due: 'Dynamic',
    download: true,
  }),
  form('GSTR-7', 'Return for tax deducted at source', 'returns', {
    who: 'Government/authority deducting TDS under section 51',
    frequency: 'Monthly',
    purpose: 'TDS deducted, deposited and pending for government contracts.',
    due: '10th of the next month',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-7A', 'TDS certificate', 'returns', {
    who: 'TDS deductor',
    frequency: 'Per deduction period',
    purpose: 'Certificate issued to the deductee for TDS deducted.',
    due: 'After GSTR-7 filing',
    download: true,
    notes: 'The deductee accepts it in their cash ledger; the certificate itself is generated by the portal.',
  }),
  form('GSTR-8', 'Statement for tax collected at source', 'returns', {
    who: 'E-commerce operator collecting TCS under section 52',
    frequency: 'Monthly',
    purpose: 'TCS collected on net taxable supplies made through the platform.',
    due: '10th of the next month',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-9', 'Annual return', 'annual', {
    who: 'Regular taxpayer (optional below ₹2 crore turnover, subject to conditions)',
    frequency: 'Annual',
    purpose: 'Consolidated outward, inward, ITC and tax paid for the financial year.',
    due: '31 December following the financial year',
    build: true,
    download: true,
    upload: true,
  }),
  form('GSTR-9A', 'Annual return for composition taxpayers (old)', 'annual', {
    who: 'Composition taxpayer for FY 2017-18 and 2018-19',
    frequency: 'Annual',
    purpose: 'Historical composition annual return; discontinued from FY 2019-20.',
    due: '31 December following the financial year',
    download: true,
    notes: 'Discontinued. Use GSTR-4 for later years.',
  }),
  form('GSTR-9C', 'Reconciliation statement and certificate', 'annual', {
    who: 'Taxpayer with aggregate turnover above ₹5 crore',
    frequency: 'Annual',
    purpose: 'Reconcile audited financial statements with GSTR-9, with CA/CMA certification.',
    due: '31 December following the financial year',
    build: true,
    download: true,
    upload: true,
    notes: 'The self-certified reconciliation is prepared by the taxpayer; certification needs a professional.',
  }),
  form('GSTR-10', 'Final return', 'registration', {
    who: 'Taxpayer whose registration is cancelled or surrendered',
    frequency: 'One time',
    purpose: 'Details of stock, capital goods and tax payable on cancellation.',
    due: 'Within 30 days of cancellation',
    download: true,
    upload: true,
  }),
  form('GSTR-11', 'Inward supplies statement for UIN holders', 'returns', {
    who: 'UIN holders and notified persons',
    frequency: 'Monthly/quarterly',
    purpose: 'Inward supplies to claim refund of tax paid.',
    due: '13th of the next month',
    download: true,
    upload: true,
  }),
  form('ITC-01', 'Declaration for claim of input tax credit', 'job-work', {
    who: 'Taxpayer claiming ITC on inputs/capital goods',
    frequency: 'Event based',
    purpose: 'Declare inputs/capital goods held on the date of registration or scheme change.',
    due: 'Within 30 days of the event',
    download: true,
    upload: true,
  }),
  form('ITC-02', 'Transfer of input tax credit', 'job-work', {
    who: 'Taxpayer transferring business/ITC',
    frequency: 'Event based',
    purpose: 'Transfer of unutilised ITC on sale, merger, demerger or lease.',
    due: 'With the transfer',
    download: true,
    upload: true,
  }),
  form('ITC-03', 'Intimation of payment on opting into composition', 'job-work', {
    who: 'Taxpayer opting into composition',
    frequency: 'Event based',
    purpose: 'Pay tax on stock of inputs/capital goods and reverse ITC.',
    due: 'Before exercising the option',
    build: true,
    download: true,
    upload: true,
  }),
  form('ITC-04', 'Statement for goods sent to job workers', 'job-work', {
    who: 'Principal sending goods to a job worker',
    frequency: 'Quarterly/half-yearly/annual by turnover',
    purpose: 'Inputs and capital goods sent to, received from, or moved between job workers.',
    due: '25th of the month after the quarter/half-year',
    build: true,
    download: true,
    upload: true,
  }),
  form('CMP-08', 'Statement for composition tax payment', 'payments', {
    who: 'Composition taxpayer',
    frequency: 'Quarterly',
    purpose: 'Self-assessed composition tax for the quarter.',
    due: '18th of the month after the quarter',
    build: true,
    download: true,
    upload: true,
  }),
  form('PMT-06', 'Challan for deposit of GST', 'payments', {
    who: 'Taxpayer making a payment',
    frequency: 'As needed; monthly under QRMP',
    purpose: 'Deposit tax, interest, penalty or fee into the electronic cash ledger.',
    due: '25th of the month for the first two QRMP months; otherwise with the return',
    build: true,
    notes: 'Generation and payment happen on the portal or through the GSP; this workbench computes the challan.',
  }),
  form('PMT-01', 'Electronic liability register', 'payments', {
    who: 'Taxpayer',
    frequency: 'Dynamic',
    purpose: 'Record of return-related and other liabilities.',
    due: 'Dynamic',
    download: true,
  }),
  form('PMT-02', 'Electronic credit ledger', 'payments', {
    who: 'Taxpayer',
    frequency: 'Dynamic',
    purpose: 'Record of ITC available and utilised.',
    due: 'Dynamic',
    download: true,
  }),
  form('PMT-05', 'Electronic cash ledger', 'payments', {
    who: 'Taxpayer',
    frequency: 'Dynamic',
    purpose: 'Record of cash deposits and payments.',
    due: 'Dynamic',
    download: true,
  }),
  form('DRC-01B', 'Liability mismatch intimation', 'registration', {
    who: 'Taxpayer with a GSTR-1 vs GSTR-3B mismatch',
    frequency: 'Event based',
    purpose: 'Intimation of liability mismatch and response.',
    due: 'As notified in the intimation',
    download: true,
  }),
  form('DRC-03', 'Voluntary payment', 'payments', {
    who: 'Taxpayer or person making a voluntary payment',
    frequency: 'As needed',
    purpose: 'Pay tax, interest, penalty or fee before a notice or within the allowed window.',
    due: 'Before the notice or within the stated period',
    build: true,
    upload: true,
  }),
  form('RFD-01', 'Application for refund', 'refunds', {
    who: 'Taxpayer claiming a refund',
    frequency: 'As needed',
    purpose: 'Refund of excess cash, ITC, exports or deemed exports.',
    due: 'Within the limitation period',
    download: true,
    upload: true,
  }),
  form('RFD-11', 'Letter of Undertaking / bond', 'refunds', {
    who: 'Exporter supplying without payment of tax',
    frequency: 'Annual',
    purpose: 'Furnish LUT/bond to export without payment of IGST.',
    due: 'Before the first such export in the year',
    download: true,
    upload: true,
  }),
  form('REG-01', 'Application for registration', 'registration', {
    who: 'New taxpayer',
    frequency: 'One time',
    purpose: 'GST registration application.',
    due: 'Within 30 days of becoming liable',
    download: true,
    notes: 'Registration needs identity and document verification on the portal.',
  }),
  form('REG-16', 'Application for cancellation', 'registration', {
    who: 'Registered taxpayer',
    frequency: 'One time',
    purpose: 'Surrender or cancel registration.',
    due: 'Within 30 days of the event',
    download: true,
  }),
  form('IRN', 'e-Invoice registration', 'e-invoice', {
    who: 'Taxpayer above the e-invoice turnover threshold',
    frequency: 'Per invoice',
    purpose: 'Register an invoice on the IRP and obtain an IRN plus signed QR code.',
    due: 'Before moving the goods / issuing the invoice to the recipient',
    build: true,
    upload: true,
    notes: 'Uses NIC IRP credentials, not the GST portal session.',
  }),
  form('EWB', 'e-Way bill', 'e-invoice', {
    who: 'Consignor/consignee moving goods above the threshold',
    frequency: 'Per consignment',
    purpose: 'Generate, update, extend or cancel an e-way bill.',
    due: 'Before the movement of goods',
    build: true,
    upload: true,
    notes: 'Uses NIC EWB credentials.',
  }),
]);

/** @param {string} code */
export function findForm(code) {
  const wanted = String(code ?? '').trim().toUpperCase().replace(/[\s_]/g, '-');
  return (
    GST_FORMS.find((entry) => entry.code.toUpperCase() === wanted) ??
    GST_FORMS.find((entry) => entry.code.toUpperCase().replace(/-/g, '') === wanted.replace(/-/g, '')) ??
    null
  );
}

export function groupedForms() {
  return FORM_CATEGORIES.map((category) => ({
    ...category,
    forms: GST_FORMS.filter((entry) => entry.category === category.id),
  }));
}

/** Short list used by the provider adapters and the Portal tab. */
export const UPLOADABLE_RETURN_TYPES = Object.freeze(
  GST_FORMS.filter((entry) => entry.upload)
    .map((entry) => entry.code)
    .filter((code) => !['IRN', 'EWB', 'PMT-06', 'DRC-03'].includes(code)),
);

export const DOWNLOADABLE_RETURN_TYPES = Object.freeze(
  GST_FORMS.filter((entry) => entry.download)
    .map((entry) => entry.code)
    .filter((code) => !['IRN', 'EWB'].includes(code)),
);

export const BUILDERS = Object.freeze({
  'GSTR-1': 'gstr1',
  'GSTR-3B': 'gstr3b',
  'GSTR-4': 'gstr4',
  'GSTR-6': 'gstr6',
  'GSTR-7': 'gstr7',
  'GSTR-8': 'gstr8',
  'GSTR-9': 'gstr9',
  'GSTR-9C': 'gstr9c',
  'ITC-03': 'itc03',
  'ITC-04': 'itc04',
  'CMP-08': 'cmp08',
  'PMT-06': 'pmt06',
  'DRC-03': 'drc03',
  'IRN': 'irn',
  'EWB': 'ewb',
});

export const FORM_SET_NOTICE =
  'Due dates and eligibility are general statutory rules; extensions, QRMP and turnover thresholds can change them.';
