/*
 * Admin read path for welcome delivery history (require-adobe-auth, Admin UI only).
 *
 * Accepts only a customer entity id (positive integer), an optional page size and an optional
 * opaque cursor. The customer_key and the DB filter are derived server-side from those validated
 * scalars; caller-supplied filter objects are never passed to the store. Returns only attempt
 * metadata, never names, emails, raw payloads or upstream bodies.
 */
import {
  DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, customerKey, decodeCursor, listAttempts, openHistoryCollection, parseEntityId,
} from '../../../commerce-extensibility-1/lib/delivery-history.js';

const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const respond = (statusCode, body) => ({ statusCode, headers, body });
const ALLOWED_PARAMS = new Set(['customer_id', 'limit', 'cursor']);

function parseLimit(value) {
  if (value === undefined || value === '') return DEFAULT_PAGE_SIZE;
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^[1-9][0-9]{0,2}$/.test(text)) return null;
  const limit = Number(text);
  return limit <= MAX_PAGE_SIZE ? limit : null;
}

/** Validates the request; returns { error } or { entityId, limit, cursor }. */
export function validateRequest(params) {
  const method = typeof params?.__ow_method === 'string' ? params.__ow_method.toLowerCase() : 'get';
  if (method !== 'get') return { status: 405, error: 'method_not_allowed' };
  const callerKeys = Object.keys(params ?? {}).filter((k) => !k.startsWith('__') && !/^[A-Z][A-Z0-9_]*$/.test(k));
  if (callerKeys.some((k) => !ALLOWED_PARAMS.has(k))) return { status: 400, error: 'unexpected_parameter' };
  const entityId = parseEntityId(params?.customer_id);
  if (!entityId) return { status: 400, error: 'invalid_customer_id' };
  const limit = parseLimit(params?.limit);
  if (limit === null) return { status: 400, error: 'invalid_limit' };
  let cursor = null;
  if (params?.cursor !== undefined && params.cursor !== '') {
    cursor = decodeCursor(params.cursor);
    if (!cursor) return { status: 400, error: 'invalid_cursor' };
  }
  return { entityId, limit, cursor };
}

/**
 * @param {object} params web action inputs
 * @param {object} [deps] test seams: { openHistory }
 */
export async function main(params, deps = {}) {
  const openHistory = deps.openHistory ?? openHistoryCollection;
  const request = validateRequest(params);
  if (request.error) return respond(request.status, { error: request.error });

  let customer_key;
  try {
    customer_key = customerKey(params, request.entityId);
  } catch (error) {
    console.error(JSON.stringify({ operation: 'delivery_history_keys', errorType: error?.name || 'Error' }));
    return respond(500, { error: 'history_not_configured' });
  }

  let history;
  try {
    history = await openHistory(params);
    const page = await listAttempts(history.collection, { customer_key, limit: request.limit, cursor: request.cursor });
    return respond(200, {
      status: page.items.length > 0 ? 'ok' : 'no_attempts',
      items: page.items,
      next_cursor: page.next_cursor,
      limit: request.limit,
    });
  } catch (error) {
    // A read failure is an explicit error, never an empty history.
    console.error(JSON.stringify({ operation: 'delivery_history_read', errorType: error?.name || 'Error' }));
    return respond(503, { error: 'history_unavailable' });
  } finally {
    await history?.close?.().catch(() => {});
  }
}
