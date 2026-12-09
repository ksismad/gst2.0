/**
 * Automated return sync through a licensed GSP session.
 *
 * This is the difference between "download a JSON by hand" and a real sync:
 * given a session and a period range, it walks every requested return and
 * period, downloads the provider's document, verifies any prepared draft,
 * and writes the result to the local archive. Failures are captured per item
 * so one bad period does not abort the rest.
 *
 * It does not log in to gst.gov.in and does not solve a CAPTCHA. The session
 * belongs to a licensed provider that the taxpayer has authorised.
 */

import { validateGstin } from '../domain/gstin.js';
import { GstApiError } from '../providers/http.js';

const MONTHS = 36;

function parsePeriod(period) {
  const text = String(period ?? '');
  if (!/^\d{6}$/.test(text)) throw new GstApiError('period must be MMYYYY', { code: 'PERIOD' });
  const month = Number(text.slice(0, 2));
  const year = Number(text.slice(2));
  if (month < 1 || month > 12 || year < 2000) {
    throw new GstApiError(`invalid period ${text}`, { code: 'PERIOD' });
  }
  return { month, year, index: year * 12 + (month - 1) };
}

/** @param {string} period */
export function formatPeriod(period) {
  const { month, year } = parsePeriod(period);
  return `${String(month).padStart(2, '0')}${year}`;
}

/**
 * Inclusive list of MMYYYY periods, oldest first. Bounded because a sync is a
 * provider call per period and an unbounded range is almost always a typo.
 *
 * @param {string} from
 * @param {string} to
 * @param {{ max?: number }} [options]
 */
export function periodRange(from, to, options = {}) {
  const max = options.max ?? MONTHS;
  const start = parsePeriod(from);
  const end = parsePeriod(to);
  if (end.index < start.index) {
    throw new GstApiError('from period must not be after to period', { code: 'PERIOD_RANGE' });
  }
  const count = end.index - start.index + 1;
  if (count > max) {
    throw new GstApiError(`period range covers ${count} months; the limit is ${max}`, { code: 'PERIOD_RANGE' });
  }
  const periods = [];
  for (let index = start.index; index <= end.index; index += 1) {
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    periods.push(`${String(month).padStart(2, '0')}${year}`);
  }
  return periods;
}

function sameType(a, b) {
  return String(a ?? '').toUpperCase() === String(b ?? '').toUpperCase();
}

function draftFor(drafts, returnType, period) {
  return drafts.find((draft) => sameType(draft.returnType, returnType) && String(draft.period) === String(period)) ?? null;
}

/**
 * @param {{
 *   client: { connected: boolean, session: any, createSession: Function, download: Function, upload: Function },
 *   gstin: string,
 *   returnTypes?: string[],
 *   from: string,
 *   to: string,
 *   archive?: { write: Function },
 *   drafts?: Array<{ returnType: string, period: string, document: unknown }>,
 *   verifyUploads?: boolean,
 *   maxPeriods?: number,
 * }} input
 */
export async function syncReturns(input) {
  const check = validateGstin(input.gstin);
  if (!check.valid) throw new GstApiError('cannot sync an invalid GSTIN', { code: 'GSTIN', body: check.errors });
  const gstin = check.gstin;

  const returnTypes = [...new Set((input.returnTypes ?? ['GSTR1', 'GSTR3B']).map((type) => String(type).toUpperCase()))];
  if (returnTypes.length === 0) throw new GstApiError('at least one return type is required', { code: 'RETURN_TYPE' });

  const periods = periodRange(input.from, input.to, { max: input.maxPeriods });
  const drafts = Array.isArray(input.drafts) ? input.drafts : [];
  const verifyUploads = input.verifyUploads !== false;

  const client = input.client;
  if (!client.connected) await client.createSession(gstin);
  else if (client.session?.gstin !== gstin) {
    throw new GstApiError('the active session belongs to a different GSTIN', { code: 'GSP_SESSION_GSTIN' });
  }

  // A provider can invalidate a session before its local expiry (restart,
  // revocation, restart of the mock). Re-open once and retry the call.
  const withSession = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      if (error?.code !== 'GSP_SESSION_REQUIRED' && error?.code !== 'AUTHENTICATION_ERROR') throw error;
      if (client.connected) await client.closeSession();
      await client.createSession(gstin);
      return fn();
    }
  };

  const items = [];
  let sessionLost = false;

  outer: for (const returnType of returnTypes) {
    for (const period of periods) {
      const item = { returnType, period, status: 'PENDING' };
      try {
        const result = await withSession(() => client.download({ returnType, period }));
        item.hadDocument = Boolean(result?.document);
        item.status = item.hadDocument ? 'DOWNLOADED' : 'EMPTY';
        item.providerStatus = result?.status ?? null;
        item.document = result?.document ?? null;
        if (item.hadDocument && input.archive) {
          await input.archive.write({ gstin, returnType, period }, result);
          item.archived = true;
        }

        const draft = draftFor(drafts, returnType, period);
        if (draft) {
          const receipt = await withSession(() => client.upload({ returnType, period, document: draft.document }));
          item.upload = { status: receipt?.status ?? 'RECEIVED', ackNo: receipt?.ackNo ?? null, ackDate: receipt?.ackDate ?? null };
          if (verifyUploads) {
            const confirmed = await withSession(() => client.download({ returnType, period }));
            item.verified = Boolean(confirmed?.document);
            item.status = item.verified ? 'UPLOADED' : 'UPLOAD_UNVERIFIED';
            if (confirmed?.document && input.archive) {
              await input.archive.write({ gstin, returnType, period }, confirmed);
              item.archived = true;
            }
          } else {
            item.status = 'UPLOADED';
          }
        }
      } catch (error) {
        item.status = 'FAILED';
        item.error = { code: error?.code ?? 'SYNC_ERROR', message: error?.message ?? String(error) };
        items.push(item);
        if (error?.code === 'GSP_SESSION_REQUIRED' || error?.code === 'AUTHENTICATION_ERROR') {
          sessionLost = true;
          break outer;
        }
        continue;
      }
      items.push(item);
    }
  }

  const failed = items.filter((item) => item.status === 'FAILED').length;
  const downloaded = items.filter((item) => item.hadDocument || item.verified).length;
  const empty = items.filter((item) => item.status === 'EMPTY').length;
  const uploaded = items.filter((item) => item.upload).length;
  const archived = items.filter((item) => item.archived).length;

  return {
    ok: failed === 0,
    gstin,
    returnTypes,
    from: formatPeriod(input.from),
    to: formatPeriod(input.to),
    periods,
    sessionLost,
    items,
    summary: {
      requested: returnTypes.length * periods.length,
      attempted: items.length,
      downloaded,
      empty,
      uploaded,
      failed,
      archived,
    },
    note: 'A sync copies what the provider returns. Filing status and legal validity remain the provider/portal record.',
  };
}
