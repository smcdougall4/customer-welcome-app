import { notifyWelcome } from './welcome-service-client.js';
import {
  attemptId, claimAttempt, customerKey, markDelivered, markFailed, openHistoryCollection, parseEntityId, parseEventTime,
} from '../../lib/delivery-history.js';

const jsonHeaders = { 'content-type': 'application/json' };
const respond = (statusCode, body) => ({ statusCode, headers: jsonHeaders, body });

function logFailure(operation, error) {
  const code = typeof error?.code === 'string' || typeof error?.code === 'number' ? String(error.code) : undefined;
  console.error(JSON.stringify({ operation, errorType: error?.name || 'Error', code }));
}

/**
 * @param {object} params action inputs (I/O Events delivery)
 * @param {object} [deps] test seams: { openHistory, notify, now }
 */
export async function main(params, deps = {}) {
  const openHistory = deps.openHistory ?? openHistoryCollection;
  const notify = deps.notify ?? notifyWelcome;
  const now = deps.now ?? (() => new Date());

  const value = params?.data?.value;
  const { entity_id, email, created_at, updated_at } = value && typeof value === 'object' ? value : {};
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof created_at !== 'string' || !created_at.trim() ||
      typeof updated_at !== 'string' || !updated_at.trim()) {
    return respond(400, { error: 'invalid_event' });
  }
  if (created_at !== updated_at) {
    return respond(200, { skipped: true });
  }
  const entityId = parseEntityId(entity_id);
  const eventTime = parseEventTime(created_at);
  if (!entityId || !eventTime) {
    return respond(400, { error: 'invalid_event' });
  }

  let attempt_id;
  let customer_key;
  try {
    attempt_id = attemptId(params, entityId, created_at);
    customer_key = customerKey(params, entityId);
  } catch (error) {
    logFailure('history_keys', error);
    return respond(500, { error: 'history_not_configured' });
  }

  // Fail closed: without the history store there is no dedupe, so nothing is sent.
  let history;
  let claim;
  try {
    history = await openHistory(params);
    claim = await claimAttempt(history.collection, { attempt_id, customer_key, event_time: eventTime });
  } catch (error) {
    logFailure('history_claim', error);
    await history?.close?.().catch(() => {});
    return respond(503, { error: 'history_unavailable' });
  }

  try {
    if (claim.state === 'delivered') {
      return respond(200, { capture_id: claim.capture_id });
    }
    if (claim.state === 'in_progress') {
      return respond(409, { error: 'attempt_in_progress' });
    }

    let capture_id;
    try {
      capture_id = await notify(email, created_at, params.AISENSE_WEBHOOK_CAPTURE_URL);
    } catch (error) {
      console.error(JSON.stringify({ operation: 'handle_customer_registered', errorType: error?.name || 'Error', category: error?.category }));
      try {
        await markFailed(history.collection, attempt_id, error?.category, now());
      } catch (dbError) {
        logFailure('history_mark_failed', dbError);
      }
      return respond(502, { error: 'welcome_service_error' });
    }

    try {
      await markDelivered(history.collection, attempt_id, capture_id, now());
    } catch (dbError) {
      // The welcome was sent; the attempt stays `received`, so a redelivery does not resend.
      logFailure('history_mark_delivered', dbError);
    }
    return respond(200, { capture_id });
  } finally {
    await history.close?.().catch(() => {});
  }
}
