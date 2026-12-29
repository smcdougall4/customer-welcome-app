import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchHistoryPage, resolveHistoryUrl, selectedCustomerId } from '../src/commerce-backend-ui-2/web-src/src/lib/history-client.js';

const actionUrl = 'https://ns.adobeioruntime.net/api/v1/web/welcome-history/delivery-history';
const ims = { imsToken: 'fixture-token', imsOrgId: 'FIXTUREORG@AdobeOrg' };

test('resolves the injected action URL and rejects anything else', () => {
  assert.equal(resolveHistoryUrl({ 'welcome-history/delivery-history': actionUrl }), actionUrl);
  assert.throws(() => resolveHistoryUrl({}), /history_action_missing/);
  assert.throws(() => resolveHistoryUrl({ 'welcome-history/delivery-history': 'http://insecure' }), /history_action_missing/);
});

test('mass-action selection must be exactly one numeric customer id', () => {
  assert.equal(selectedCustomerId(['42']), '42');
  for (const bad of [[], ['1', '2'], ['abc'], ['0'], null]) assert.equal(selectedCustomerId(bad), null);
});

test('sends IMS token and org headers, and only id, limit and cursor', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ status: 'no_attempts', items: [], next_cursor: null }) };
  };
  const page = await fetchHistoryPage({ actionUrl, ...ims, customerId: '42', cursor: 'abc_-', fetchImpl });
  assert.deepEqual(page, { status: 'no_attempts', items: [], next_cursor: null });
  const url = new URL(calls[0].url);
  assert.deepEqual([...url.searchParams.keys()].sort(), ['cursor', 'customer_id', 'limit']);
  assert.equal(url.searchParams.get('customer_id'), '42');
  assert.equal(calls[0].options.headers.authorization, 'Bearer fixture-token');
  assert.equal(calls[0].options.headers['x-gw-ims-org-id'], 'FIXTUREORG@AdobeOrg');
});

test('errors are explicit and bounded, never an empty history', async () => {
  const respond = (status, body) => async () => ({ ok: status < 300, status, json: async () => body });
  await assert.rejects(fetchHistoryPage({ actionUrl, ...ims, customerId: '42', fetchImpl: respond(503, { error: 'history_unavailable' }) }), /history_unavailable/);
  await assert.rejects(fetchHistoryPage({ actionUrl, ...ims, customerId: '42', fetchImpl: respond(401, { error: 'Bearer leaked detail' }) }), /^Error: http_401$/);
  await assert.rejects(fetchHistoryPage({ actionUrl, ...ims, customerId: '42', fetchImpl: respond(200, { items: 'nope' }) }), /invalid_history_response/);
  await assert.rejects(fetchHistoryPage({ actionUrl, ...ims, customerId: 'x', fetchImpl: respond(200, {}) }), /invalid_customer_id/);
  await assert.rejects(fetchHistoryPage({ actionUrl, imsToken: '', imsOrgId: '', customerId: '42', fetchImpl: respond(200, {}) }), /missing_ims_context/);
});
