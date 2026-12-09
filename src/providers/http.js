/**
 * Minimal JSON HTTP client with timeouts, bounded retries and typed errors.
 * Used by the NIC adapters; no credentials are ever logged.
 */

export class GstApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, body?: unknown, retryable?: boolean, cause?: unknown }} [details]
   */
  constructor(message, details = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'GstApiError';
    this.status = details.status ?? 0;
    this.code = details.code ?? 'HTTP_ERROR';
    this.body = details.body;
    this.retryable = details.retryable ?? false;
  }
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {string} url
 * @param {{
 *   method?: string,
 *   headers?: Record<string, string>,
 *   body?: unknown,
 *   timeoutMs?: number,
 *   retries?: number,
 *   retryDelayMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export async function requestJson(url, options = {}) {
  const method = options.method ?? 'GET';
  const retries = options.retries ?? 2;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const retryDelayMs = options.retryDelayMs ?? 300;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...options.headers,
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = new GstApiError(`request to ${sanitizeUrl(url)} failed`, {
        code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK',
        retryable: true,
        cause: error,
      });
      if (attempt < retries) {
        await sleep(retryDelayMs * 2 ** attempt);
        continue;
      }
      throw lastError;
    }

    const text = await response.text();
    let body = text;
    if (text !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        // Non-JSON error pages are kept as text.
      }
    }

    if (response.ok) {
      return { status: response.status, headers: response.headers, body };
    }

    const retryable = RETRY_STATUS.has(response.status);
    const error = new GstApiError(`HTTP ${response.status} from ${sanitizeUrl(url)}`, {
      status: response.status,
      code: body?.error?.code ?? body?.errorCode ?? `HTTP_${response.status}`,
      body,
      retryable,
    });
    if (retryable && attempt < retries) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : retryDelayMs * 2 ** attempt;
      lastError = error;
      await sleep(delay);
      continue;
    }
    throw error;
  }
  throw lastError;
}

/** Strip query strings and userinfo so credentials never appear in errors. */
function sanitizeUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(url);
  }
}
