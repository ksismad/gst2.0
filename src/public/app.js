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
  const formatDate = (iso) => {
    if (!iso) return '—';
    const date = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(date.getTime())) return String(iso);
    return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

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

  function get(path) {
    return api(path);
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
    const detail = error.details;
    const detailHtml =
      typeof detail === 'string'
        ? `<p class="error-detail">${esc(detail)}</p>`
        : issues(detail, 6);
    return `<span class="bad">${esc(error.code ?? 'ERROR')}</span> · ${esc(error.message ?? 'request failed')}${detailHtml}`;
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
      ['Clients', String(loadClients().length), 'in the client master'],
      ['Active client', activeClient() ? clientLabel(activeClient()) : 'None', activeClient()?.gstin ?? 'set one in Client master'],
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

  const CLIENTS_KEY = 'gstforge.clients.v2';
  const LEGACY_PARTY_KEY = 'gstforge.parties.v1';
  const ACTIVE_CLIENT_KEY = 'gstforge.activeClient.v1';
  const FILINGS_KEY = 'gstforge.filings.v1';
  const ACTIVITY_KEY = 'gstforge.activity.v1';
  const CLIENT_TABS = ['profile', 'compliance', 'records', 'people', 'notes'];

  let cmSelected = null;
  let cmTab = 'profile';
  let cmDueCache = { gstin: null, dates: [], at: 0 };
  let cmActiveEditing = null;

  function readJson(key, fallback) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || 'null');
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function loadClients() {
    const stored = readJson(CLIENTS_KEY, null);
    if (Array.isArray(stored)) return stored;
    const legacy = readJson(LEGACY_PARTY_KEY, []);
    if (!Array.isArray(legacy) || legacy.length === 0) return [];
    const migrated = legacy.map((party) => ({
      id: party.gstin,
      gstin: party.gstin,
      legalName: party.legalName ?? null,
      tradeName: party.tradeName ?? null,
      pan: party.pan ?? null,
      constitution: 'other',
      stateCode: party.stateCode ?? null,
      stateName: party.stateName ?? null,
      status: 'active',
      registrationDate: null,
      cancellationDate: null,
      scheme: 'regular',
      filingFrequency: 'monthly',
      qrmp: false,
      eInvoice: false,
      eWayBill: true,
      aggregateTurnover: null,
      turnoverYear: null,
      contacts:
        party.email || party.phone
          ? [{ name: null, designation: null, email: party.email ?? null, phone: party.phone ?? null, primary: true }]
          : [],
      addresses: party.address1
        ? [
            {
              type: 'principal',
              label: null,
              line1: party.address1,
              line2: party.address2 ?? null,
              city: party.location ?? null,
              stateCode: party.stateCode ?? null,
              pincode: party.pincode ?? null,
              country: 'IN',
            },
          ]
        : [],
      bankAccounts: [],
      signatories: [],
      tags: [],
      notes: party.notes ?? null,
      source: 'migrated',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
    writeJson(CLIENTS_KEY, migrated);
    return migrated;
  }

  function storeClients(clients) {
    writeJson(CLIENTS_KEY, clients);
  }

  function loadFilings() {
    const value = readJson(FILINGS_KEY, []);
    return Array.isArray(value) ? value : [];
  }

  function storeFilings(filings) {
    writeJson(FILINGS_KEY, filings);
  }

  function loadActivity() {
    const value = readJson(ACTIVITY_KEY, []);
    return Array.isArray(value) ? value : [];
  }

  function logActivity(gstin, type, message) {
    if (!gstin) return;
    const entries = loadActivity();
    entries.unshift({ at: new Date().toISOString(), gstin, type, message });
    writeJson(ACTIVITY_KEY, entries.slice(0, 500));
  }

  function activeClientId() {
    return localStorage.getItem(ACTIVE_CLIENT_KEY) || null;
  }

  function setActiveClientId(gstin) {
    if (gstin) localStorage.setItem(ACTIVE_CLIENT_KEY, gstin);
    else localStorage.removeItem(ACTIVE_CLIENT_KEY);
  }

  function activeClient() {
    const id = activeClientId();
    return id ? loadClients().find((client) => client.gstin === id) ?? null : null;
  }

  function clientLabel(client) {
    return client?.legalName || client?.tradeName || client?.gstin || 'Unnamed client';
  }

  function principalAddress(client) {
    return (client?.addresses ?? []).find((address) => address.type === 'principal') ?? client?.addresses?.[0] ?? null;
  }

  function primaryContact(client) {
    return (client?.contacts ?? []).find((contact) => contact.primary) ?? client?.contacts?.[0] ?? null;
  }

  function quickCompleteness(client) {
    const checks = [
      [15, Boolean(client.legalName)],
      [10, Boolean(client.constitution)],
      [10, Boolean(client.registrationDate)],
      [15, Boolean(principalAddress(client)?.line1)],
      [15, (client.contacts ?? []).some((contact) => contact.email || contact.phone)],
      [10, client.aggregateTurnover !== null && client.aggregateTurnover !== undefined],
      [10, (client.bankAccounts ?? []).length > 0],
      [10, (client.signatories ?? []).length > 0],
      [5, Boolean(client.scheme)],
    ];
    const score = checks.reduce((total, [weight, present]) => total + (present ? weight : 0), 0);
    return Math.min(100, score);
  }

  function mergeLocalClient(existing, incoming) {
    if (!existing) return incoming;
    const merged = { ...existing, ...incoming };
    if (existing.createdAt) merged.createdAt = existing.createdAt;
    for (const key of ['contacts', 'addresses', 'bankAccounts', 'signatories', 'tags']) {
      if ((!incoming[key] || incoming[key].length === 0) && (existing[key] ?? []).length > 0) merged[key] = existing[key];
    }
    return merged;
  }

  function clientStatusClass(status) {
    if (status === 'active') return 'ok';
    if (status === 'cancelled') return 'bad';
    return 'warn';
  }

  function filteredClients() {
    const search = $('cm-search').value.trim().toLowerCase();
    const status = $('cm-status').value;
    const scheme = $('cm-scheme').value;
    const sort = $('cm-sort').value;
    const clients = loadClients().filter((client) => {
      if (status && (client.status ?? 'active') !== status) return false;
      if (scheme && (client.scheme ?? 'regular') !== scheme) return false;
      if (!search) return true;
      const haystack = [
        client.gstin,
        client.legalName,
        client.tradeName,
        client.pan,
        client.stateName,
        ...(client.tags ?? []),
        ...(client.addresses ?? []).map((address) => `${address.city ?? ''} ${address.pincode ?? ''}`),
        ...(client.contacts ?? []).map((contact) => `${contact.name ?? ''} ${contact.email ?? ''}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(search);
    });
    const value = (client) => {
      if (sort === 'turnover') return -(client.aggregateTurnover ?? 0);
      if (sort === 'score') return quickCompleteness(client);
      if (sort === 'due') return cmDueCache.gstin === client.gstin ? cmDueCache.dates[0]?.dueDate ?? '9999' : '9998';
      return clientLabel(client).toLowerCase();
    };
    return clients.sort((a, b) => (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0));
  }

  function renderClientStats(clients) {
    const invoices = loadWorkspace().map((item) => ({
      ...(item.invoice ?? {}),
      totals: item.computation?.totals ?? item.invoice?.totals ?? {},
    }));
    post('/api/v1/clients/dashboard', {
      clients,
      invoices,
      filings: loadFilings(),
      today: todayIso(),
    }).then((result) => {
      const data = result.data?.totals ? result.data : null;
      const active = activeClient();
      const upcoming = data?.upcoming?.[0] ?? null;
      const cards = [
        ['Clients', String(data?.totals?.clients ?? clients.length), `${data?.totals?.active ?? 0} active`],
        ['Incomplete records', String(data?.totals?.incomplete ?? 0), 'missing profile facts'],
        ['Book taxable value', `₹${money(data?.totals?.taxableValue)}`, 'saved invoices by GSTIN'],
        ['Tax on book', `₹${money(data?.totals?.tax)}`, 'CGST + SGST + IGST + cess'],
        [
          'Next compliance date',
          upcoming ? formatDate(upcoming.dueDate) : '—',
          upcoming ? `${upcoming.kind} ${upcoming.period} · ${upcoming.name}` : 'nothing in the next 60 days',
        ],
        ['Active client', active ? clientLabel(active) : 'None', active ? active.gstin : 'select a client and set active'],
      ];
      $('cm-stats').innerHTML = cards
        .map(([label, value, hint]) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value cm-stat-value">${esc(value)}</div><div class="hint">${esc(hint)}</div></div>`)
        .join('');

      const due = data?.upcoming ?? [];
      $('cm-upcoming').innerHTML =
        due.length === 0
          ? '<p class="empty">No filings due in the next 60 days.</p>'
          : due
              .slice(0, 10)
              .map((entry) => {
                const tone = entry.daysLeft < 0 ? 'bad' : entry.daysLeft <= 7 ? 'warn' : '';
                return `<div class="cm-due-chip ${tone}">
                  <div class="cm-due-date">${esc(formatDate(entry.dueDate))}</div>
                  <div class="cm-due-name">${esc(entry.name)}</div>
                  <div class="cm-due-meta">${esc(entry.kind)} ${esc(entry.period)} · ${entry.daysLeft < 0 ? `${-entry.daysLeft} days overdue` : `${entry.daysLeft} days left`}</div>
                </div>`;
              })
              .join('');
    });
  }

  function renderClientList(clients) {
    const items = filteredClients();
    const activeId = activeClientId();
    $('cm-count').textContent = `${items.length} of ${clients.length}`;
    const list = $('cm-list');
    if (items.length === 0) {
      list.innerHTML = `<p class="empty">${clients.length === 0 ? 'No clients yet. Add one or import a CSV.' : 'No client matches these filters.'}</p>`;
      return;
    }
    list.innerHTML = items
      .map((client) => {
        const address = principalAddress(client);
        const score = quickCompleteness(client);
        return `<button class="cm-item${client.gstin === cmSelected ? ' selected' : ''}${client.gstin === activeId ? ' is-active' : ''}" data-client="${esc(client.gstin)}">
          <span class="cm-item-top">
            <span class="cm-item-name">${esc(clientLabel(client))}</span>
            <span class="pill ${clientStatusClass(client.status)}">${esc(client.status ?? 'active')}</span>
          </span>
          <span class="cm-item-meta">${esc(client.gstin)} · ${esc(client.stateName ?? client.stateCode ?? 'state unknown')}</span>
          <span class="cm-item-meta">${esc(client.scheme ?? 'regular')} · ${esc(client.filingFrequency ?? 'monthly')}${client.qrmp ? ' · QRMP' : ''}${address?.city ? ` · ${esc(address.city)}` : ''}</span>
          <span class="cm-item-foot">
            <span class="cm-score" title="Profile completeness"><span style="width:${score}%"></span></span>
            <span class="muted">${score}%</span>
            ${client.gstin === activeId ? '<span class="pill ok">active</span>' : ''}
          </span>
        </button>`;
      })
      .join('');
  }

  function cmField(label, value) {
    return `<div class="cm-field"><div class="cm-field-label">${esc(label)}</div><div class="cm-field-value">${value || '<span class="muted">not recorded</span>'}</div></div>`;
  }

  function cmMoney(value) {
    return value === null || value === undefined ? null : `₹${money(value)}`;
  }

  function renderProfileTab(client) {
    const address = principalAddress(client);
    const contact = primaryContact(client);
    const score = quickCompleteness(client);
    const missing = [];
    if (!client.legalName) missing.push('Legal name');
    if (!client.registrationDate) missing.push('Registration date');
    if (!address?.line1) missing.push('Principal address');
    if (!(client.contacts ?? []).some((entry) => entry.email || entry.phone)) missing.push('Contact email or phone');
    if (client.aggregateTurnover === null || client.aggregateTurnover === undefined) missing.push('Aggregate turnover');
    if ((client.bankAccounts ?? []).length === 0) missing.push('Bank account');
    if ((client.signatories ?? []).length === 0) missing.push('Authorised signatory');
    $('cm-tab-profile').innerHTML = `
      <div class="cm-section-head"><h2>Registration profile</h2><span class="muted">source: ${esc(client.source ?? 'manual')} · updated ${esc(String(client.updatedAt ?? '').slice(0, 10) || '—')}</span></div>
      <div class="cm-grid">
        ${cmField('GSTIN', esc(client.gstin))}
        ${cmField('PAN', esc(client.pan))}
        ${cmField('Legal name', esc(client.legalName))}
        ${cmField('Trade name', esc(client.tradeName))}
        ${cmField('Constitution', esc(String(client.constitution ?? '').replace(/_/g, ' ')))}
        ${cmField('Entity type', esc(client.entityType))}
        ${cmField('State', client.stateName ? `${esc(client.stateName)} (${esc(client.stateCode)})` : esc(client.stateCode))}
        ${cmField('Status', `<span class="pill ${clientStatusClass(client.status)}">${esc(client.status ?? 'active')}</span>`)}
        ${cmField('Registration date', esc(client.registrationDate))}
        ${cmField('Cancellation date', esc(client.cancellationDate))}
      </div>

      <h2 class="cm-mt">Filing profile</h2>
      <div class="cm-grid">
        ${cmField('Scheme', esc(client.scheme ?? 'regular'))}
        ${cmField('Frequency', esc(client.filingFrequency ?? 'monthly'))}
        ${cmField('QRMP', client.qrmp ? 'Yes' : 'No')}
        ${cmField('e-Invoice', client.eInvoice ? 'Applicable' : 'Not marked')}
        ${cmField('e-Way bill', client.eWayBill ? 'Applicable' : 'Not marked')}
        ${cmField('Aggregate turnover', cmMoney(client.aggregateTurnover))}
        ${cmField('Turnover year', esc(client.turnoverYear))}
        ${cmField('Tags', (client.tags ?? []).map((tag) => `<span class="pill">${esc(tag)}</span>`).join(' ') || null)}
      </div>

      <h2 class="cm-mt">Principal place of business</h2>
      ${address ? `<p class="cm-address">${esc([address.line1, address.line2, address.city, address.stateCode, address.pincode].filter(Boolean).join(', '))}</p>` : '<p class="empty">No principal address recorded.</p>'}

      <h2 class="cm-mt">Record health</h2>
      <div class="cm-health">
        <div class="cm-score big"><span style="width:${score}%"></span></div>
        <div><strong>${score}% complete</strong><div class="muted">${missing.length ? `Missing: ${esc(missing.join(', '))}` : 'All core fields are present.'}</div></div>
      </div>
      ${contact ? `<p class="muted cm-mt-small">Primary contact: ${esc(contact.name ?? 'unnamed')}${contact.email ? ` · ${esc(contact.email)}` : ''}${contact.phone ? ` · ${esc(contact.phone)}` : ''}</p>` : ''}`;
  }

  async function loadDueDates(client, force = false) {
    if (!force && cmDueCache.gstin === client.gstin && Date.now() - cmDueCache.at < 60_000) return cmDueCache.dates;
    const result = await post('/api/v1/clients/due-dates', { client, from: todayIso(), days: 150 });
    const dates = Array.isArray(result.data?.dueDates) ? result.data.dueDates : [];
    cmDueCache = { gstin: client.gstin, dates, at: Date.now() };
    return dates;
  }

  function filingKey(gstin, type, period) {
    return `${gstin}|${String(type).toUpperCase()}|${period}`;
  }

  function renderComplianceTab(client) {
    const filings = loadFilings().filter((filing) => filing.gstin === client.gstin);
    $('cm-tab-compliance').innerHTML = `
      <div class="cm-section-head"><h2>Compliance calendar</h2><span class="muted">general statutory dates; confirm extensions</span></div>
      <div id="cm-due-wrap" class="table-wrap"><p class="empty">Loading dates…</p></div>

      <h2 class="cm-mt">Recorded filings</h2>
      <div class="table-wrap">
        <table class="grid-table">
          <thead><tr><th>Return</th><th>Period</th><th>Status</th><th>ARN / ack</th><th>Tax paid</th><th>Filed on</th><th></th></tr></thead>
          <tbody>
            ${
              filings.length === 0
                ? '<tr><td colspan="7" class="empty">No filings recorded for this client.</td></tr>'
                : filings
                    .sort((a, b) => `${b.period}`.localeCompare(`${a.period}`))
                    .map(
                      (filing) => `<tr>
                        <td>${esc(filing.returnType)}</td>
                        <td>${esc(filing.period)}</td>
                        <td><span class="pill ${filing.status === 'filed' ? 'ok' : filing.status === 'late' ? 'warn' : 'bad'}">${esc(filing.status ?? 'pending')}</span></td>
                        <td>${esc(filing.arn || filing.ackNo || '—')}</td>
                        <td>${filing.taxPaid === undefined ? '—' : `₹${money(filing.taxPaid)}`}</td>
                        <td>${esc(filing.filedAt ?? '—')}</td>
                        <td class="actions"><button class="ghost" data-remove-filing="${esc(filingKey(filing.gstin, filing.returnType, filing.period))}">Remove</button></td>
                      </tr>`,
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>

      <div id="cm-exposure" class="cm-mt"></div>

      <h3 class="cm-mt">Add a filing record</h3>
      <div class="form-grid compact-grid">
        <label>Return
          <select id="cf-type">
            <option>GSTR1</option><option>GSTR3B</option><option>GSTR9</option><option>GSTR9C</option>
            <option>GSTR4</option><option>GSTR6</option><option>GSTR7</option><option>GSTR8</option>
            <option>CMP08</option><option>ITC04</option><option>GSTR1A</option>
          </select>
        </label>
        <label>Period (MMYYYY or FY) <input id="cf-period" placeholder="012027" autocomplete="off"></label>
        <label>Status
          <select id="cf-status"><option value="filed">Filed</option><option value="pending">Pending</option><option value="late">Late</option><option value="not_applicable">Not applicable</option></select>
        </label>
        <label>ARN / ack <input id="cf-arn" autocomplete="off"></label>
        <label>Tax paid (₹) <input id="cf-tax" inputmode="decimal" autocomplete="off"></label>
        <label>Filed on <input type="date" id="cf-date"></label>
      </div>
      <div class="row"><button class="primary" id="cf-save">Record filing</button></div>
    `;

    loadClientExposure(client, filings);
    loadDueDates(client).then((dates) => {
      const wrap = $('cm-due-wrap');
      if (!wrap) return;
      if (dates.length === 0) {
        wrap.innerHTML = '<p class="empty">No statutory dates in the next 150 days for this scheme.</p>';
        return;
      }
      wrap.innerHTML = `<table class="grid-table">
        <thead><tr><th>Return</th><th>Period</th><th>Due date</th><th>Days left</th><th>Recorded</th><th></th></tr></thead>
        <tbody>
          ${dates
            .map((entry) => {
              const recorded = filings.find((filing) => filingKey(filing.gstin, filing.returnType, filing.period) === filingKey(client.gstin, entry.kind, entry.period));
              const days = Math.ceil((new Date(`${entry.dueDate}T00:00:00Z`) - new Date(`${todayIso()}T00:00:00Z`)) / 86_400_000);
              return `<tr>
                <td>${esc(entry.label ?? entry.kind)}</td>
                <td>${esc(entry.period)}</td>
                <td>${esc(entry.dueDate)}</td>
                <td><span class="pill ${days < 0 ? 'bad' : days <= 7 ? 'warn' : ''}">${days < 0 ? `${-days} overdue` : `${days} days`}</span></td>
                <td>${recorded ? `<span class="pill ${recorded.status === 'filed' ? 'ok' : 'warn'}">${esc(recorded.status)}</span>` : '<span class="muted">not recorded</span>'}</td>
                <td class="actions"><button class="ghost" data-file-due="${esc(entry.kind)}|${esc(entry.period)}">Mark filed</button></td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
    });
  }

  async function loadClientExposure(client, filings) {
    const wrap = $('cm-exposure');
    if (!wrap) return;
    const today = todayIso();
    const fromDate = new Date(`${today}T00:00:00Z`);
    fromDate.setUTCFullYear(fromDate.getUTCFullYear() - 1);
    const party = await post('/api/v1/compliance/party', {
      client,
      filings,
      today,
      from: fromDate.toISOString().slice(0, 10),
      to: today,
    });
    if (!party.ok) {
      wrap.innerHTML = `<h2>Estimated exposure</h2><p class="hint">${errorBanner(party.data)}</p>`;
      return;
    }
    const rows = (party.data.obligations ?? []).filter(
      (row) => row.status === 'overdue' || row.status === 'filed_late',
    );
    if (rows.length === 0) {
      wrap.innerHTML = '<h2>Estimated exposure</h2><p class="empty">No overdue or late return in the last year.</p>';
      return;
    }
    const estimate = await post('/api/v1/compliance/exposure', {
      asOf: today,
      returns: rows.map((row) => ({
        kind: row.kind,
        period: row.period,
        dueDate: row.dueDate,
        filedAt: row.filedAt || undefined,
        paidAt: row.filedAt || undefined,
        cashPayable: row.status === 'filed_late' && row.taxPaid !== null ? row.taxPaid : undefined,
        nilReturn: row.status === 'filed_late' && row.taxPaid === 0,
      })),
    });
    if (!estimate.ok) {
      wrap.innerHTML = `<h2>Estimated exposure</h2><p class="hint">${errorBanner(estimate.data)}</p>`;
      return;
    }
    const totals = estimate.data.totals ?? {};
    const shown = estimate.data.rows
      .map(
        (row) => `<tr>
          <td>${esc(row.kind)}</td>
          <td>${esc(row.period ?? '—')}</td>
          <td>${esc(row.dueDate)}</td>
          <td><span class="pill ${row.status === 'overdue' ? 'bad' : 'warn'}">${esc(row.status)}</span></td>
          <td>${row.lateFee === null ? '<span class="muted">unknown</span>' : `₹${money(row.lateFee)}`}</td>
          <td>${row.interest === null ? '<span class="muted">unknown</span>' : `₹${money(row.interest)}`}</td>
          <td>${row.total === null ? '<span class="muted">unknown</span>' : `₹${money(row.total)}`}</td>
        </tr>`,
      )
      .join('');
    wrap.innerHTML = `
      <div class="cm-section-head"><h2>Estimated exposure</h2><span class="muted">late fee and interest, not a demand</span></div>
      <div class="summary">
        <span class="${totals.incomplete ? 'warn' : 'good'}">₹${money(totals.total)} known components</span>
        · late fee ₹${money(totals.lateFee)}
        · interest ₹${money(totals.interest)}
        ${totals.completeTotal !== totals.total ? `· ₹${money(totals.completeTotal)} across complete rows` : ''}
        · ${totals.overdue ?? 0} still overdue
        · ${totals.incomplete ? `${totals.incomplete} row(s) need a missing fact` : 'every row complete'}
      </div>
      <div class="table-wrap">
        <table class="grid-table">
          <thead><tr><th>Return</th><th>Period</th><th>Due</th><th>State</th><th>Late fee</th><th>Interest</th><th>Total</th></tr></thead>
          <tbody>${shown}</tbody>
        </table>
      </div>
      <p class="hint">${esc(estimate.data.note ?? '')} Interest uses the recorded tax paid as the cash liability where available; record the net cash figure after set-off for a closer estimate.</p>`;
  }

  function renderRecordsTab(client) {
    const items = loadWorkspace().filter((item) => (item.invoice?.supplierGstin ?? '').toUpperCase() === client.gstin);
    const totals = items.reduce(
      (acc, item) => {
        const value = item.computation?.totals ?? {};
        acc.taxable += Number(value.taxableValue ?? 0);
        acc.tax += Number(value.totalTax ?? 0);
        acc.total += Number(value.grandTotal ?? 0);
        return acc;
      },
      { taxable: 0, tax: 0, total: 0 },
    );
    $('cm-tab-records').innerHTML = `
      <div class="cm-section-head"><h2>Books kept for this GSTIN</h2><button class="ghost" id="cm-record-new-invoice">New invoice for this client</button></div>
      <div class="cm-grid">
        ${cmField('Saved invoices', String(items.length))}
        ${cmField('Taxable value', cmMoney(totals.taxable))}
        ${cmField('Tax', cmMoney(totals.tax))}
        ${cmField('Invoice value', cmMoney(totals.total))}
      </div>
      <h2 class="cm-mt">Invoices</h2>
      <div class="table-wrap">
        <table class="grid-table">
          <thead><tr><th>Invoice</th><th>Date</th><th>Type</th><th>Taxable</th><th>Tax</th><th>Total</th><th></th></tr></thead>
          <tbody>
            ${
              items.length === 0
                ? '<tr><td colspan="7" class="empty">No invoices saved for this GSTIN.</td></tr>'
                : items
                    .map((item) => {
                      const invoice = item.invoice ?? {};
                      const value = item.computation?.totals ?? {};
                      return `<tr>
                        <td>${esc(invoice.invoiceNumber ?? item.id)}</td>
                        <td>${esc(invoice.invoiceDate ?? '—')}</td>
                        <td>${esc(invoice.invoiceType ?? '—')}</td>
                        <td>${money(value.taxableValue)}</td>
                        <td>${money(value.totalTax)}</td>
                        <td>${money(value.grandTotal)}</td>
                        <td class="actions"><button class="ghost" data-cm-load="${esc(item.id)}">Open</button></td>
                      </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
      <p class="hint cm-mt">The client master keeps the profile; invoices remain in the workspace. Use the GSTIN filter to reconcile both.</p>`;
  }

  function renderPeopleTab(client) {
    const addresses = client.addresses ?? [];
    const contacts = client.contacts ?? [];
    const banks = client.bankAccounts ?? [];
    const signatories = client.signatories ?? [];
    $('cm-tab-people').innerHTML = `
      <div class="cm-section-head"><h2>Places of business</h2><span class="muted">${addresses.length} recorded</span></div>
      ${
        addresses.length === 0
          ? '<p class="empty">No addresses recorded.</p>'
          : `<div class="cm-grid">${addresses
              .map((address) =>
                cmField(
                  `${address.type ?? 'address'}${address.label ? ` · ${address.label}` : ''}`,
                  esc([address.line1, address.line2, address.city, address.stateCode, address.pincode].filter(Boolean).join(', ')),
                ),
              )
              .join('')}</div>`
      }

      <h2 class="cm-mt">Contacts</h2>
      <div class="table-wrap">
        <table class="grid-table">
          <thead><tr><th>Name</th><th>Designation</th><th>Email</th><th>Phone</th><th></th></tr></thead>
          <tbody>
            ${
              contacts.length === 0
                ? '<tr><td colspan="5" class="empty">No contacts recorded.</td></tr>'
                : contacts
                    .map(
                      (contact) => `<tr>
                        <td>${esc(contact.name ?? '—')}${contact.primary ? ' <span class="pill ok">primary</span>' : ''}</td>
                        <td>${esc(contact.designation ?? '—')}</td>
                        <td>${esc(contact.email ?? '—')}</td>
                        <td>${esc(contact.phone ?? '—')}</td>
                        <td class="actions">${contact.email ? `<a class="ghost link" href="mailto:${esc(contact.email)}">Email</a>` : ''}</td>
                      </tr>`,
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>

      <h2 class="cm-mt">Bank accounts</h2>
      <div class="table-wrap">
        <table class="grid-table">
          <thead><tr><th>Bank</th><th>Account</th><th>IFSC</th><th>Branch</th></tr></thead>
          <tbody>
            ${
              banks.length === 0
                ? '<tr><td colspan="4" class="empty">No bank account recorded.</td></tr>'
                : banks
                    .map(
                      (bank) => `<tr>
                        <td>${esc(bank.bankName ?? '—')}${bank.primary ? ' <span class="pill ok">primary</span>' : ''}</td>
                        <td>${esc(bank.accountNumberMasked ?? bank.accountNumber ?? '—')}</td>
                        <td>${esc(bank.ifsc ?? '—')}</td>
                        <td>${esc(bank.branch ?? '—')}</td>
                      </tr>`,
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>

      <h2 class="cm-mt">Authorised signatories</h2>
      <div class="table-wrap">
        <table class="grid-table">
          <thead><tr><th>Name</th><th>Designation</th><th>PAN</th><th>DIN</th></tr></thead>
          <tbody>
            ${
              signatories.length === 0
                ? '<tr><td colspan="4" class="empty">No signatory recorded.</td></tr>'
                : signatories
                    .map(
                      (signatory) => `<tr>
                        <td>${esc(signatory.name ?? '—')}</td>
                        <td>${esc(signatory.designation ?? '—')}</td>
                        <td>${esc(signatory.pan ?? '—')}</td>
                        <td>${esc(signatory.din ?? '—')}</td>
                      </tr>`,
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>`;
  }

  function renderNotesTab(client) {
    const activity = loadActivity().filter((entry) => entry.gstin === client.gstin).slice(0, 60);
    $('cm-tab-notes').innerHTML = `
      <div class="cm-section-head"><h2>Internal notes</h2><span class="muted">kept in this browser</span></div>
      <p class="cm-notes-text">${client.notes ? esc(client.notes) : '<span class="muted">No notes recorded.</span>'}</p>

      <h2 class="cm-mt">Activity</h2>
      ${
        activity.length === 0
          ? '<p class="empty">No activity recorded yet.</p>'
          : `<ol class="cm-timeline">${activity
              .map(
                (entry) => `<li>
                  <span class="cm-time">${esc(String(entry.at).slice(0, 16).replace('T', ' '))}</span>
                  <span class="cm-event">${esc(entry.message)}</span>
                  <span class="pill">${esc(entry.type)}</span>
                </li>`,
              )
              .join('')}</ol>`
      }`;
  }

  function renderClientDetail() {
    const clients = loadClients();
    const client = clients.find((entry) => entry.gstin === cmSelected);
    if (!client) {
      $('cm-empty').classList.remove('hidden');
      $('cm-record').classList.add('hidden');
      return;
    }
    $('cm-empty').classList.add('hidden');
    $('cm-record').classList.remove('hidden');
    const address = principalAddress(client);
    const activeId = activeClientId();
    $('cm-name').textContent = clientLabel(client);
    $('cm-sub').textContent = `${client.gstin} · ${client.stateName ?? client.stateCode ?? 'state unknown'}${address?.city ? ` · ${address.city}` : ''} · ${client.scheme ?? 'regular'}${client.qrmp ? ' / QRMP' : ''}`;
    $('cm-badges').innerHTML = `
      <span class="pill ${clientStatusClass(client.status)}">${esc(client.status ?? 'active')}</span>
      <span class="pill">${esc(client.constitution ?? 'other')}</span>
      <span class="pill">${esc(client.filingFrequency ?? 'monthly')}</span>
      ${client.eInvoice ? '<span class="pill">e-invoice</span>' : ''}
      ${client.eWayBill ? '<span class="pill">e-way bill</span>' : ''}
      ${(client.tags ?? []).map((tag) => `<span class="pill">${esc(tag)}</span>`).join('')}
      <span class="pill ${quickCompleteness(client) === 100 ? 'ok' : 'warn'}">${quickCompleteness(client)}% complete</span>`;
    const setActive = $('cm-set-active');
    setActive.textContent = client.gstin === activeId ? 'Active client' : 'Set active';
    setActive.disabled = client.gstin === activeId;

    for (const tab of CLIENT_TABS) {
      const button = document.querySelector(`#cm-tabs button[data-tab="${tab}"]`);
      const panel = $(`cm-tab-${tab}`);
      if (button) button.classList.toggle('active', tab === cmTab);
      if (panel) panel.classList.toggle('hidden', tab !== cmTab);
    }
    if (cmTab === 'profile') renderProfileTab(client);
    if (cmTab === 'compliance') renderComplianceTab(client);
    if (cmTab === 'records') renderRecordsTab(client);
    if (cmTab === 'people') renderPeopleTab(client);
    if (cmTab === 'notes') renderNotesTab(client);
  }

  function renderClients() {
    const clients = loadClients();
    if (!cmSelected || !clients.some((client) => client.gstin === cmSelected)) {
      cmSelected = activeClientId() || clients[0]?.gstin || null;
    }
    renderClientStats(clients);
    renderClientList(clients);
    renderClientDetail();
  }

  function blankClientForm() {
    cmActiveEditing = null;
    $('cm-editor-title').textContent = 'New client';
    for (const id of [
      'ce-gstin', 'ce-legal', 'ce-trade', 'ce-turnover', 'ce-turnover-year', 'ce-regdate', 'ce-canceldate',
      'ce-tags', 'ce-line1', 'ce-line2', 'ce-city', 'ce-state', 'ce-pincode',
      'ce-contact-name', 'ce-contact-designation', 'ce-contact-email', 'ce-contact-phone',
      'ce-bank-name', 'ce-bank-account', 'ce-bank-ifsc', 'ce-bank-branch',
      'ce-sign-name', 'ce-sign-designation', 'ce-sign-pan', 'ce-sign-din', 'ce-notes',
    ]) {
      $(id).value = '';
    }
    $('ce-constitution').value = 'private_limited';
    $('ce-status').value = 'active';
    $('ce-scheme').value = 'regular';
    $('ce-frequency').value = 'monthly';
    $('ce-qrmp').checked = false;
    $('ce-einvoice').checked = false;
    $('ce-ewaybill').checked = true;
    $('ce-gstin').disabled = false;
  }

  function fillClientEditor(client = {}) {
    cmActiveEditing = client.gstin ?? null;
    $('cm-editor-title').textContent = cmActiveEditing ? `Edit ${clientLabel(client)}` : 'New client';
    const address = principalAddress(client) ?? {};
    const contact = primaryContact(client) ?? {};
    const bank = (client.bankAccounts ?? []).find((entry) => entry.primary) ?? client.bankAccounts?.[0] ?? {};
    const signatory = client.signatories?.[0] ?? {};
    $('ce-gstin').value = client.gstin ?? '';
    $('ce-gstin').disabled = Boolean(cmActiveEditing);
    $('ce-legal').value = client.legalName ?? '';
    $('ce-trade').value = client.tradeName ?? '';
    $('ce-constitution').value = client.constitution ?? 'other';
    $('ce-status').value = client.status ?? 'active';
    $('ce-scheme').value = client.scheme ?? 'regular';
    $('ce-frequency').value = client.filingFrequency ?? 'monthly';
    $('ce-turnover').value = client.aggregateTurnover ?? '';
    $('ce-turnover-year').value = client.turnoverYear ?? '';
    $('ce-regdate').value = client.registrationDate ?? '';
    $('ce-canceldate').value = client.cancellationDate ?? '';
    $('ce-tags').value = (client.tags ?? []).join(', ');
    $('ce-qrmp').checked = Boolean(client.qrmp);
    $('ce-einvoice').checked = Boolean(client.eInvoice);
    $('ce-ewaybill').checked = Boolean(client.eWayBill);
    $('ce-line1').value = address.line1 ?? '';
    $('ce-line2').value = address.line2 ?? '';
    $('ce-city').value = address.city ?? '';
    $('ce-state').value = address.stateCode ?? client.stateCode ?? '';
    $('ce-pincode').value = address.pincode ?? '';
    $('ce-contact-name').value = contact.name ?? '';
    $('ce-contact-designation').value = contact.designation ?? '';
    $('ce-contact-email').value = contact.email ?? '';
    $('ce-contact-phone').value = contact.phone ?? '';
    $('ce-bank-name').value = bank.bankName ?? '';
    $('ce-bank-account').value = bank.accountNumber ?? '';
    $('ce-bank-ifsc').value = bank.ifsc ?? '';
    $('ce-bank-branch').value = bank.branch ?? '';
    $('ce-sign-name').value = signatory.name ?? '';
    $('ce-sign-designation').value = signatory.designation ?? '';
    $('ce-sign-pan').value = signatory.pan ?? '';
    $('ce-sign-din').value = signatory.din ?? '';
    $('ce-notes').value = client.notes ?? '';
  }

  function openClientEditor(client) {
    if (client) fillClientEditor(client);
    else blankClientForm();
    $('cm-editor').classList.remove('hidden');
    setSummary('cm-editor-summary', 'Fill the record and validate. GSTIN checks run offline.');
    $('cm-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function closeClientEditor() {
    $('cm-editor').classList.add('hidden');
  }

  function clientFromEditor() {
    const existing = loadClients().find((client) => client.gstin === (cmActiveEditing ?? $('ce-gstin').value.trim().toUpperCase())) ?? {};
    const gstin = ($('ce-gstin').value.trim() || cmActiveEditing || '').toUpperCase();
    const address = {
      type: 'principal',
      line1: $('ce-line1').value.trim(),
      line2: $('ce-line2').value.trim(),
      city: $('ce-city').value.trim(),
      stateCode: $('ce-state').value.trim(),
      pincode: $('ce-pincode').value.trim(),
      country: 'IN',
    };
    const contact = {
      name: $('ce-contact-name').value.trim(),
      designation: $('ce-contact-designation').value.trim(),
      email: $('ce-contact-email').value.trim(),
      phone: $('ce-contact-phone').value.trim(),
      primary: true,
    };
    const bank = {
      bankName: $('ce-bank-name').value.trim(),
      accountNumber: $('ce-bank-account').value.trim(),
      ifsc: $('ce-bank-ifsc').value.trim(),
      branch: $('ce-bank-branch').value.trim(),
      primary: true,
    };
    const signatory = {
      name: $('ce-sign-name').value.trim(),
      designation: $('ce-sign-designation').value.trim(),
      pan: $('ce-sign-pan').value.trim(),
      din: $('ce-sign-din').value.trim(),
    };
    const addresses = [address, ...(existing.addresses ?? []).filter((entry) => entry.type !== 'principal')].filter((entry) => entry.line1 || entry.city || entry.pincode);
    const contacts = [contact, ...(existing.contacts ?? []).filter((entry) => !entry.primary)].filter((entry) => entry.name || entry.email || entry.phone);
    const banks = [bank, ...(existing.bankAccounts ?? []).filter((entry) => !entry.primary)].filter((entry) => entry.bankName || entry.accountNumber || entry.ifsc);
    const signatories = [signatory, ...(existing.signatories ?? []).slice(1)].filter((entry) => entry.name);
    return {
      gstin,
      legalName: $('ce-legal').value.trim(),
      tradeName: $('ce-trade').value.trim(),
      constitution: $('ce-constitution').value,
      status: $('ce-status').value,
      scheme: $('ce-scheme').value,
      filingFrequency: $('ce-frequency').value,
      qrmp: $('ce-qrmp').checked,
      eInvoice: $('ce-einvoice').checked,
      eWayBill: $('ce-ewaybill').checked,
      aggregateTurnover: $('ce-turnover').value.trim() === '' ? null : Number($('ce-turnover').value.replace(/[₹,\s]/g, '')),
      turnoverYear: $('ce-turnover-year').value.trim(),
      registrationDate: $('ce-regdate').value || null,
      cancellationDate: $('ce-canceldate').value || null,
      tags: $('ce-tags').value.split(',').map((tag) => tag.trim()).filter(Boolean),
      notes: $('ce-notes').value.trim(),
      addresses,
      contacts,
      bankAccounts: banks,
      signatories,
      source: existing.source ?? 'manual',
      createdAt: existing.createdAt,
    };
  }

  async function saveClient() {
    const body = clientFromEditor();
    const result = await post('/api/v1/clients/validate', body);
    const data = result.data;
    if (!result.ok || !data.valid) {
      setSummary('cm-editor-summary', errorBanner(data) || issues(data.errors), 'bad');
      return;
    }
    const clients = loadClients();
    const index = clients.findIndex((client) => client.gstin === data.client.gstin);
    const saved = mergeLocalClient(index >= 0 ? clients[index] : null, data.client);
    if (index >= 0) clients[index] = saved;
    else clients.unshift(saved);
    storeClients(clients);
    cmSelected = saved.gstin;
    if (!activeClientId()) setActiveClientId(saved.gstin);
    logActivity(saved.gstin, index >= 0 ? 'client.updated' : 'client.created', index >= 0 ? 'Client record updated' : 'Client record created');
    setSummary('cm-editor-summary', `<span class="good">Saved</span> · ${esc(clientLabel(saved))} · ${quickCompleteness(saved)}% complete${issues(data.warnings, 4, 'warn')}`);
    closeClientEditor();
    renderClients();
    renderOverview();
  }

  async function importClients() {
    const result = await post('/api/v1/clients/import', { csv: $('cm-csv').value });
    const data = result.data;
    if (!result.ok) {
      setSummary('cm-import-summary', errorBanner(data), 'bad');
      return;
    }
    const byGstin = new Map(loadClients().map((client) => [client.gstin, client]));
    for (const client of data.clients ?? []) {
      byGstin.set(client.gstin, mergeLocalClient(byGstin.get(client.gstin), client));
      logActivity(client.gstin, 'client.imported', 'Client imported from CSV');
    }
    storeClients([...byGstin.values()]);
    cmSelected = data.clients?.[0]?.gstin ?? cmSelected;
    renderClients();
    renderOverview();
    setSummary(
      'cm-import-summary',
      `<span class="${data.errors?.length ? 'warn' : 'good'}">Imported ${data.count ?? 0} client(s)</span>${issues(data.errors, 6)}`,
      data.errors?.length ? 'bad' : '',
    );
  }

  async function exportClientsCsv() {
    const clients = loadClients();
    if (clients.length === 0) return;
    const response = await fetch('/api/v1/clients/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clients }),
    });
    const text = await response.text();
    if (!response.ok) {
      setSummary('cm-import-summary', text.slice(0, 300), 'bad');
      return;
    }
    downloadText('gst-clients.csv', text, 'text/csv');
  }

  function recordFilingFor(gstin, type, period, status = 'filed') {
    const key = filingKey(gstin, type, period);
    const filings = loadFilings();
    const index = filings.findIndex((filing) => filingKey(filing.gstin, filing.returnType, filing.period) === key);
    const record = {
      gstin,
      returnType: String(type).toUpperCase(),
      period: String(period),
      status,
      arn: $('cf-arn')?.value.trim() ?? '',
      ackNo: '',
      taxPaid: $('cf-tax')?.value.trim() ? Number($('cf-tax').value.replace(/[₹,\s]/g, '')) : undefined,
      filedAt: $('cf-date')?.value || (status === 'filed' ? todayIso() : null),
    };
    if (index >= 0) filings[index] = { ...filings[index], ...record };
    else filings.unshift(record);
    storeFilings(filings);
    logActivity(gstin, 'filing.recorded', `${record.returnType} ${record.period} marked ${status}`);
    cmDueCache = { gstin: null, dates: [], at: 0 };
    renderClientDetail();
  }

  function bindClientEvents() {
    $('cm-new').addEventListener('click', () => openClientEditor(null));
    $('cm-editor-close').addEventListener('click', closeClientEditor);
    $('cm-save').addEventListener('click', () => { saveClient(); });
    $('cm-reset').addEventListener('click', () => { openClientEditor(cmActiveEditing ? loadClients().find((client) => client.gstin === cmActiveEditing) : null); });
    $('cm-search').addEventListener('input', () => { renderClientList(loadClients()); });
    $('cm-status').addEventListener('change', () => { renderClientList(loadClients()); });
    $('cm-scheme').addEventListener('change', () => { renderClientList(loadClients()); });
    $('cm-sort').addEventListener('change', () => { renderClientList(loadClients()); });
    $('cm-export-json').addEventListener('click', () => download('gst-clients.json', loadClients()));
    $('cm-export-csv').addEventListener('click', () => { exportClientsCsv(); });
    $('cm-import-toggle').addEventListener('click', () => $('cm-import-panel').classList.toggle('hidden'));
    $('cm-import-close').addEventListener('click', () => $('cm-import-panel').classList.add('hidden'));
    $('cm-import').addEventListener('click', () => { importClients(); });

    $('cm-list').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-client]');
      if (!button) return;
      cmSelected = button.getAttribute('data-client');
      cmTab = 'profile';
      renderClients();
    });

    $('cm-tabs').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-tab]');
      if (!button) return;
      cmTab = button.getAttribute('data-tab');
      renderClientDetail();
    });

    $('cm-set-active').addEventListener('click', () => {
      if (!cmSelected) return;
      setActiveClientId(cmSelected);
      logActivity(cmSelected, 'client.active', 'Set as the active client');
      renderClients();
      renderOverview();
    });

    $('cm-edit').addEventListener('click', () => {
      const client = loadClients().find((entry) => entry.gstin === cmSelected);
      if (client) openClientEditor(client);
    });

    $('cm-delete').addEventListener('click', () => {
      if (!cmSelected) return;
      const client = loadClients().find((entry) => entry.gstin === cmSelected);
      if (!window.confirm(`Delete ${clientLabel(client)} from this client master? Filings and activity for this GSTIN are removed too.`)) return;
      storeClients(loadClients().filter((entry) => entry.gstin !== cmSelected));
      storeFilings(loadFilings().filter((filing) => filing.gstin !== cmSelected));
      writeJson(ACTIVITY_KEY, loadActivity().filter((entry) => entry.gstin !== cmSelected));
      if (activeClientId() === cmSelected) setActiveClientId(null);
      cmSelected = null;
      renderClients();
      renderOverview();
    });

    $('cm-tab-records').addEventListener('click', (event) => {
      const load = event.target.closest('button[data-cm-load]');
      if (load) {
        const item = loadWorkspace().find((entry) => String(entry.id) === load.getAttribute('data-cm-load'));
        if (item?.invoice) {
          fillInvoiceForm(item.invoice);
          switchView('invoice');
        }
        return;
      }
      if (event.target.closest('#cm-record-new-invoice')) {
        const client = loadClients().find((entry) => entry.gstin === cmSelected);
        const invoice = exampleInvoice(todayIso());
        invoice.supplierGstin = client?.gstin ?? invoice.supplierGstin;
        fillInvoiceForm(invoice);
        switchView('invoice');
      }
    });

    $('cm-tab-compliance').addEventListener('click', (event) => {
      const due = event.target.closest('button[data-file-due]');
      if (due) {
        const [type, period] = due.getAttribute('data-file-due').split('|');
        recordFilingFor(cmSelected, type, period, 'filed');
        return;
      }
      const remove = event.target.closest('button[data-remove-filing]');
      if (remove) {
        const key = remove.getAttribute('data-remove-filing');
        storeFilings(loadFilings().filter((filing) => filingKey(filing.gstin, filing.returnType, filing.period) !== key));
        logActivity(cmSelected, 'filing.removed', 'Filing record removed');
        cmDueCache = { gstin: null, dates: [], at: 0 };
        renderClientDetail();
        return;
      }
      if (event.target.closest('#cf-save')) {
        const type = $('cf-type').value;
        const period = $('cf-period').value.trim();
        if (!/^\d{6}$/.test(period) && !/^\d{4}-\d{2}$/.test(period)) {
          setSummary('cm-editor-summary', 'Period must be MMYYYY for a monthly return or a financial year like 2025-26.', 'bad');
          return;
        }
        recordFilingFor(cmSelected, type, period, $('cf-status').value);
      }
    });
  }

  // --------------------------------------------------------------------- forms

  let formsCatalog = null;
  let lastPrepared = null;

  const PREP_SAMPLES = {
    'GSTR-4': {
      fy: '2024-25',
      turnover: 1200000,
      outward: { taxable: 1000000, nilExempt: 50000, nonGst: 150000 },
      inwardReverseCharge: { cgst: 9000, sgst: 9000 },
      itc: { availed: { igst: 5000 }, reversed: { igst: 1000 } },
      taxPaid: { cgst: 9000, sgst: 9000, interest: 100 },
    },
    'CMP-08': {
      fp: '062026',
      outward: { taxable: 300000 },
      taxPayable: { cgst: 3000, sgst: 3000 },
      taxPaid: { cgst: 3000, sgst: 3000 },
    },
    'GSTR-6': {
      fp: '072026',
      itcAvailable: { igst: 1000 },
      distributions: [
        { recipientGstin: '29AAACR5055K1Z3', documentNumber: 'ISD-1', documentDate: '2026-07-05', igst: 400 },
      ],
    },
    'GSTR-7': {
      fp: '072026',
      deductions: [
        { deducteeGstin: '29AAACR5055K1Z3', invoiceNumber: 'TDS-1', invoiceDate: '2026-07-03', taxableValue: 100000, igst: 1000, deposited: 1000 },
      ],
    },
    'GSTR-8': {
      fp: '072026',
      supplies: [{ supplierGstin: '29AAACR5055K1Z3', netSupplies: 100000, igst: 500 }],
    },
    'ITC-04': {
      fy: '2026-27',
      quarter: 'Q1',
      entries: [
        { challanNumber: 'C-1', challanDate: '2026-05-04', jobWorkerGstin: '29AAACR5055K1Z3', direction: 'sent', type: 'input', hsn: '8471', uqc: 'NOS', quantity: 10, taxableValue: 5000 },
        { challanNumber: 'C-2', challanDate: '2026-06-04', jobWorkerGstin: '29AAACR5055K1Z3', direction: 'receivedBack', type: 'input', hsn: '8471', uqc: 'NOS', quantity: 8, taxableValue: 4000 },
      ],
    },
    'PMT-06': { period: '072026', heads: { igst: 1000, interest: 100, lateFee: 50 } },
    'DRC-03': {
      cause: 'Voluntary payment of tax missed in GSTR-3B',
      period: '072026',
      heads: { cgst: 500 },
      interest: 25,
    },
    'GSTR-9': {
      fy: '2024-25',
      gstr1: {
        gstin: '27AAGCB7383J1Z8',
        fp: '032025',
        b2b: [{ ctin: '29AAACR5055K1Z3', inv: [{ inum: 'A-1', idt: '10-03-2025', itms: [{ itm_det: { txval: 1000, iamt: 180 } }] }] }],
      },
      gstr3b: { gstin: '27AAGCB7383J1Z8', sup_details: { osup_det: { txval: 1000, iamt: 180 } } },
      taxPaid: { igst: 180 },
    },
    'GSTR-9C': {
      gstr9: { tables: { 4: [{ table: '4N', txval: 1600, iamt: 180 }], 5: [], 6: [{ table: '6N', iamt: 100 }], 9: [{ table: '9A', iamt: 180 }] } },
      audited: { turnover: 1600, taxPayable: 180, itcAvailed: 100 },
    },
  };

  function formBadges(form) {
    return [
      form.build ? '<span class="pill ok">prepare</span>' : '',
      form.download ? '<span class="pill">download</span>' : '',
      form.upload ? '<span class="pill">upload</span>' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  function renderForms() {
    if (!formsCatalog) {
      $('forms-stats').innerHTML = '<div class="stat"><div class="label">Catalog</div><div class="value">loading…</div></div>';
      $('forms-catalog').innerHTML = '<p class="empty">Loading the form catalog…</p>';
      return;
    }
    const { forms, categories, preparable, uploadable, downloadable } = formsCatalog;
    const cards = [
      ['Forms', String(forms.length), `${categories.length} categories`],
      ['Preparable', String(preparable.length), 'built-in workpaper builders'],
      ['Provider download', String(downloadable.length), 'return types the GSP can fetch'],
      ['Provider upload', String(uploadable.length), 'return types the GSP can accept'],
    ];
    $('forms-stats').innerHTML = cards
      .map(([label, value, hint]) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="hint">${esc(hint)}</div></div>`)
      .join('');

    const search = $('forms-search').value.trim().toLowerCase();
    const matches = forms.filter((form) => {
      if (!search) return true;
      return [form.code, form.name, form.who, form.purpose, form.frequency, form.due]
        .join(' ')
        .toLowerCase()
        .includes(search);
    });
    if (matches.length === 0) {
      $('forms-catalog').innerHTML = '<p class="empty">No form matches that search.</p>';
      return;
    }
    $('forms-catalog').innerHTML = categories
      .map((category) => {
        const rows = matches.filter((form) => form.category === category.id);
        if (rows.length === 0) return '';
        return `<h3 class="cm-section">${esc(category.label)}</h3>
          <div class="table-wrap">
            <table class="grid-table forms-table">
              <thead><tr><th>Form</th><th>Purpose</th><th>Who / when</th><th>Support</th></tr></thead>
              <tbody>
                ${rows
                  .map(
                    (form) => `<tr>
                      <td><div class="cm-item-name">${esc(form.code)}</div><div class="muted">${esc(form.name)}</div></td>
                      <td>${esc(form.purpose)}</td>
                      <td><div>${esc(form.who)}</div><div class="muted">${esc(form.frequency)} · ${esc(form.due)}</div></td>
                      <td>${formBadges(form)}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`;
      })
      .join('');
  }

  async function loadForms(force = false) {
    if (formsCatalog && !force) {
      renderForms();
      return formsCatalog;
    }
    const result = await get('/api/v1/forms');
    if (!result.ok) {
      $('forms-catalog').innerHTML = `<p class="empty">${esc(errorBanner(result.data))}</p>`;
      return null;
    }
    formsCatalog = result.data;
    const select = $('prep-form');
    select.innerHTML = formsCatalog.preparable
      .map((code) => {
        const form = formsCatalog.forms.find((entry) => entry.code === code);
        return `<option value="${esc(code)}">${esc(code)}${form ? ` — ${esc(form.name)}` : ''}</option>`;
      })
      .join('');
    if (select.value) fillPrepSample();
    renderForms();
    return formsCatalog;
  }

  function fillPrepSample() {
    const code = $('prep-form').value;
    const sample = PREP_SAMPLES[code] ?? {};
    $('prep-input').value = JSON.stringify(sample, null, 2);
    const form = formsCatalog?.forms.find((entry) => entry.code === code);
    $('prep-hint').textContent = form
      ? `${form.code}: ${form.purpose} Due ${form.due.toLowerCase()}.`
      : 'Edit the JSON for the figures you hold, then prepare.';
    setSummary('prep-summary', 'No result yet.');
    lastPrepared = null;
    $('prep-download').disabled = true;
    print('prep-out', '');
  }

  async function runPrepare() {
    const code = $('prep-form').value;
    let body;
    try {
      body = JSON.parse($('prep-input').value || '{}');
    } catch (error) {
      setSummary('prep-summary', `<span class="bad">JSON error</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    if (!body.gstin && $('prep-gstin').value.trim()) body.gstin = $('prep-gstin').value.trim().toUpperCase();
    const result = await post(`/api/v1/forms/${encodeURIComponent(code)}/build`, body);
    const data = result.data;
    if (!data) {
      setSummary('prep-summary', errorBanner(data), 'bad');
      return;
    }
    lastPrepared = data;
    $('prep-download').disabled = false;
    print('prep-out', data);
    const summary = data.summary
      ? Object.entries(data.summary)
          .slice(0, 8)
          .map(([key, value]) => {
            if (value && typeof value === 'object') {
              const parts = Object.entries(value)
                .filter(([, amount]) => Number(amount))
                .map(([head, amount]) => `${head} ${money(amount)}`)
                .join(', ');
              return `${esc(key)}: ${parts || 'nil'}`;
            }
            return `${esc(key)}: ${typeof value === 'number' ? money(value) : esc(value)}`;
          })
          .join(' · ')
      : '';
    setSummary(
      'prep-summary',
      `<span class="${result.ok && data.valid ? 'good' : 'bad'}">${result.ok && data.valid ? 'Prepared' : 'Needs attention'}</span> · ${esc(data.form ?? code)}${
        summary ? ` · ${summary}` : ''
      }${issues(data.warnings, 3, 'warn')}${issues(data.errors, 3, 'bad')}`,
      result.ok && data.valid ? '' : 'bad',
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

  async function runReconciliation() {
    let portal;
    try {
      portal = JSON.parse($('recon-2b').value);
    } catch (error) {
      setSummary('recon-summary', `<span class="bad">INVALID_JSON</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    const result = await post('/api/v1/recon/2b', {
      gstr2b: portal,
      purchaseRegisterCsv: $('recon-purchases').value,
      tolerance: 1,
    });
    if (!result.ok) {
      setSummary('recon-summary', errorBanner(result.data), 'bad');
      print('recon-out', result.data);
      return;
    }
    const data = result.data;
    const summary = data.summary ?? {};
    const bad = (summary.mismatched ?? 0) + (summary.missingIn2b ?? 0) + (summary.missingInBooks ?? 0);
    setSummary(
      'recon-summary',
      [
        `<span class="${bad ? 'warn' : 'good'}">${bad ? 'Review needed' : 'Invoices agree'}</span>`,
        `${summary.matched ?? 0} matched (${summary.matchedNormalized ?? 0} normalised)`,
        `${summary.mismatched ?? 0} mismatched`,
        `${summary.missingIn2b ?? 0} missing in 2B`,
        `${summary.missingInBooks ?? 0} missing in books`,
        `claimable ₹${money(summary.claimableItc)}`,
        `blocked ₹${money(summary.blockedItc)}`,
        `${summary.portalNotes ?? 0} note(s)`,
        issues([...(data.errors ?? []), ...(data.csvErrors ?? [])], 4),
      ].join(' · '),
      bad ? 'bad' : '',
    );
    print('recon-out', {
      summary,
      rows: data.rows,
      notes: data.notes,
      ims: data.ims,
      errors: [...(data.errors ?? []), ...(data.csvErrors ?? [])],
    });
  }

  async function runExtraction() {
    const result = await post('/api/v1/extract/invoice-text', { text: $('extract-text').value });
    if (!result.ok) {
      setSummary('extract-summary', errorBanner(result.data), 'bad');
      print('extract-out', result.data);
      return;
    }
    const data = result.data;
    const missing = data.missing?.length ? `missing: ${data.missing.join(', ')}` : 'all key fields found';
    setSummary(
      'extract-summary',
      [
        `<span class="${data.complete ? 'good' : 'warn'}">${esc(data.confidence ?? 'unknown')} confidence</span>`,
        missing,
        data.warnings?.length ? `${data.warnings.length} warning(s)` : 'no warnings',
        `<span class="hint">${esc(data.note ?? '')}</span>`,
        issues(data.warnings, 4, 'warn'),
      ].join(' · '),
      data.complete ? '' : 'bad',
    );
    print('extract-out', { fields: data.fields, gstinCandidates: data.gstinCandidates, missing: data.missing, warnings: data.warnings });
  }

  async function runExposure() {
    let returns;
    try {
      returns = JSON.parse($('exposure-returns').value);
    } catch (error) {
      setSummary('exposure-summary', `<span class="bad">INVALID_JSON</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    if (!Array.isArray(returns)) {
      setSummary('exposure-summary', '<span class="bad">RETURNS_REQUIRED</span> · the JSON must be an array of return periods', 'bad');
      return;
    }
    const result = await post('/api/v1/compliance/exposure', {
      asOf: $('exposure-asof').value || todayIso(),
      returns,
    });
    if (!result.ok) {
      setSummary('exposure-summary', errorBanner(result.data), 'bad');
      print('exposure-out', result.data);
      return;
    }
    const data = result.data;
    const totals = data.totals ?? {};
    setSummary(
      'exposure-summary',
      [
        `<span class="${totals.incomplete ? 'warn' : 'good'}">₹${money(totals.total)} known components</span>`,
        `late fee ₹${money(totals.lateFee)}`,
        `interest ₹${money(totals.interest)}`,
        totals.completeTotal !== totals.total ? `₹${money(totals.completeTotal)} across complete rows` : null,
        `${totals.overdue ?? 0} still overdue`,
        totals.incomplete ? `${totals.incomplete} row(s) need a missing fact` : 'every row complete',
        `<span class="hint">${esc(data.note ?? '')}</span>`,
      ].filter(Boolean).join(' · '),
      totals.incomplete ? 'bad' : '',
    );
    print('exposure-out', { totals, rows: data.rows, policy: data.policy, sources: data.sources, note: data.note });
  }

  async function runGstr1Import() {
    let document;
    try {
      document = JSON.parse($('gstr1-import').value);
    } catch (error) {
      setSummary('gstr1-import-summary', `<span class="bad">INVALID_JSON</span> · ${esc(error.message)}`, 'bad');
      return;
    }
    const result = await post('/api/v1/gstr1/import', { document });
    if (!result.ok) {
      setSummary('gstr1-import-summary', errorBanner(result.data), 'bad');
      print('gstr1-import-out', result.data);
      return;
    }
    const data = result.data;
    const totals = data.totals ?? {};
    setSummary(
      'gstr1-import-summary',
      [
        `<span class="good">${esc(data.period ?? data.fp)}</span>`,
        esc(data.gstin),
        `${totals.invoices ?? 0} invoice(s) and ${totals.b2csRows ?? 0} B2C(S) row(s)`,
        `taxable ₹${money(totals.taxable)}`,
        `tax ₹${money(totals.tax)}`,
        `outward ₹${money(totals.outwardValue)}`,
        data.notes?.credit?.tax > 0 ? `credit notes ₹${money(data.notes.credit.tax)}` : null,
        data.warnings?.length ? `${data.warnings.length} warning(s)` : 'no warnings',
        `<span class="hint">${esc(data.notesList?.find((note) => note.code === 'IMPORT_ONLY')?.message ?? '')}</span>`,
        issues(data.warnings, 3, 'warn'),
      ].filter(Boolean).join(' · '),
      data.warnings?.length ? '' : '',
    );
    print('gstr1-import-out', {
      gstin: data.gstin,
      fp: data.fp,
      sections: data.sections,
      amendments: data.amendments,
      totals: data.totals,
      warnings: data.warnings,
      notes: data.notesList,
    });
  }

  function fillDataSamples() {
    const sample2b = {
      data: {
        rtnprd: '072026',
        docdata: {
          b2b: [
            {
              ctin: '27AAGCB7383J1Z8',
              trdnm: 'Example Supplier Pvt Ltd',
              supfildt: '10-07-2026',
              inv: [
                {
                  inum: 'INV/2026-27/0001',
                  invdt: '10-07-2026',
                  val: 1180,
                  pos: '29',
                  rchrg: 'N',
                  itcavl: 'Y',
                  itms: [{ itm_det: { txval: 1000, iamt: 180 } }],
                },
                {
                  inum: 'INV/2026-27/0002',
                  invdt: '12-07-2026',
                  val: 590,
                  pos: '29',
                  rchrg: 'N',
                  itcavl: 'N',
                  itcreason: 'POS and supplier state differ from recipient state',
                  itms: [{ itm_det: { txval: 500, iamt: 90 } }],
                },
              ],
            },
          ],
          cdnr: [
            {
              ctin: '27AAGCB7383J1Z8',
              nt: [
                {
                  nt_num: 'CN/2026/1',
                  nt_dt: '15-07-2026',
                  typ: 'C',
                  val: 118,
                  itms: [{ itm_det: { txval: 100, iamt: 18 } }],
                },
              ],
            },
          ],
        },
      },
    };
    const samplePurchases = [
      'GSTIN of supplier,Supplier Invoice Number,Invoice Date,Taxable Value,Integrated Tax,Invoice Value,ITC Availability',
      '27AAGCB7383J1Z8,inv-2026-27-1,10-07-2026,1000,180,1180,Yes',
      '27AAGCB7383J1Z8,INV/2026-27/0003,12-07-2026,500,90,590,Yes',
    ].join('\n');
    $('gstr1-import').value = JSON.stringify(
      {
        gstin: '27AAGCB7383J1Z8',
        fp: '072026',
        version: 'GSTR1-1.1',
        hash: 'sample',
        gstr1: {
          b2b: [
            {
              ctin: '29AAACR5055K1Z3',
              inv: [
                {
                  inum: 'INV/2026-27/0100',
                  idt: '10-07-2026',
                  val: 1180,
                  pos: '29',
                  rchrg: 'N',
                  inv_typ: 'R',
                  itms: [{ num: 1, itm_det: { txval: 1000, rt: 18, iamt: 180, camt: 0, samt: 0, csamt: 0 } }],
                },
              ],
            },
          ],
          b2cs: [{ pos: '27', txval: 10000, rt: 18, iamt: 0, camt: 900, samt: 900, csamt: 0, sply_ty: 'INTRA' }],
          hsn: {
            data: [
              { num: 1, hsn_sc: '8471', uqc: 'NOS', qty: 2, txval: 11000, iamt: 180, camt: 900, samt: 900, csamt: 0 },
            ],
          },
          doc_issue: { doc_det: [{ docs: [{ num: 1, from: '1', to: '2', tot: 2, dec: 'N' }] }] },
        },
      },
      null,
      2,
    );
    $('recon-2b').value = JSON.stringify(sample2b, null, 2);
    $('recon-purchases').value = samplePurchases;
    $('exposure-asof').value = todayIso();
    $('exposure-returns').value = JSON.stringify(
      [
        {
          kind: 'GSTR3B',
          period: '102026',
          dueDate: '2026-11-20',
          filedAt: '2026-12-01',
          paidAt: '2026-12-01',
          cashPayable: { igst: 0, cgst: 5000, sgst: 5000, cess: 0 },
        },
        { kind: 'GSTR1', period: '102026', dueDate: '2026-11-11', filedAt: '2026-11-12', nilReturn: true },
        { kind: 'GSTR1', period: '112026', dueDate: '2026-12-11' },
      ],
      null,
      2,
    );
    $('extract-text').value = [
      'TAX INVOICE',
      'M/S Example Supplier Pvt Ltd',
      'GSTIN: 27AAGCB7383J1Z8',
      'Invoice No: INV/2026-27/0100',
      'Invoice Date: 10/07/2026',
      'Buyer: Example Buyer Trading Pvt Ltd',
      'GSTIN: 29AAACR5055K1Z3',
      'Taxable Value 1,000.00',
      'CGST @ 9% 90.00',
      'SGST @ 9% 90.00',
      'Grand Total 1,180.00',
    ].join('\n');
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
    if (name === 'forms') loadForms();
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

    $('forms-search').addEventListener('input', () => renderForms());
    $('prep-form').addEventListener('change', fillPrepSample);
    $('prep-run').addEventListener('click', () => { runPrepare(); });
    $('prep-download').addEventListener('click', () => {
      if (lastPrepared) download(`${lastPrepared.form ?? 'gst-form'}-preparation.json`, lastPrepared);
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
    $('recon-run').addEventListener('click', () => { runReconciliation(); });
    $('extract-run').addEventListener('click', () => { runExtraction(); });
    $('gstr1-import-run').addEventListener('click', () => { runGstr1Import(); });
    $('exposure-run').addEventListener('click', () => { runExposure(); });
    $('data-export-json').addEventListener('click', () => {
      download('gst-forge-workspace.json', {
        version: 1,
        exportedAt: new Date().toISOString(),
        invoices: loadWorkspace(),
        clients: loadClients(),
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
    fillDataSamples();

    renderOverview();
    renderClients();
    bindClientEvents();
    loadStates();
    checkHealth();
    switchView('overview');
  }

  init();
})();
