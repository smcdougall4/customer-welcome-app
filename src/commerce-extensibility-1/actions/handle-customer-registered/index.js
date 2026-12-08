import { notifyWelcome } from './welcome-service-client.js';

const jsonHeaders = { 'content-type': 'application/json' };

export async function main(params) {
  try {
    const value = params?.data?.value;
    const { email, created_at, updated_at } = value && typeof value === 'object' ? value : {};
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof created_at !== 'string' || !created_at.trim() ||
        typeof updated_at !== 'string' || !updated_at.trim()) {
      return { statusCode: 400, headers: jsonHeaders, body: { error: 'invalid_event' } };
    }
    if (created_at !== updated_at) {
      return { statusCode: 200, headers: jsonHeaders, body: { skipped: true } };
    }
    const capture_id = await notifyWelcome(email, created_at, params.AISENSE_WEBHOOK_CAPTURE_URL);
    return { statusCode: 200, headers: jsonHeaders, body: { capture_id } };
  } catch (error) {
    console.error(JSON.stringify({ operation: 'handle_customer_registered', errorType: error?.name || 'Error' }));
    return { statusCode: 502, headers: jsonHeaders, body: { error: 'welcome_service_error' } };
  }
}
