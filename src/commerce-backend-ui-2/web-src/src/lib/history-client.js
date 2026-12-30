/*
 * Browser client for the welcome-history/delivery-history action.
 * Sends the Admin user's IMS token and org; sends only the selected customer id, page size and
 * the opaque cursor the action returned.
 */
export const PAGE_SIZE = 20;
const KNOWN_ERRORS = new Set([
  'invalid_customer_id', 'invalid_limit', 'invalid_cursor', 'unexpected_parameter', 'method_not_allowed',
  'history_not_configured', 'history_unavailable',
]);

/** @param {Record<string, string>} urls action URLs injected by `aio app build` (config.json) */
export function resolveHistoryUrl(urls) {
  const url = urls?.['welcome-history/delivery-history'] ?? urls?.['delivery-history'];
  if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('history_action_missing');
  return url;
}

/**
 * Admin UI mass-action selection must be exactly one numeric customer id.
 * @param {unknown} selectedIds
 * @returns {string | null}
 */
export function selectedCustomerId(selectedIds) {
  if (!Array.isArray(selectedIds) || selectedIds.length !== 1) return null;
  const id = String(selectedIds[0]);
  return /^[1-9][0-9]{0,9}$/.test(id) ? id : null;
}

/**
 * @param {{ actionUrl: string, imsToken: string, imsOrgId: string, customerId: string,
 *   cursor?: string | null, fetchImpl?: (url: string, init: RequestInit) => Promise<{ ok: boolean, status: number, json: () => Promise<any> }> }} options
 * @returns {Promise<{ status: 'ok' | 'no_attempts', items: Array<Record<string, string | null>>, next_cursor: string | null }>}
 */
export async function fetchHistoryPage({ actionUrl, imsToken, imsOrgId, customerId, cursor = null, fetchImpl = fetch }) {
  if (!selectedCustomerId([customerId])) throw new Error('invalid_customer_id');
  if (!imsToken || !imsOrgId) throw new Error('missing_ims_context');
  const url = new URL(actionUrl);
  url.searchParams.set('customer_id', customerId);
  url.searchParams.set('limit', String(PAGE_SIZE));
  if (cursor) url.searchParams.set('cursor', cursor);

  const response = await fetchImpl(url.href, {
    method: 'GET',
    headers: { authorization: `Bearer ${imsToken}`, 'x-gw-ims-org-id': imsOrgId },
  });
  /** @type {any} */
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const code = typeof body?.error === 'string' && KNOWN_ERRORS.has(body.error) ? body.error : `http_${response.status}`;
    throw new Error(code);
  }
  if (!body || (body.status !== 'ok' && body.status !== 'no_attempts') || !Array.isArray(body.items)) {
    throw new Error('invalid_history_response');
  }
  return { status: body.status, items: body.items, next_cursor: typeof body.next_cursor === 'string' ? body.next_cursor : null };
}
