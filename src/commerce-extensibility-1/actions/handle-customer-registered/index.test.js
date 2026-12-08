import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from './index.js';

const value = { email: 'new@example.com', created_at: '2026-12-08 18:40:00', updated_at: '2026-12-08 18:40:00' };

test('returns the capture id for a newly saved customer', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1
      ? { ok: true, json: async () => ({ capture_id: 'cap-42', update_url: 'https://aisenseapi.com/update/42' }) }
      : { ok: true };
  });
  const result = await main({ data: { value } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { capture_id: 'cap-42' });
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].options.body), { email: value.email, created_at: value.created_at });
});

test('skips later customer saves without network calls', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  const result = await main({ data: { value: { ...value, updated_at: '2026-12-09 18:40:00' } } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { skipped: true });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('rejects missing or invalid event fields before calling service', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  for (const bad of [undefined, {}, { ...value, email: '' }, { ...value, created_at: '' }, { ...value, updated_at: '' }]) {
    const result = await main({ data: { value: bad } });
    assert.equal(result.statusCode, 400);
    assert.deepEqual(result.body, { error: 'invalid_event' });
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('returns sanitized gateway failure when capture service fails', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503 }));
  const result = await main({ data: { value } });
  assert.equal(result.statusCode, 502);
  assert.deepEqual(result.body, { error: 'welcome_service_error' });
  assert.ok(!JSON.stringify(result).includes(value.email));
});
