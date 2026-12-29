/*
 * Custom installation step: creates the `welcome-delivery-history` collection and its indexes
 * (unique attempt_id; customer_key + event_time desc). Idempotent, so reinstalls are safe.
 * Uninstall leaves the collection in place: delivery history is append-only.
 */
import { defineCustomInstallationStep } from '@adobe/aio-commerce-lib-app/management';
import { ensureHistoryStorage, openHistoryCollection } from '../src/commerce-extensibility-1/lib/delivery-history.js';

/** @param {{ params: Record<string, unknown>, logger: { info: (m: string) => void } }} context */
export async function setupDeliveryHistory(context, open = openHistoryCollection) {
  const { client, close } = await open(context.params);
  try {
    const indexes = await ensureHistoryStorage(client);
    context.logger.info(`welcome-delivery-history ready (indexes: ${indexes.join(', ')})`);
    return { status: 'success', indexes };
  } finally {
    await close();
  }
}

export default defineCustomInstallationStep({
  install: (_config, context) => setupDeliveryHistory(context),
});
