/**
 * gst-forge workbench front-end.
 *
 * Plain browser script: no framework, no build step, no network calls except
 * to this local server. Saved invoices live in localStorage on this machine.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'gstforge.workspace.v1';
  const $ = (id) => document.getElementById(id);
  const INR = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const UQC = [
    'NOS', 'OTH', 'KGS', 'MTR', 'LTR', 'SQM', 'BOX', 'PAC', 'SET', 'DOZ',
    'GMS', 'TON', 'BAG', 'BTL', 'CAN', 'CTN', 'DRM', 'GLL', 'GRM', 'KLR',
    'MLT', 'PCS', 'PRS', 'QTL', 'ROL', 'SQF', 'TBS', 'TGM', 'THD', 'TUB',
    'UGS', 'UNT', 'YDS',
  ];

  const todayIso = () => new Date().toISOString().slice(0, 10);
  const periodOf = (iso) => `${iso.slice(5, 7)}${iso.slice(0, 4)}`;

  function money(value) {
    const number = Number(value ?? 0);
    return Number.isFinite(number) ? INR.format(number) : '—';
  }

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function api(path, options) {
    let response;
    try {
      response = await fetch(path, options);
    } catch (error) {
      return { ok: false, status: 0, data: { error: { code: 'NETWORK', message: error.message } } };
    }
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: { code: 'NON_JSON', message: text.slice(0, 400) } };
    }
    return { ok: response.ok, status: response.status, data };
  }

  function post(path, body) {
    return api(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  function setSummary(id, html, tone) {
    const node = $(id);
    node.className = 'summary' + (tone ? ` ${tone}` : '');
    node.innerHTML = html;
  }

  function print(id, value) {
    $(id).textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  }

  function issues(rows, limit = 6, kind = 'bad') {
    if (!Array.isArray(rows) || rows.length === 0) return '';
    const shown = rows.slice(0, limit).map((issue) => {
      const where = issue.path ? `${esc(issue.path)}: ` : '';
      return `<li>${where}${esc(issue.message ?? issue.code ?? 'issue')}</li>`;
    });
    const more = rows.length > limit ? `<li>+${rows.length - limit} more</li>` : '';
    return `<ul class="errors ${kind}">${shown.join('')}${more}</ul>`;
  }

  function errorBanner(data) {
    const error = data?.error ?? {};
    return `<span class="bad">${esc(error.code ?? 'ERROR')}</span> · ${esc(error.message ?? 'request failed')}${issues(error.details, 6)}`;
  }

  // ---------------------------------------------------------------- workspace

  function loadWorkspace() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function storeWorkspace(items) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  }

  function renderOverview() {
    const items = loadWorkspace();
    const sum = items.reduce(
      (acc, item) => {
        const totals = item.computation?.totals ?? {};
        acc.taxable += Number(totals.taxableValue ?? 0);
        acc.tax += Number(totals.totalTax ?? 0);
        acc.total += Number(totals.grandTotal ?? 0);
        return acc;
      },
      { taxable: 0, tax: 0, total: 0 },
    );

    const cards = [
      ['Invoices', String(items.length), 'saved on this machine'],
      ['Clients', String(loadParties().length), 'in the client master'],
      ['Taxable value', `₹${money(sum.taxable)}`, 'across saved invoices'],
      ['Tax', `₹${money(sum.tax)}`, 'CGST + SGST + IGST + cess'],
      ['Invoice value', `₹${money(sum.total)}`, 'including round-off'],
    ];
    $('ov-stats').innerHTML = cards
      .map(([label, value, hint]) => `<div class="stat"><div class="label">${label}</div><div class="value">${value}</div><div class="hint">${hint}</div></div>`)
      .join('');

    const body = $('ov-table');
    if (items.length === 0) {
      body.innerHTML = '<tr><td colspan="7" class="empty">No invoices saved yet. Open Invoices, compute one, then save it.</td></tr>';
      return;
    }

    body.innerHTML = items
      .map((item) => {
        const invoice = item.invoice ?? {};
        const totals = item.computation?.totals ?? {};
        return `<tr>
          <td>${esc(invoice.invoiceNumber ?? item.id)}</td>
          <td>${esc(invoice.invoiceDate ?? '—')}</td>
          <td>${esc(invoice.invoiceType ?? '—')}</td>
          <td>${money(totals.taxableValue)}</td>
          <td>${money(totals.totalTax)}</td>
          <td>${money(totals.grandTotal)}</td>
          <td class="actions">
            <button class="ghost" data-load="${esc(item.id)}">Load</button>
            <button class="ghost" data-delete="${esc(item.id)}">Delete</button>
          </td>
        </tr>`;
      })
      .join('');
  }

  function savedInvoices() {
    return loadWorkspace().map((item) => item.invoice);
  }

  // ------------------------------------------------------------------ invoice

  function lineRow(line = {}) {
    const options = UQC.map((code) => `<option value="${code}"${(line.uqc ?? 'NOS') === code ? ' selected' : ''}>${code}</option>`).join('');
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input class="ln-desc" value="${esc(line.description ?? '')}" placeholder="Description"></td>
      <td><input class="ln-hsn" value="${esc(line.hsn ?? '')}" placeholder="8471"></td>
      <td><select class="ln-uqc">${options}</select></td>
      <td><input class="ln-qty" type="number" min="0" step="0.001" value="${esc(line.quantity ?? 1)}"></td>
      <td><input class="ln-price" inputmode="decimal" value="${esc(line.unitPrice ?? '0.00')}"></td>
      <td><input class="ln-rate" type="number" min="0" max="100" step="0.01" value="${esc(line.rate ?? 18)}"></td>
      <td><input class="ln-discount" inputmode="decimal" value="${esc(line.discount ?? '')}" placeholder="0"></td>
      <td><input class="ln-cess" type="number" min="0" step="0.01" value="${esc(line.cessRate ?? '')}" placeholder="0"></td>
      <td><button class="remove" type="button" title="Remove line" aria-label="Remove line">×</button></td>`;
    tr.querySelector('button.remove').addEventListener('click', () => {
      tr.remove();
      if ($('line-body').children.length === 0) addLine();
    });
    $('line-body').appendChild(tr);
  }

  function addLine(line) {
    lineRow(line);
  }

  function clearLines() {
    $('line-body').innerHTML = '';
  }

  function readLines() {
    return [...document.querySelectorAll('#line-body tr')].map((tr) => {
      const line = {
        description: tr.querySelector('.ln-desc').value.trim(),
        hsn: tr.querySelector('.ln-hsn').value.trim(),
        uqc: tr.querySelector('.ln-uqc').value,
        quantity: Number(tr.querySelector('.ln-qty').value || 0),
        unitPrice: tr.querySelector('.ln-price').value.trim() || '0',
        rate: Number(tr.querySelector('.ln-rate').value || 0),
      };
      const discount = tr.querySelector('.ln-discount').value.trim();
      if (discount !== '') line.discount = discount;
      const cess = tr.querySelector('.ln-cess').value.trim();
      if (cess !== '') line.cessRate = cess;
      return line;
    });
  }

  const exampleLines = () => [
    { description: 'Industrial widget', hsn: '8471', uqc: 'NOS', quantity: 2, unitPrice: '500.00', rate: 18 },
    { description: 'Freight recovered', hsn: '9965', uqc: 'OTH', quantity: 1, unitPrice: '100.00', rate: 18 },
  ];

  function readInvoice() {
    const type = $('inv-type').value;
    const invoice = {
      invoiceNumber: $('inv-number').value.trim(),
      invoiceDate: $('inv-date').value,
      invoiceType: type,
      supplierGstin: $('inv-supplier').value.trim(),
      recipientName: $('inv-recipient-name').value.trim() || undefined,
      placeOfSupply: $('inv-pos').value.trim(),
      reverseCharge: $('inv-rcm').checked,
      lines: readLines(),
    };
    const recipient = $('inv-recipient').value.trim();
    if (recipient && (type === 'B2B' || type === 'EXPORT_WP' || type === 'EXPORT_WOP')) {
      invoice.recipientGstin = recipient;
    }
    return invoice;
  }

  function fillInvoiceForm(invoice) {
    $('inv-number').value = invoice.invoiceNumber ?? '';
    $('inv-date').value = invoice.invoiceDate ?? todayIso();
    $('inv-type').value = invoice.invoiceType ?? 'B2B';
    $('inv-supplier').value = invoice.supplierGstin ?? '';
    $('inv-recipient').value = invoice.recipientGstin ?? '';
    $('inv-recipient-name').value = invoice.recipientName ?? '';
    $('inv-pos').value = invoice.placeOfSupply ?? '';
    $('inv-rcm').checked = Boolean(invoice.reverseCharge);
    clearLines();
    const lines = Array.isArray(invoice.lines) && invoice.lines.length ? invoice.lines : exampleLines();
    lines.forEach((line) => addLine(line));
  }

  function invoiceSummary(data) {
    const totals = data.totals ?? {};
    return [
      `<span class="${data.valid ? 'good' : 'bad'}">${data.valid ? 'Valid' : 'Needs attention'}</span>`,
      `${esc(data.classification ?? '—')}-state`,
      `taxable ₹${money(totals.taxableValue)}`,
      `CGST ₹${money(totals.cgst)}`,
      `SGST ₹${money(totals.sgst)}`,
      `IGST ₹${money(totals.igst)}`,
      `cess ₹${money(totals.cess)}`,
      `round-off ₹${money(totals.roundOff)}`,
      `<strong>total ₹${money(totals.grandTotal)}</strong>`,
      issues(data.errors, 6),
      issues(data.warnings, 4, 'warn'),
    ].join(' · ');
  }

  async function runCompute() {
    const invoice = readInvoice();
    const result = await post('/api/v1/tax/compute', { invoice });
    if (!result.ok) {
      setSummary('inv-summary', errorBanner(result.data), 'bad');
      print('inv-out', result.data);
      return null;
    }
    setSummary('inv-summary', invoiceSummary(result.data));
    print('inv-out', result.data);
    return { invoice, data: result.data };
  }

  async function saveComputed() {
    const computed = await runCompute();
    if (!computed) return;
    if (!computed.data.valid) {
      setSummary('inv-summary', `${invoiceSummary(computed.data)}` , 'bad');
      return;
    }
    const id = computed.invoice.invoiceNumber || `INV-${Date.now()}`;
    const items = loadWorkspace().filter((item) => item.id !== id);
    items.unshift({
      id,
      invoice: computed.invoice,
      computation: {
        valid: computed.data.valid,
        classification: computed.data.classification,
        totals: computed.data.totals,
      },
      savedAt: new Date().toISOString(),
    });
    storeWorkspace(items);
    renderOverview();
    setSummary('inv-summary', `${invoiceSummary(computed.data)} · <span class="good">saved to workspace</span>`);
  }

  // -------------------------------------------------------------------- GSTR-1

  let lastGstr1 = null;

  async function buildGstr1() {
    let invoices;
    try {
      invoices = JSON.parse($('g1-invoices').value);
    } catch (error) {
      setSummary('g1-summary', `<span class="bad">JSON error</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    if (!Array.isArray(invoices)) {
      setSummary('g1-summary', '<span class="bad">JSON error</span> · invoices must be an array', 'bad');
      return;
    }
    const gstin = $('g1-gstin').value.trim();
    const fp = $('g1-fp').value.trim();
    const body = {
      gstin,
      invoices,
      turnoverAbove5Cr: $('g1-turnover').value === '1',
    };
    if (fp) body.fp = fp;

    const result = await post('/api/v1/gstr1/build', body);
    const data = result.data;
    if (!data || typeof data !== 'object' || !('valid' in data)) {
      setSummary('g1-summary', errorBanner(data), 'bad');
      print('g1-out', data);
      lastGstr1 = null;
      $('g1-download').disabled = true;
      return;
    }

    const doc = data.document ?? {};
    const sections = [
      ['b2b', (doc.b2b ?? []).length],
      ['b2cl', (doc.b2cl ?? []).length],
      ['b2cs', (doc.b2cs ?? []).length],
      ['exp', (doc.exp ?? []).length],
      ['cdnr', (doc.cdnr ?? []).length],
      ['cdnur', (doc.cdnur ?? []).length],
    ].filter(([, count]) => count > 0);
    setSummary(
      'g1-summary',
      [
        `<span class="${data.valid ? 'good' : 'bad'}">${data.valid ? 'Valid' : 'Invalid'}</span>`,
        `period ${esc(doc.fp ?? '—')}`,
        `HSN rows ${(doc.hsn?.data ?? []).length}`,
        sections.map(([name, count]) => `${name} ${count}`).join(' · ') || 'no supply rows',
        issues(data.errors, 6),
        issues(data.warnings, 4, 'warn'),
      ].join(' · '),
    );
    print('g1-out', data);
    lastGstr1 = doc;
    $('g1-download').disabled = !data.valid;
  }

  // -------------------------------------------------------------------- GSTR-3B

  let lastGstr3b = null;

  async function buildGstr3b() {
    let invoices;
    let itc;
    try {
      invoices = JSON.parse($('b3-invoices').value);
      itc = JSON.parse($('b3-itc').value || '{}');
    } catch (error) {
      setSummary('b3-summary', `<span class="bad">JSON error</span> · ${esc(error.message)}`, 'bad');
      return;
    }

    const result = await post('/api/v1/gstr3b/build', {
      gstin: $('b3-gstin').value.trim(),
      retPeriod: $('b3-period').value.trim(),
      invoices: Array.isArray(invoices) ? invoices : [],
      itc,
    });
    const data = result.data;
    if (!data || typeof data !== 'object' || !('valid' in data)) {
      setSummary('b3-summary', errorBanner(data), 'bad');
      print('b3-out', data);
      lastGstr3b = null;
      $('b3-download').disabled = true;
      return;
    }

    const setOff = data.setOff ?? {};
    const osup = data.document?.sup_details?.osup_det ?? {};
    setSummary(
      'b3-summary',
      [
        `<span class="${data.valid ? 'good' : 'bad'}">${data.valid ? 'Valid' : 'Invalid'}</span>`,
        `outward ₹${money(osup.txval)}`,
        `tax ₹${money((osup.iamt ?? 0) + (osup.camt ?? 0) + (osup.samt ?? 0) + (osup.csamt ?? 0))}`,
        `cash payable ₹${money(setOff.cashPayableTotal)}`,
        issues(data.errors, 6),
        issues(data.warnings, 4, 'warn'),
      ].join(' · '),
    );
    print('b3-out', data);
    lastGstr3b = data.document ?? null;
    $('b3-download').disabled = !data.valid || !lastGstr3b;
  }

  // ----------------------------------------------------------------------- ITC

  async function runSetOff() {
    let body;
    try {
      body = JSON.parse($('itc-body').value);
    } catch (error) {
      setSummary('itc-summary', `<span class="bad">JSON error</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    const result = await post('/api/v1/itc/setoff', body);
    const data = result.data;
    if (!result.ok || data.error) {
      setSummary('itc-summary', errorBanner(data), 'bad');
      print('itc-out', data);
      return;
    }
    const cash = data.cashPayable ?? {};
    setSummary(
      'itc-summary',
      [
        `Cash payable <strong>₹${money(data.cashPayableTotal)}</strong>`,
        `IGST ₹${money(cash.igst)}`,
        `CGST ₹${money(cash.cgst)}`,
        `SGST ₹${money(cash.sgst)}`,
        `cess ₹${money(cash.cess)}`,
        data.utilisesFully ? '<span class="good">credit covers the liability</span>' : '<span class="warn">cash is still due</span>',
      ].join(' · '),
    );
    print('itc-out', data);
  }

  // --------------------------------------------------------------------- GSTIN

  async function validateGstin() {
    const gstin = $('gstin-input').value.trim();
    const result = await post('/api/v1/gstin/validate', { gstin });
    const data = result.data;
    if (data.valid) {
      setSummary(
        'gstin-summary',
        [
          '<span class="good">Valid</span>',
          esc(data.stateName ?? '—'),
          `(${esc(data.stateCode ?? '—')})`,
          `PAN ${esc(data.pan ?? '—')}`,
          esc(data.panEntityType ?? ''),
          data.registrationSuffix ? `suffix ${esc(data.registrationSuffix)}` : '',
        ].filter(Boolean).join(' · '),
      );
    } else {
      setSummary('gstin-summary', `<span class="bad">Invalid</span> · ${esc(data.errors?.[0]?.message ?? 'unknown error')}${issues(data.errors, 6)}`, 'bad');
    }
    print('gstin-out', data);
  }

  // ----------------------------------------------------------------------- HSN

  async function lookupHsn() {
    const code = $('hsn-input').value.trim();
    const result = await api(`/api/v1/hsn/${encodeURIComponent(code)}`);
    const data = result.data;
    if (!result.ok || data.error) {
      setSummary('hsn-summary', errorBanner(data), 'bad');
      print('hsn-out', data);
      return;
    }
    const entry = data.entry ?? {};
    setSummary(
      'hsn-summary',
      [
        `<strong>${esc(entry.hsn ?? code)}</strong>`,
        esc(entry.description ?? '—'),
        `rate <strong>${esc(entry.rate)}%</strong>`,
        entry.cessRate ? `cess ${esc(entry.cessRate)}%` : '',
        data.exact ? '<span class="good">exact match</span>' : `<span class="warn">prefix match ${esc(data.matchedCode)}</span>`,
        '<span class="muted">sample dataset</span>',
      ].filter(Boolean).join(' · '),
    );
    print('hsn-out', data);
  }

  // ------------------------------------------------------------------- clients

  const PARTY_KEY = 'gstforge.parties.v1';

  function loadParties() {
    try {
      const parsed = JSON.parse(localStorage.getItem(PARTY_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function storeParties(parties) {
    localStorage.setItem(PARTY_KEY, JSON.stringify(parties));
  }

  function renderParties() {
    const parties = loadParties();
    const body = $('cl-table');
    if (parties.length === 0) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No clients saved yet.</td></tr>';
      return;
    }
    body.innerHTML = parties
      .map((party) => `<tr>
        <td>${esc(party.gstin)}</td>
        <td>${esc(party.legalName ?? party.tradeName ?? '—')}</td>
        <td>${esc(party.stateName ?? '—')}</td>
        <td>${esc(party.location ?? '—')}</td>
        <td>${esc(party.email ?? '—')}</td>
        <td class="actions">
          <button class="ghost" data-party-edit="${esc(party.gstin)}">Edit</button>
          <button class="ghost" data-party-delete="${esc(party.gstin)}">Delete</button>
        </td>
      </tr>`)
      .join('');
  }

  function fillPartyForm(party) {
    $('cl-gstin').value = party.gstin ?? '';
    $('cl-legal').value = party.legalName ?? '';
    $('cl-trade').value = party.tradeName ?? '';
    $('cl-address1').value = party.address1 ?? '';
    $('cl-location').value = party.location ?? '';
    $('cl-pincode').value = party.pincode ?? '';
    $('cl-email').value = party.email ?? '';
    $('cl-phone').value = party.phone ?? '';
  }

  function partySummary(party, warnings = []) {
    return [
      '<span class="good">Saved</span>',
      `${esc(party.legalName ?? party.tradeName ?? 'unnamed client')}`,
      `${esc(party.gstin)}`,
      `${esc(party.stateName ?? '—')} (${esc(party.stateCode ?? '—')})`,
      `PAN ${esc(party.pan ?? '—')}`,
      issues(warnings, 3, 'warn'),
    ].join(' · ');
  }

  async function addParty() {
    const body = {
      gstin: $('cl-gstin').value.trim(),
      legalName: $('cl-legal').value.trim(),
      tradeName: $('cl-trade').value.trim(),
      address1: $('cl-address1').value.trim(),
      location: $('cl-location').value.trim(),
      pincode: $('cl-pincode').value.trim(),
      email: $('cl-email').value.trim(),
      phone: $('cl-phone').value.trim(),
    };
    const result = await post('/api/v1/parties/validate', body);
    const data = result.data;
    if (!result.ok || !data.valid) {
      setSummary('cl-summary', errorBanner(data), 'bad');
      return;
    }
    const parties = loadParties().filter((party) => party.gstin !== data.party.gstin);
    parties.unshift(data.party);
    storeParties(parties);
    renderParties();
    renderOverview();
    setSummary('cl-summary', partySummary(data.party, data.warnings), '');
  }

  async function importParties() {
    const result = await post('/api/v1/parties/import', { csv: $('cl-csv').value });
    const data = result.data;
    if (!result.ok) {
      setSummary('cl-import-summary', errorBanner(data), 'bad');
      return;
    }
    const byGstin = new Map(loadParties().map((party) => [party.gstin, party]));
    for (const party of data.parties ?? []) byGstin.set(party.gstin, party);
    storeParties([...byGstin.values()]);
    renderParties();
    renderOverview();
    const errorText = issues(data.errors, 6);
    setSummary(
      'cl-import-summary',
      `<span class="${data.errors?.length ? 'warn' : 'good'}">Imported ${data.count ?? 0} client(s)</span>${errorText}`,
      data.errors?.length ? 'bad' : '',
    );
  }

  // ------------------------------------------------------------------- reports

  const REPORT_MONEY_KEYS = new Set(['taxableValue', 'cgst', 'sgst', 'igst', 'cess', 'totalTax', 'invoiceValue']);
  let lastReport = null;

  function reportCsvCell(value) {
    const text = String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function renderReport(headers, rows) {
    $('rp-table').querySelector('thead').innerHTML = `<tr>${headers.map((header) => `<th>${esc(header.label)}</th>`).join('')}</tr>`;
    $('rp-table').querySelector('tbody').innerHTML = rows.length
      ? rows
          .map((row) => `<tr>${headers.map((header) => {
            const value = row[header.key];
            return `<td>${REPORT_MONEY_KEYS.has(header.key) ? money(value) : esc(value ?? '')}</td>`;
          }).join('')}</tr>`)
          .join('')
      : `<tr><td colspan="${headers.length}" class="empty">No rows.</td></tr>`;
  }

  async function buildReport() {
    let invoices;
    try {
      invoices = JSON.parse($('rp-invoices').value);
    } catch (error) {
      setSummary('rp-summary', `<span class="bad">JSON error</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    if (!Array.isArray(invoices) || invoices.length === 0) {
      setSummary('rp-summary', '<span class="bad">No invoices</span> · use saved invoices or paste an array', 'bad');
      return;
    }
    const result = await post('/api/v1/reports/sales', { invoices });
    const data = result.data;
    if (!result.ok || data.error) {
      setSummary('rp-summary', errorBanner(data), 'bad');
      print('rp-out', data);
      return;
    }

    const kind = $('rp-kind').value;
    let headers;
    let rows;
    if (kind === 'summary') {
      headers = [{ key: 'metric', label: 'Metric' }, { key: 'value', label: 'Value' }];
      rows = [
        { metric: 'Invoices', value: data.invoiceCount },
        { metric: 'Line items', value: data.lineCount },
        { metric: 'Taxable value', value: data.totals.taxableValue },
        { metric: 'CGST', value: data.totals.cgst },
        { metric: 'SGST', value: data.totals.sgst },
        { metric: 'IGST', value: data.totals.igst },
        { metric: 'Cess', value: data.totals.cess },
        { metric: 'Total tax', value: data.totals.totalTax },
        { metric: 'Invoice value', value: data.totals.invoiceValue },
      ];
    } else if (kind === 'rate') {
      headers = [
        { key: 'rate', label: 'GST %' }, { key: 'count', label: 'Invoices' },
        { key: 'taxableValue', label: 'Taxable' }, { key: 'cgst', label: 'CGST' },
        { key: 'sgst', label: 'SGST' }, { key: 'igst', label: 'IGST' },
        { key: 'cess', label: 'Cess' }, { key: 'totalTax', label: 'Total tax' },
      ];
      rows = data.byRate;
    } else if (kind === 'hsn') {
      headers = [
        { key: 'hsn', label: 'HSN/SAC' }, { key: 'uqc', label: 'UQC' }, { key: 'quantity', label: 'Qty' },
        { key: 'taxableValue', label: 'Taxable' }, { key: 'cgst', label: 'CGST' },
        { key: 'sgst', label: 'SGST' }, { key: 'igst', label: 'IGST' },
        { key: 'cess', label: 'Cess' }, { key: 'invoiceValue', label: 'Value' },
      ];
      rows = data.byHsn;
    } else if (kind === 'party') {
      headers = [
        { key: 'party', label: 'GSTIN' }, { key: 'name', label: 'Name' }, { key: 'count', label: 'Invoices' },
        { key: 'taxableValue', label: 'Taxable' }, { key: 'totalTax', label: 'Total tax' },
        { key: 'invoiceValue', label: 'Invoice value' },
      ];
      rows = data.byParty;
    } else if (kind === 'type') {
      headers = [
        { key: 'type', label: 'Type' }, { key: 'count', label: 'Invoices' },
        { key: 'taxableValue', label: 'Taxable' }, { key: 'cgst', label: 'CGST' },
        { key: 'sgst', label: 'SGST' }, { key: 'igst', label: 'IGST' },
        { key: 'invoiceValue', label: 'Invoice value' },
      ];
      rows = data.byType;
    } else {
      headers = [
        { key: 'month', label: 'Month' }, { key: 'count', label: 'Invoices' },
        { key: 'taxableValue', label: 'Taxable' }, { key: 'totalTax', label: 'Total tax' },
        { key: 'invoiceValue', label: 'Invoice value' },
      ];
      rows = data.byMonth;
    }

    lastReport = { kind, headers, rows };
    renderReport(headers, rows);
    setSummary(
      'rp-summary',
      [
        `<span class="${data.valid ? 'good' : 'warn'}">${data.valid ? 'Report ready' : 'Report has invalid invoices'}</span>`,
        `${data.invoiceCount} invoices, ${data.lineCount} lines`,
        `taxable ₹${money(data.totals.taxableValue)}`,
        `tax ₹${money(data.totals.totalTax)}`,
        `value ₹${money(data.totals.invoiceValue)}`,
        issues(data.errors, 4),
      ].join(' · '),
    );
    print('rp-out', data);
    $('rp-download').disabled = rows.length === 0;
  }

  function reportToCsv() {
    if (!lastReport) return '';
    const lines = [lastReport.headers.map((header) => reportCsvCell(header.label)).join(',')];
    for (const row of lastReport.rows) {
      lines.push(lastReport.headers.map((header) => reportCsvCell(row[header.key])).join(','));
    }
    return `${lines.join('\n')}\n`;
  }

  // ----------------------------------------------------------------------- data

  async function importSalesCsv() {
    const result = await post('/api/v1/import/invoices/csv', { csv: $('data-csv').value });
    const data = result.data;
    if (!result.ok) {
      setSummary('data-summary', errorBanner(data), 'bad');
      return;
    }
    const byId = new Map(loadWorkspace().map((item) => [item.id, item]));
    let added = 0;
    for (const entry of data.invoices ?? []) {
      const id = entry.invoice?.invoiceNumber;
      if (!id) continue;
      byId.set(id, {
        id,
        invoice: entry.invoice,
        computation: {
          valid: entry.computed?.valid,
          classification: entry.computed?.classification,
          totals: entry.computed?.totals,
        },
        savedAt: new Date().toISOString(),
      });
      added += 1;
    }
    storeWorkspace([...byId.values()]);
    renderOverview();
    setSummary(
      'data-summary',
      `<span class="${data.errors?.length ? 'warn' : 'good'}">Imported ${added} invoice(s)</span>${issues(data.errors, 6)}`,
      data.errors?.length ? 'bad' : '',
    );
    print('data-out', data);
  }

  function workspaceToCsv() {
    const headers = [
      'invoiceNumber', 'invoiceDate', 'invoiceType', 'supplierGstin', 'recipientGstin',
      'recipientName', 'placeOfSupply', 'description', 'hsn', 'uqc', 'quantity',
      'unitPrice', 'rate', 'discount', 'cessRate', 'reverseCharge',
    ];
    const lines = [headers.join(',')];
    for (const item of loadWorkspace()) {
      const invoice = item.invoice ?? {};
      for (const line of invoice.lines ?? []) {
        lines.push([
          invoice.invoiceNumber, invoice.invoiceDate, invoice.invoiceType, invoice.supplierGstin,
          invoice.recipientGstin, invoice.recipientName, invoice.placeOfSupply,
          line.description, line.hsn, line.uqc, line.quantity, line.unitPrice,
          line.rate, line.discount, line.cessRate, invoice.reverseCharge ? 'Y' : 'N',
        ].map(reportCsvCell).join(','));
      }
    }
    return `${lines.join('\n')}\n`;
  }

  // --------------------------------------------------------------------- portal

  function portalRequest(path, options = {}) {
    const token = $('portal-token').value.trim();
    return api(path, {
      ...options,
      headers: {
        ...(options.headers ?? {}),
        ...(token ? { 'x-api-token': token } : {}),
      },
    });
  }

  function portalPost(path, body) {
    return portalRequest(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  function portalSummary(text, tone) {
    setSummary('portal-summary', text, tone);
  }

  async function createPortalSession() {
    const result = await portalPost('/api/v1/gstn/session', { gstin: $('portal-gstin').value.trim() });
    const data = result.data;
    if (!result.ok) {
      portalSummary(errorBanner(data), 'bad');
      print('portal-out', data);
      return;
    }
    portalSummary(
      `<span class="good">Session open</span> · ${esc(data.gstin)} · expires ${esc(new Date(data.expiresAt).toLocaleString())}`,
    );
    print('portal-out', data);
  }

  async function portalDownload() {
    const type = $('portal-return').value;
    const period = $('portal-period').value.trim();
    const result = await portalRequest(
      `/api/v1/gstn/returns/${encodeURIComponent(type)}/${encodeURIComponent(period)}?gstin=${encodeURIComponent($('portal-gstin').value.trim())}`,
    );
    const data = result.data;
    if (!result.ok) {
      portalSummary(errorBanner(data), 'bad');
      print('portal-out', data);
      return;
    }
    portalSummary(
      `<span class="good">Downloaded ${esc(data.returnType ?? type)} ${esc(data.period ?? period)}</span> · ${esc(data.status ?? '—')}`,
    );
    print('portal-out', data);
    if (data.document) download(`${type}-${period}-${data.gstin}.json`, data.document);
  }

  async function portalUpload() {
    const type = $('portal-return').value;
    const period = $('portal-period').value.trim();
    const document = type === 'GSTR1' ? lastGstr1 : type === 'GSTR3B' ? lastGstr3b : null;
    if (!document) {
      portalSummary(`<span class="bad">No draft</span> · build a ${esc(type)} document in its tab first`, 'bad');
      return;
    }
    const result = await portalPost(`/api/v1/gstn/returns/${encodeURIComponent(type)}/${encodeURIComponent(period)}`, { document, gstin: $('portal-gstin').value.trim() });
    const data = result.data;
    if (!result.ok) {
      portalSummary(errorBanner(data), 'bad');
      print('portal-out', data);
      return;
    }
    portalSummary(
      `<span class="good">Received</span> · ack ${esc(data.ackNo ?? '—')} · ${esc(data.gstin ?? '')} · ${esc(data.returnType ?? type)} ${esc(data.period ?? period)}`,
    );
    print('portal-out', data);
  }

  async function closePortalSession() {
    const result = await portalRequest('/api/v1/gstn/session', { method: 'DELETE' });
    const data = result.data;
    if (!result.ok) {
      portalSummary(errorBanner(data), 'bad');
      print('portal-out', data);
      return;
    }
    portalSummary(data.closed ? 'Session closed.' : 'No session was open.');
    print('portal-out', data);
  }

  function syncBadge(status) {
    const tone = status === 'FAILED' ? 'bad' : status === 'UPLOAD_UNVERIFIED' ? 'warn' : status === 'EMPTY' ? 'muted' : 'good';
    return `<span class="${tone}">${esc(String(status ?? '').replace(/_/g, ' '))}</span>`;
  }

  function renderSyncItems(items) {
    const body = $('sync-table');
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">No sync yet.</td></tr>';
      return;
    }
    body.innerHTML = items
      .map((item) => `<tr>
        <td>${esc(item.returnType)}</td>
        <td>${esc(item.period)}</td>
        <td>${syncBadge(item.status)}</td>
        <td>${item.error ? esc(`${item.error.code}: ${item.error.message}`) : esc(item.upload?.ackNo ?? item.providerStatus ?? '—')}</td>
      </tr>`)
      .join('');
  }

  async function runSync() {
    const gstin = $('portal-gstin').value.trim();
    const from = $('sync-from').value.trim();
    const to = $('sync-to').value.trim();
    const returnTypes = [...document.querySelectorAll('#sync-types input:checked')].map((input) => input.value);
    if (!/^\d{6}$/.test(from) || !/^\d{6}$/.test(to)) {
      setSummary('sync-summary', '<span class="bad">Periods must be MMYYYY</span>', 'bad');
      return;
    }
    if (returnTypes.length === 0) {
      setSummary('sync-summary', '<span class="bad">Pick at least one return</span>', 'bad');
      return;
    }

    const body = { gstin, from, to, returnTypes };
    if ($('sync-upload').checked) {
      if (from !== to) {
        setSummary('sync-summary', '<span class="bad">A draft upload needs one period</span> · set From and To to the same MMYYYY', 'bad');
        return;
      }
      const drafts = [];
      if (returnTypes.includes('GSTR1') && lastGstr1) drafts.push({ returnType: 'GSTR1', period: from, document: lastGstr1 });
      if (returnTypes.includes('GSTR3B') && lastGstr3b) drafts.push({ returnType: 'GSTR3B', period: from, document: lastGstr3b });
      if (drafts.length === 0) {
        setSummary('sync-summary', '<span class="bad">No built draft</span> · build GSTR-1 or GSTR-3B in its tab first', 'bad');
        return;
      }
      body.drafts = drafts;
    }

    setSummary('sync-summary', 'Syncing…');
    const result = await portalPost('/api/v1/gstn/sync', body);
    const data = result.data;
    if (!result.ok && !data?.summary) {
      setSummary('sync-summary', errorBanner(data), 'bad');
      print('portal-out', data);
      return;
    }
    renderSyncItems(data.items ?? []);
    print('portal-out', data);
    const summary = data.summary ?? {};
    setSummary(
      'sync-summary',
      [
        `<span class="${data.ok ? 'good' : 'warn'}">${data.ok ? 'Sync complete' : 'Sync finished with errors'}</span>`,
        `${summary.downloaded ?? 0} downloaded`,
        `${summary.empty ?? 0} empty`,
        `${summary.uploaded ?? 0} uploaded`,
        `${summary.archived ?? 0} archived`,
        `${summary.failed ?? 0} failed`,
        data.sessionLost ? '<span class="bad">session lost — reconnect</span>' : '',
      ].filter(Boolean).join(' · '),
      data.ok ? '' : 'bad',
    );
  }

  // ------------------------------------------------------------------ download

  function downloadText(filename, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  function download(filename, value) {
    if (!value) return;
    downloadText(filename, JSON.stringify(value, null, 2), 'application/json');
  }

  // ------------------------------------------------------------------ examples

  function exampleInvoice(date) {
    return {
      invoiceNumber: 'INV/2026-27/0001',
      invoiceDate: date,
      invoiceType: 'B2B',
      supplierGstin: '27AAGCB7383J1Z8',
      recipientGstin: '29AAACR5055K1Z3',
      recipientName: 'Example Buyer Trading Pvt Ltd',
      placeOfSupply: '29',
      lines: exampleLines(),
    };
  }

  function exampleInvoices(date) {
    return [
      exampleInvoice(date),
      {
        invoiceNumber: 'INV/2026-27/0002',
        invoiceDate: date,
        invoiceType: 'B2C',
        supplierGstin: '27AAGCB7383J1Z8',
        placeOfSupply: '27',
        lines: [{ description: 'Cotton t-shirts', hsn: '6109', uqc: 'NOS', quantity: 10, unitPrice: '100.00', rate: 5 }],
      },
    ];
  }

  // --------------------------------------------------------------------- setup

  function switchView(name) {
    document.querySelectorAll('#nav button').forEach((button) => {
      button.classList.toggle('active', button.dataset.view === name);
    });
    document.querySelectorAll('.view').forEach((view) => {
      view.classList.toggle('active', view.id === `view-${name}`);
    });
    if (name === 'overview') renderOverview();
  }

  function bind() {
    document.querySelectorAll('#nav button').forEach((button) => {
      button.addEventListener('click', () => switchView(button.dataset.view));
    });

    $('line-add').addEventListener('click', () => addLine());
    $('inv-compute').addEventListener('click', () => { runCompute(); });
    $('inv-save').addEventListener('click', () => { saveComputed(); });
    $('inv-clear').addEventListener('click', () => {
      clearLines();
      addLine();
      setSummary('inv-summary', 'Lines cleared.');
      print('inv-out', '');
    });
    $('inv-example').addEventListener('click', () => {
      fillInvoiceForm(exampleInvoice(todayIso()));
      setSummary('inv-summary', 'Example loaded. Press Compute.');
    });

    $('ov-example').addEventListener('click', async () => {
      fillInvoiceForm(exampleInvoice(todayIso()));
      switchView('invoice');
      await saveComputed();
    });

    $('ov-table').addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      const load = button.getAttribute('data-load');
      const remove = button.getAttribute('data-delete');
      const items = loadWorkspace();
      if (load) {
        const item = items.find((entry) => entry.id === load);
        if (!item) return;
        fillInvoiceForm(item.invoice);
        switchView('invoice');
        setSummary('inv-summary', `Loaded ${esc(item.id)}. Press Compute to refresh.`);
        return;
      }
      if (remove) {
        storeWorkspace(items.filter((entry) => entry.id !== remove));
        renderOverview();
      }
    });

    $('g1-use-saved').addEventListener('click', () => {
      $('g1-invoices').value = JSON.stringify(savedInvoices(), null, 2);
      setSummary('g1-summary', 'Saved invoices copied in. Press Build.');
    });
    $('g1-build').addEventListener('click', () => { buildGstr1(); });
    $('g1-download').addEventListener('click', () => download(`GSTR1-${$('g1-gstin').value.trim()}-${$('g1-fp').value.trim() || 'period'}.json`, lastGstr1));

    $('b3-use-saved').addEventListener('click', () => {
      $('b3-invoices').value = JSON.stringify(savedInvoices(), null, 2);
      setSummary('b3-summary', 'Saved invoices copied in. Press Build.');
    });
    $('b3-build').addEventListener('click', () => { buildGstr3b(); });
    $('b3-download').addEventListener('click', () => download(`GSTR3B-${$('b3-gstin').value.trim()}-${$('b3-period').value.trim() || 'period'}.json`, lastGstr3b));

    $('itc-run').addEventListener('click', () => { runSetOff(); });
    $('gstin-run').addEventListener('click', () => { validateGstin(); });
    $('hsn-run').addEventListener('click', () => { lookupHsn(); });

    $('cl-add').addEventListener('click', () => { addParty(); });
    $('cl-clear').addEventListener('click', () => {
      fillPartyForm({});
      setSummary('cl-summary', 'Form cleared.');
    });
    $('cl-export').addEventListener('click', () => download('gst-forge-clients.json', loadParties()));
    $('cl-import').addEventListener('click', () => { importParties(); });
    $('cl-table').addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      const edit = button.getAttribute('data-party-edit');
      const remove = button.getAttribute('data-party-delete');
      const parties = loadParties();
      if (edit) {
        const party = parties.find((entry) => entry.gstin === edit);
        if (party) {
          fillPartyForm(party);
          setSummary('cl-summary', `Editing ${esc(party.gstin)}. Press Validate and save.`);
        }
        return;
      }
      if (remove) {
        storeParties(parties.filter((entry) => entry.gstin !== remove));
        renderParties();
        renderOverview();
      }
    });

    $('rp-use-saved').addEventListener('click', () => {
      $('rp-invoices').value = JSON.stringify(savedInvoices(), null, 2);
      setSummary('rp-summary', 'Saved invoices copied in. Press Build report.');
    });
    $('rp-build').addEventListener('click', () => { buildReport(); });
    $('rp-download').addEventListener('click', () => {
      if (!lastReport) return;
      downloadText(`GST-${lastReport.kind}-report.csv`, reportToCsv(), 'text/csv');
    });

    $('data-import').addEventListener('click', () => { importSalesCsv(); });
    $('data-export-json').addEventListener('click', () => {
      download('gst-forge-workspace.json', {
        version: 1,
        exportedAt: new Date().toISOString(),
        invoices: loadWorkspace(),
        clients: loadParties(),
      });
    });
    $('data-export-csv').addEventListener('click', () => {
      downloadText('gst-forge-sales-register.csv', workspaceToCsv(), 'text/csv');
    });
    $('data-clear').addEventListener('click', () => {
      if (!confirm('Clear every saved invoice from this browser?')) return;
      storeWorkspace([]);
      renderOverview();
      setSummary('data-summary', 'Workspace cleared.');
      print('data-out', '');
    });

    $('portal-connect').addEventListener('click', () => { createPortalSession(); });
    $('portal-download').addEventListener('click', () => { portalDownload(); });
    $('portal-upload').addEventListener('click', () => { portalUpload(); });
    $('portal-close').addEventListener('click', () => { closePortalSession(); });
    $('sync-run').addEventListener('click', () => { runSync(); });

    $('gstin-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') validateGstin(); });
    $('hsn-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') lookupHsn(); });
  }

  async function loadStates() {
    const result = await api('/api/v1/states');
    const states = result.data?.states ?? [];
    $('state-list').innerHTML = states
      .map((state) => `<option value="${esc(state.code)}" label="${esc(state.code)} — ${esc(state.name)}">`)
      .join('');
  }

  async function checkHealth() {
    const result = await api('/healthz');
    const node = $('status');
    if (!result.ok) {
      node.textContent = 'API unreachable';
      node.className = 'pill bad';
      return;
    }
    const providers = result.data.providers ?? {};
    node.textContent = `API ready · GSP ${providers.gsp ? 'configured' : 'off'} · IRP ${providers.irp ? 'configured' : 'off'} · EWB ${providers.ewb ? 'configured' : 'off'}`;
    node.className = 'pill ok';
    if (!providers.gsp) {
      setSummary('portal-summary', 'No GSP provider configured. Set GST_GSP_BASE_URL, GST_GSP_CLIENT_ID and GST_GSP_CLIENT_SECRET, or import portal downloads manually.');
    }
  }

  function init() {
    bind();

    const date = todayIso();
    const period = periodOf(date);
    $('inv-date').value = date;
    $('g1-fp').value = period;
    $('b3-period').value = period;
    $('portal-period').value = period;
    $('sync-from').value = period;
    $('sync-to').value = period;

    fillInvoiceForm(exampleInvoice(date));
    $('g1-invoices').value = JSON.stringify(exampleInvoices(date), null, 2);
    $('b3-invoices').value = JSON.stringify(exampleInvoices(date), null, 2);
    $('rp-invoices').value = JSON.stringify(exampleInvoices(date), null, 2);

    renderOverview();
    renderParties();
    loadStates();
    checkHealth();
    switchView('overview');
  }

  init();
})();
