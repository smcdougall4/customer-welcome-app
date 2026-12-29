import test from 'node:test';
import assert from 'node:assert/strict';
import { main, validateRequest } from './index.js';
import { customerKey, decodeCursor, MAX_PAGE_SIZE } from '../../../commerce-extensibility-1/lib/delivery-history.js';
import { createFakeCollection, fakeOpener, TEST_HMAC_KEY } from '../../../../test/fake-history.js';

const base = { WELCOME_HISTORY_HMAC_KEY: TEST_HMAC_KEY, __ow_method: 'get', __ow_headers: { authorization: 'Bearer redacted' } };

async function seeded(entityId, count) {
  const collection = createFakeCollection();
  const key = customerKey(base, entityId);
  for (let i = 0; i < count; i += 1) {
    await collection.insertOne({
      attempt_id: i.toString(16).padStart(64, 'a'), customer_key: key, status: i % 3 === 0 ? 'failed' : 'delivered',
      ...(i % 3 === 0 ? { error_category: 'timeout' } : { capture_id: `cap-${i}` }),
      event_time: new Date(Date.UTC(2026, 11, 1, 0, i)), completed_at: new Date(Date.UTC(2026, 11, 1, 0, i, 5)),
    });
  }
  return collection;
}

test('Admin request validation: only a positive integer customer id, bounded limit and opaque cursor', () => {
  assert.deepEqual(validateRequest({ ...base, customer_id: '42' }), { entityId: '42', limit: 20, cursor: null });
  assert.equal(validateRequest({ ...base, customer_id: '42', limit: '50' }).limit, 50);
  const cases = [
    [{}, 'invalid_customer_id'],
    [{ customer_id: '0' }, 'invalid_customer_id'],
    [{ customer_id: '-1' }, 'invalid_customer_id'],
    [{ customer_id: 'abc' }, 'invalid_customer_id'],
    [{ customer_id: '1 OR 1=1' }, 'invalid_customer_id'],
    [{ customer_id: { $gt: 0 } }, 'invalid_customer_id'],
    [{ customer_id: ['42'] }, 'invalid_customer_id'],
    [{ customer_id: 'new@example.com' }, 'invalid_customer_id'],
    [{ customer_id: '42', limit: '0' }, 'invalid_limit'],
    [{ customer_id: '42', limit: String(MAX_PAGE_SIZE + 1) }, 'invalid_limit'],
    [{ customer_id: '42', limit: '10000' }, 'invalid_limit'],
    [{ customer_id: '42', limit: 'ten' }, 'invalid_limit'],
    [{ customer_id: '42', cursor: 'garbage!' }, 'invalid_cursor'],
    [{ customer_id: '42', filter: { status: 'failed' } }, 'unexpected_parameter'],
    [{ customer_id: '42', customer_key: 'f'.repeat(64) }, 'unexpected_parameter'],
    [{ customer_id: '42', $where: '1' }, 'unexpected_parameter'],
  ];
  for (const [extra, error] of cases) {
    const result = validateRequest({ ...base, ...extra });
    assert.equal(result.error, error, JSON.stringify(extra));
    assert.equal(result.status, 400);
  }
  assert.deepEqual(validateRequest({ ...base, __ow_method: 'post', customer_id: '42' }), { status: 405, error: 'method_not_allowed' });
});

test('invalid requests never open the database', async () => {
  const opener = fakeOpener(createFakeCollection());
  const result = await main({ ...base, customer_id: 'x' }, { openHistory: opener });
  assert.equal(result.statusCode, 400);
  assert.deepEqual(result.body, { error: 'invalid_customer_id' });
  assert.equal(opener.opened, 0);
});

test('no history yet is a distinct, successful answer', async () => {
  const result = await main({ ...base, customer_id: '42' }, { openHistory: fakeOpener(createFakeCollection()) });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { status: 'no_attempts', items: [], next_cursor: null, limit: 20 });
  assert.equal(result.headers['cache-control'], 'no-store');
});

test('DB read failure returns an explicit error, not an empty list', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', (...a) => logs.push(a.join(' ')));
  for (const deps of [
    { openHistory: fakeOpener(createFakeCollection({ fail: { find: true } })) },
    { openHistory: async () => { throw Object.assign(new Error('token failure'), { name: 'DbError' }); } },
  ]) {
    const result = await main({ ...base, customer_id: '42' }, deps);
    assert.equal(result.statusCode, 503);
    assert.deepEqual(result.body, { error: 'history_unavailable' });
    assert.equal('items' in result.body, false);
  }
  assert.ok(logs.every((l) => !l.includes('Bearer') && !l.includes('@')));
});

test('missing HMAC key is a configuration error', async (t) => {
  t.mock.method(console, 'error', () => {});
  const result = await main({ __ow_method: 'get', customer_id: '42' }, { openHistory: fakeOpener(createFakeCollection()) });
  assert.equal(result.statusCode, 500);
  assert.deepEqual(result.body, { error: 'history_not_configured' });
});

test('returns only this customer, newest first, with cursor pagination', async () => {
  const collection = await seeded('42', 5);
  await collection.insertOne({ attempt_id: 'b'.repeat(64), customer_key: customerKey(base, '7'), status: 'delivered', capture_id: 'other', event_time: new Date(Date.UTC(2027, 0, 1)) });
  const opener = fakeOpener(collection);
  const first = await main({ ...base, customer_id: '42', limit: '2' }, { openHistory: opener });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.status, 'ok');
  assert.equal(first.body.items.length, 2);
  assert.ok(decodeCursor(first.body.next_cursor));
  assert.equal(first.body.items[0].event_time, '2026-12-01T00:04:00.000Z');
  const all = [...first.body.items];
  let cursor = first.body.next_cursor;
  while (cursor) {
    const page = await main({ ...base, customer_id: '42', limit: '2', cursor }, { openHistory: opener });
    all.push(...page.body.items);
    cursor = page.body.next_cursor;
  }
  assert.equal(all.length, 5);
  assert.ok(all.every((i) => i.capture_id !== 'other'));
  const failed = all.find((i) => i.status === 'failed');
  assert.equal(failed.error_category, 'timeout');
  assert.equal(failed.capture_id, null);
  assert.equal(opener.opened, opener.closed, 'every DB connection is closed');
});

test('response never contains names, emails, raw payloads or the customer key', async () => {
  const collection = await seeded('42', 2);
  Object.assign(collection.docs[0], { email: 'leak@example.com', firstname: 'Leak', raw: { data: { value: {} } }, upstream_body: '<html>' });
  const result = await main({ ...base, customer_id: '42' }, { openHistory: fakeOpener(collection) });
  const text = JSON.stringify(result);
  for (const needle of ['example.com', 'Leak', 'raw', 'upstream_body', '<html>', customerKey(base, '42')]) {
    assert.ok(!text.includes(needle), needle);
  }
});
