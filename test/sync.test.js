import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMockNic } from '../src/providers/mock/nic-mock.js';
import { GstnClient } from '../src/providers/gstn.js';
import { generateGstin } from '../src/domain/gstin.js';
import { periodRange, syncReturns } from '../src/documents/sync.js';
import { createFileArchive } from '../src/storage/archive.js';

const GSTIN = generateGstin('27', 'AAGCB7383J');

async function withMock(t) {
  const mock = await startMockNic();
  t.after(() => mock.close());
  return new GstnClient({
    baseUrl: mock.url,
    credentials: { clientId: 'test-client', clientSecret: 'test-secret' },
    retries: 0,
  });
}

test('periodRange expands MMYYYY inclusively and rejects bad ranges', () => {
  assert.deepEqual(periodRange('062026', '082026'), ['062026', '072026', '082026']);
  assert.deepEqual(periodRange('122025', '022026'), ['122025', '012026', '022026']);
  assert.throws(() => periodRange('082026', '072026'), (error) => error.code === 'PERIOD_RANGE');
  assert.throws(() => periodRange('062019', '092026'), (error) => error.code === 'PERIOD_RANGE');
  assert.throws(() => periodRange('2026-07', '082026'), (error) => error.code === 'PERIOD');
});

test('syncReturns downloads every period, archives documents and skips empties', async (t) => {
  const client = await withMock(t);
  const root = await mkdtemp(join(tmpdir(), 'gst-archive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = createFileArchive({ root });

  await client.createSession(GSTIN);
  await client.upload({ returnType: 'GSTR1', period: '072026', document: { gstin: GSTIN, fp: '072026', b2b: [] } });

  const result = await syncReturns({
    client,
    gstin: GSTIN,
    returnTypes: ['GSTR1'],
    from: '062026',
    to: '072026',
    archive,
  });

  assert.equal(result.ok, true);
  assert.equal(result.summary.requested, 2);
  assert.equal(result.summary.downloaded, 1);
  assert.equal(result.summary.empty, 1);
  assert.equal(result.summary.failed, 0);
  assert.equal(result.summary.archived, 1);

  const entries = await archive.list({ gstin: GSTIN });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].returnType, 'GSTR1');
  assert.equal(entries[0].period, '072026');

  const stored = await archive.read({ gstin: GSTIN, returnType: 'GSTR1', period: '072026' });
  assert.equal(stored.document.fp, '072026');

  const missing = await archive.read({ gstin: GSTIN, returnType: 'GSTR1', period: '062026' });
  assert.equal(missing, null);
});

test('syncReturns uploads a prepared draft and verifies it', async (t) => {
  const client = await withMock(t);
  const document = { gstin: GSTIN, fp: '082026', b2b: [] };

  const result = await syncReturns({
    client,
    gstin: GSTIN,
    returnTypes: ['GSTR3B'],
    from: '082026',
    to: '082026',
    drafts: [{ returnType: 'GSTR3B', period: '082026', document }],
  });

  assert.equal(result.ok, true);
  assert.equal(result.summary.uploaded, 1);
  const item = result.items[0];
  assert.equal(item.status, 'UPLOADED');
  assert.equal(item.verified, true);
  assert.ok(item.upload.ackNo);
});

test('sync re-opens a stale provider session once and retries', async () => {
  let downloads = 0;
  let sessions = 0;
  const client = {
    connected: true,
    session: { gstin: GSTIN },
    async createSession(gstin) {
      sessions += 1;
      this.session = { gstin };
      this.connected = true;
      return { gstin };
    },
    async closeSession() {
      this.connected = false;
      return { closed: true };
    },
    async download() {
      downloads += 1;
      if (downloads === 1) {
        const error = new Error('provider forgot the session');
        error.code = 'GSP_SESSION_REQUIRED';
        throw error;
      }
      return { status: 'OK', document: { fp: '072026' } };
    },
    async upload() {
      throw new Error('not used');
    },
  };

  const result = await syncReturns({
    client,
    gstin: GSTIN,
    returnTypes: ['GSTR1'],
    from: '072026',
    to: '072026',
  });

  assert.equal(result.ok, true);
  assert.equal(result.sessionLost, false);
  assert.equal(result.summary.downloaded, 1);
  assert.equal(downloads, 2);
  assert.equal(sessions, 1);
});

test('syncReturns refuses a GSTIN that does not match the open session', async (t) => {
  const client = await withMock(t);
  await client.createSession(GSTIN);
  await assert.rejects(
    () =>
      syncReturns({
        client,
        gstin: generateGstin('29', 'AAACR5055K'),
        from: '072026',
        to: '072026',
      }),
    (error) => error.code === 'GSP_SESSION_GSTIN',
  );
});

test('the file archive rejects path-breaking keys', async () => {
  const archive = createFileArchive({ root: join(tmpdir(), 'gst-archive-guard') });
  await assert.rejects(() => archive.read({ gstin: '../../etc', returnType: 'GSTR1', period: '072026' }), TypeError);
  await assert.rejects(() => archive.read({ gstin: GSTIN, returnType: '../x', period: '072026' }), TypeError);
  await assert.rejects(() => archive.read({ gstin: GSTIN, returnType: 'GSTR1', period: '../x' }), TypeError);
});
