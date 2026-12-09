import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockNic } from '../src/providers/mock/nic-mock.js';
import { GstnClient } from '../src/providers/gstn.js';
import { GstApiError } from '../src/providers/http.js';
import { generateGstin } from '../src/domain/gstin.js';

const GSTIN = generateGstin('27', 'AAGCB7383J');

function clientFor(url) {
  return new GstnClient({
    baseUrl: url,
    credentials: { clientId: 'test-client', clientSecret: 'test-secret' },
    retries: 0,
  });
}

test('GSP session creates, downloads, uploads and closes through the mock', async (t) => {
  const mock = await startMockNic();
  t.after(() => mock.close());
  const client = clientFor(mock.url);

  const session = await client.createSession(GSTIN);
  assert.equal(session.gstin, GSTIN);
  assert.equal(client.connected, true);

  const before = await client.download({ returnType: 'GSTR1', period: '072026' });
  assert.equal(before.status, 'NOT_DOWNLOADED');
  assert.equal(before.document, null);

  const receipt = await client.upload({
    returnType: 'GSTR1',
    period: '072026',
    document: { gstin: GSTIN, fp: '072026', b2b: [] },
  });
  assert.equal(receipt.status, 'RECEIVED');
  assert.ok(receipt.ackNo);

  const after = await client.download({ returnType: 'GSTR1', period: '072026' });
  assert.equal(after.status, 'FILED_DRAFT');
  assert.equal(after.document.fp, '072026');

  const closed = await client.closeSession();
  assert.equal(closed.closed, true);
  assert.equal(client.connected, false);
  await assert.rejects(
    () => client.download({ returnType: 'GSTR1', period: '072026' }),
    (error) => error instanceof GstApiError && error.code === 'GSP_SESSION_REQUIRED',
  );
});

test('GSP session rejects an invalid GSTIN before calling the provider', async (t) => {
  const mock = await startMockNic();
  t.after(() => mock.close());
  const client = clientFor(mock.url);
  await assert.rejects(
    () => client.createSession('27AAGCB7383J1Z9'),
    (error) => error instanceof GstApiError && error.code === 'GSTIN',
  );
});

test('GSP client rejects unsupported return types and bad periods', async (t) => {
  const mock = await startMockNic();
  t.after(() => mock.close());
  const client = clientFor(mock.url);
  await client.createSession(GSTIN);
  await assert.rejects(
    () => client.download({ returnType: 'GSTR99', period: '072026' }),
    (error) => error.code === 'RETURN_TYPE',
  );
  await assert.rejects(
    () => client.download({ returnType: 'GSTR1', period: '2026-07' }),
    (error) => error.code === 'PERIOD',
  );
});
