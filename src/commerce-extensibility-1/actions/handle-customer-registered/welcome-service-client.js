export const DEFAULT_CAPTURE_URL = 'https://aisenseapi.com/services/v1/webhook_capture';

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('invalid_service_url');
  }
  return url.href;
}

/** Bounded failure category; never derived from an upstream body. */
export function failureCategory(phase, error) {
  if (phase === 'resolve_capture_url') return 'configuration';
  if (phase === 'read_capture_response') return 'invalid_response';
  if (typeof error?.status === 'number') return 'rejected';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  return 'network';
}

function serviceError(phase, error) {
  const failure = new Error('welcome_service_error');
  failure.category = failureCategory(phase, error);
  return failure;
}

function reportFailure(logger, phase, error) {
  const status = typeof error?.status === 'number' ? error.status : undefined;
  logger.error(JSON.stringify({ operation: phase, status, errorType: error?.name || 'Error' }));
}

async function post(fetchImpl, url, options, phase, logger) {
  try {
    const response = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(10000), ...options });
    if (!response.ok) {
      const error = new Error('service_http_error');
      error.status = response.status;
      throw error;
    }
    return response;
  } catch (error) {
    reportFailure(logger, phase, error);
    throw serviceError(phase, error);
  }
}

/** Post a welcome capture without persisting or retrying an event delivery. */
export async function notifyWelcome(email, created_at, configuredUrl, fetchImpl = fetch, logger = console) {
  let baseUrl;
  try {
    baseUrl = httpsUrl(configuredUrl?.trim() || DEFAULT_CAPTURE_URL);
  } catch (error) {
    reportFailure(logger, 'resolve_capture_url', error);
    throw serviceError('resolve_capture_url', error);
  }

  const session = await post(fetchImpl, baseUrl, {}, 'create_capture', logger);
  let capture_id;
  let updateUrl;
  try {
    ({ capture_id, update_url: updateUrl } = await session.json());
    if ((typeof capture_id !== 'string' && typeof capture_id !== 'number') || !String(capture_id) || typeof updateUrl !== 'string') {
      throw new Error('invalid_capture_response');
    }
    updateUrl = httpsUrl(updateUrl);
  } catch (error) {
    reportFailure(logger, 'read_capture_response', error);
    throw serviceError('read_capture_response', error);
  }

  await post(fetchImpl, updateUrl, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, created_at }),
  }, 'update_capture', logger);
  return String(capture_id);
}
