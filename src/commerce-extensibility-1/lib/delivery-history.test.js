import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_COLLECTION, HISTORY_INDEXES, MAX_PAGE_SIZE, attemptId, claimAttempt, customerKey, decodeCursor, encodeCursor,
  ensureHistoryStorage, listAttempts, markDelivered, markFailed, parseEntityId, parseEventTime,
} from './delivery-history.js';
import { createFakeClient, createFakeCollection, TEST_HMAC_KEY } from '../../../test/fake-history.js';

const params = { WELCOME_HISTORY_HMAC_KEY: TEST_HMAC_KEY };
const HEX = /^[0-9a-f]{64}$/;

test('attempt ids are deterministic, keyed and specific to the customer creation', () => {
  const a = attemptId(params, '42', '2026-12-08 18:40:00');
  assert.match(a, HEX);
  assert.equal(attemptId(params, '42', '2026-12-08 18:40:00'), a);
  assert.notEqual(attemptId(params, '43', '2026-12-08 18:40:00'), a);
  assert.notEqual(attemptId(params, '42', '2026-12-08 18:40:01'), a);
  assert.notEqual(attemptId({ WELCOME_HISTORY_HMAC_KEY: 'z'.repeat(40) }, '42', '2026-12-08 18:40:00'), a);
});

test('customer_key is a one-way keyed HMAC distinct from the attempt id', () => {
  const key = customerKey(params, '42');
  assert.match(key, HEX);
  assert.equal(customerKey(params, '42'), key);
  assert.notEqual(customerKey(params, '43'), key);
  assert.notEqual(key, attemptId(params, '42', '2026-12-08 18:40:00'));
  assert.throws(() => customerKey({}, '42'), { code: 'history_not_configured' });
  assert.throws(() => customerKey({ WELCOME_HISTORY_HMAC_KEY: 'too-short' }, '42'), { code: 'history_not_configured' });
});

test('entity id and event time parsing accept only well-formed scalars', () => {
  assert.equal(parseEntityId('42'), '42');
  assert.equal(parseEntityId(42), '42');
  for (const bad of ['0', '-1', '01', '4.2', '1e3', ' 42', '2147483648', 4.2, -1, null, undefined, {}, ['42']]) {
    assert.equal(parseEntityId(bad), null, String(bad));
  }
  assert.equal(parseEventTime('2026-12-08 18:40:00').toISOString(), '2026-12-08T18:40:00.000Z');
  assert.equal(parseEventTime('2026-12-08T18:40:00Z').toISOString(), '2026-12-08T18:40:00.000Z');
  for (const bad of ['2026-13-01 00:00:00', '2026-02-29 00:00:00', 'yesterday', '2026-12-08', '', 1700000000]) {
    assert.equal(parseEventTime(bad), null, String(bad));
  }
});

test('index setup creates the collection and both indexes, idempotently', async () => {
  const collection = createFakeCollection();
  const fresh = createFakeClient(collection);
  assert.deepEqual(await ensureHistoryStorage(fresh), ['attempt_id_unique', 'customer_key_event_time']);
  assert.deepEqual(fresh.calls.find((c) => c.op === 'createCollection'), { op: 'createCollection', name: HISTORY_COLLECTION });
  assert.deepEqual(collection.indexes, [
    { key: { attempt_id: 1 }, options: { name: 'attempt_id_unique', unique: true } },
    { key: { customer_key: 1, event_time: -1 }, options: { name: 'customer_key_event_time' } },
  ]);
  const existing = createFakeClient(collection, { existingCollections: [HISTORY_COLLECTION] });
  await ensureHistoryStorage(existing);
  assert.equal(existing.calls.some((c) => c.op === 'createCollection'), false);
  assert.equal(HISTORY_INDEXES.length, 2);
});

test('claim: new, duplicate after delivery, in progress, retry after failure', async () => {
  const collection = createFakeCollection();
  const attempt = { attempt_id: 'a'.repeat(64), customer_key: 'c'.repeat(64), event_time: new Date('2026-12-08T18:40:00Z') };
  assert.deepEqual(await claimAttempt(collection, attempt), { state: 'new' });
  assert.deepEqual(await claimAttempt(collection, attempt), { state: 'in_progress' });
  await markFailed(collection, attempt.attempt_id, 'timeout');
  assert.equal(collection.docs[0].error_category, 'timeout');
  assert.deepEqual(await claimAttempt(collection, attempt), { state: 'retry' });
  assert.deepEqual(await claimAttempt(collection, attempt), { state: 'in_progress' }, 'only one retry wins');
  await markDelivered(collection, attempt.attempt_id, 'cap-1');
  assert.deepEqual(await claimAttempt(collection, attempt), { state: 'delivered', capture_id: 'cap-1' });
  await markFailed(collection, attempt.attempt_id, 'rejected');
  assert.equal(collection.docs[0].status, 'delivered', 'a delivered attempt never regresses');
  assert.equal(collection.docs.length, 1);
});

test('unknown error categories collapse to a bounded value', async () => {
  const collection = createFakeCollection();
  await claimAttempt(collection, { attempt_id: 'b'.repeat(64), customer_key: 'c'.repeat(64), event_time: new Date() });
  await markFailed(collection, 'b'.repeat(64), '<html>upstream body</html>');
  assert.equal(collection.docs[0].error_category, 'network');
});

test('insert failure with no existing record surfaces as an error, not a send', async () => {
  const collection = createFakeCollection({ fail: { insertOne: true } });
  await assert.rejects(claimAttempt(collection, { attempt_id: 'd'.repeat(64), customer_key: 'c'.repeat(64), event_time: new Date() }));
});

test('cursor round trip and strict decoding', () => {
  const row = { event_time: new Date('2026-12-08T18:40:00Z'), attempt_id: 'e'.repeat(64) };
  const cursor = encodeCursor(row);
  assert.match(cursor, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(cursor), row);
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  for (const bad of [
    '', 'not base64!', 'x'.repeat(201), enc([]), enc({ t: row.event_time.toISOString() }),
    enc({ t: row.event_time.toISOString(), a: 'E'.repeat(64) }), enc({ t: 'yesterday', a: 'e'.repeat(64) }),
    enc({ t: row.event_time.toISOString(), a: 'e'.repeat(64), $where: '1' }), enc({ t: { $gt: '' }, a: 'e'.repeat(64) }),
    123, null,
  ]) {
    assert.equal(decodeCursor(bad), null, String(bad));
  }
});

async function seed(collection, customer_key, count, start = Date.UTC(2026, 0, 1), pad = '0') {
  for (let i = 0; i < count; i += 1) {
    await collection.insertOne({
      attempt_id: i.toString(16).padStart(64, pad), customer_key, status: 'delivered', capture_id: `cap-${i}`,
      event_time: new Date(start + Math.floor(i / 2) * 60000), completed_at: new Date(start + i * 60000 + 1000),
    });
  }
}

test('pagination: newest first, bounded pages, cursor walks every row exactly once', async () => {
  const collection = createFakeCollection();
  const key = 'f'.repeat(64);
  await seed(collection, key, 7);
  await seed(collection, '1'.repeat(64), 3, Date.UTC(2027, 0, 1), 'b');
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = await listAttempts(collection, { customer_key: key, limit: 3, cursor });
    assert.ok(page.items.length <= 3);
    seen.push(...page.items);
    cursor = page.next_cursor ? decodeCursor(page.next_cursor) : null;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen.map((i) => i.attempt_id)).size, 7);
  const times = seen.map((i) => i.event_time);
  assert.deepEqual(times, times.toSorted().reverse());
  assert.ok(seen.every((i) => i.capture_id.startsWith('cap-')));
});

test('pagination limits are enforced and items carry only allowlisted fields', async () => {
  const collection = createFakeCollection();
  const key = 'f'.repeat(64);
  await seed(collection, key, 1);
  collection.docs[0].email = 'leak@example.com';
  for (const limit of [0, -1, MAX_PAGE_SIZE + 1, 2.5, '5']) {
    await assert.rejects(listAttempts(collection, { customer_key: key, limit, cursor: null }), { code: 'invalid_query' });
  }
  await assert.rejects(listAttempts(collection, { customer_key: { $ne: '' }, limit: 5, cursor: null }), { code: 'invalid_query' });
  const page = await listAttempts(collection, { customer_key: key, limit: MAX_PAGE_SIZE, cursor: null });
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['attempt_id', 'capture_id', 'completed_at', 'error_category', 'event_time', 'status']);
  assert.equal(page.next_cursor, null);
  assert.ok(!JSON.stringify(page).includes('example.com'));
});

test('no history returns an empty page; read failure throws', async () => {
  const empty = await listAttempts(createFakeCollection(), { customer_key: 'f'.repeat(64), limit: 5, cursor: null });
  assert.deepEqual(empty, { items: [], next_cursor: null });
  await assert.rejects(listAttempts(createFakeCollection({ fail: { find: true } }), { customer_key: 'f'.repeat(64), limit: 5, cursor: null }));
});
