import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { main } from './index.js';
import { attemptId, customerKey } from '../../lib/delivery-history.js';
import { createFakeCollection, fakeOpener, TEST_HMAC_KEY } from '../../../../test/fake-history.js';

// Synthetic fixture: example.com is reserved; no real customer data.
const value = { entity_id: '42', email: 'new@example.com', created_at: '2026-12-08 18:40:00', updated_at: '2026-12-08 18:40:00' };
const base = { WELCOME_HISTORY_HMAC_KEY: TEST_HMAC_KEY };
const fixedNow = () => new Date('2026-12-08T18:40:05Z');

function okFetch(t, captureId = 'cap-42') {
  const calls = [];
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return calls.length % 2 === 1
      ? { ok: true, json: async () => ({ capture_id: captureId, update_url: `https://aisenseapi.com/update/${captureId}` }) }
      : { ok: true };
  });
  return { calls, mock };
}

function captureLogs(t) {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  return lines;
}

function assertNoPersonalData(label, text) {
  for (const needle of [value.email, 'example.com', '@', 'Bearer', 'firstname', 'lastname', 'data.value']) {
    assert.ok(!text.includes(needle), `${label} must not contain ${needle}`);
  }
}

const run = (collection, extra = {}, deps = {}) =>
  main({ ...base, data: { value: { ...value, ...extra } } }, { openHistory: fakeOpener(collection), now: fixedNow, ...deps });

test('new customer: records received then delivered with the capture id', async (t) => {
  const { calls } = okFetch(t);
  const collection = createFakeCollection();
  const result = await run(collection);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { capture_id: 'cap-42' });
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].options.body), { email: value.email, created_at: value.created_at });
  assert.equal(collection.docs.length, 1);
  const [doc] = collection.docs;
  assert.equal(doc.attempt_id, attemptId(base, '42', value.created_at));
  assert.equal(doc.customer_key, customerKey(base, '42'));
  assert.equal(doc.status, 'delivered');
  assert.equal(doc.capture_id, 'cap-42');
  assert.equal(doc.event_time.toISOString(), '2026-12-08T18:40:00.000Z');
  assert.equal(doc.completed_at.toISOString(), '2026-12-08T18:40:05.000Z');
  assert.deepEqual(Object.keys(doc).sort(), ['attempt_id', 'capture_id', 'completed_at', 'customer_key', 'event_time', 'status']);
});

test('updated customer: skipped with no network or DB access', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  const opener = fakeOpener(createFakeCollection());
  const result = await main({ ...base, data: { value: { ...value, updated_at: '2026-12-09 18:40:00' } } }, { openHistory: opener });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { skipped: true });
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(opener.opened, 0);
});

test('event validation: rejects missing or invalid fields before any I/O', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  const opener = fakeOpener(createFakeCollection());
  const bad = [
    undefined, {}, { ...value, email: '' }, { ...value, email: 'not-an-email' }, { ...value, created_at: '' },
    { ...value, updated_at: '' }, { ...value, entity_id: undefined }, { ...value, entity_id: '0' },
    { ...value, entity_id: '-3' }, { ...value, entity_id: '4.2' }, { ...value, entity_id: { $gt: 0 } },
    { ...value, entity_id: '99999999999' },
    { ...value, created_at: 'yesterday', updated_at: 'yesterday' },
    { ...value, created_at: '2026-02-30 10:00:00', updated_at: '2026-02-30 10:00:00' },
  ];
  for (const v of bad) {
    const result = await main({ ...base, data: { value: v } }, { openHistory: opener });
    assert.equal(result.statusCode, 400, JSON.stringify(v));
    assert.deepEqual(result.body, { error: 'invalid_event' });
  }
  for (const params of [undefined, {}, { data: null }, { data: { value: 'x' } }]) {
    assert.equal((await main(params, { openHistory: opener })).statusCode, 400);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(opener.opened, 0);
});

test('numeric entity_id from the event payload is accepted', async (t) => {
  okFetch(t);
  const collection = createFakeCollection();
  const result = await run(collection, { entity_id: 42 });
  assert.equal(result.statusCode, 200);
  assert.equal(collection.docs[0].customer_key, customerKey(base, '42'));
});

test('missing HMAC key fails closed without sending', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  captureLogs(t);
  for (const key of [undefined, '', 'short']) {
    const result = await main({ WELCOME_HISTORY_HMAC_KEY: key, data: { value } }, { openHistory: fakeOpener(createFakeCollection()) });
    assert.equal(result.statusCode, 500);
    assert.deepEqual(result.body, { error: 'history_not_configured' });
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('missing webhook config uses the default capture URL', async (t) => {
  const { calls } = okFetch(t);
  const result = await run(createFakeCollection());
  assert.equal(result.statusCode, 200);
  assert.equal(calls[0].url, 'https://aisenseapi.com/services/v1/webhook_capture');
});

test('disabled/invalid webhook config: no network call, failed attempt with configuration category', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  const logs = captureLogs(t);
  for (const url of ['http://aisenseapi.com/capture', 'https://user:secret@example.com/capture', 'not a url']) {
    const collection = createFakeCollection();
    const result = await main({ ...base, AISENSE_WEBHOOK_CAPTURE_URL: url, data: { value } }, { openHistory: fakeOpener(collection), now: fixedNow });
    assert.equal(result.statusCode, 502);
    assert.deepEqual(result.body, { error: 'welcome_service_error' });
    assert.equal(collection.docs[0].status, 'failed');
    assert.equal(collection.docs[0].error_category, 'configuration');
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  assertNoPersonalData('logs', logs.join('\n'));
});

test('duplicate delivery: same attempt, one send, one record, same capture id', async (t) => {
  const { calls } = okFetch(t);
  const collection = createFakeCollection();
  const first = await run(collection);
  const second = await run(collection);
  const third = await run(collection);
  assert.deepEqual(first.body, { capture_id: 'cap-42' });
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
  assert.equal(calls.length, 2, 'welcome service called once');
  assert.equal(collection.docs.length, 1);
  assert.equal(collection.writes.filter((w) => w.op === 'insertOne').length, 3, 'later inserts hit the unique index');
});

test('concurrent redelivery while the first attempt is in flight does not send twice', async (t) => {
  const collection = createFakeCollection();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const notify = t.mock.fn(async () => { await gate; return 'cap-7'; });
  const firstPromise = run(collection, {}, { notify });
  await new Promise((resolve) => setImmediate(resolve));
  const second = await run(collection, {}, { notify });
  assert.equal(second.statusCode, 409);
  assert.deepEqual(second.body, { error: 'attempt_in_progress' });
  release();
  const first = await firstPromise;
  assert.deepEqual(first.body, { capture_id: 'cap-7' });
  assert.equal(notify.mock.callCount(), 1);
  assert.equal(collection.docs.length, 1);
});

test('upstream timeout: failed/timeout, sanitized 502, and a later redelivery retries the same record', async (t) => {
  const logs = captureLogs(t);
  const timeout = () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; return e; };
  let mode = 'timeout';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    if (mode === 'timeout') throw timeout();
    return calls.length % 2 === 0
      ? { ok: true, json: async () => ({ capture_id: 'cap-9', update_url: 'https://aisenseapi.com/update/9' }) }
      : { ok: true };
  });
  const collection = createFakeCollection();
  const failed = await run(collection);
  assert.equal(failed.statusCode, 502);
  assert.deepEqual(failed.body, { error: 'welcome_service_error' });
  assert.equal(collection.docs[0].status, 'failed');
  assert.equal(collection.docs[0].error_category, 'timeout');

  mode = 'ok';
  const retried = await run(collection);
  assert.equal(retried.statusCode, 200);
  assert.deepEqual(retried.body, { capture_id: 'cap-9' });
  assert.equal(collection.docs.length, 1);
  assert.equal(collection.docs[0].status, 'delivered');
  assert.equal(collection.docs[0].error_category, undefined);
  assertNoPersonalData('logs', logs.join('\n'));
});

test('upstream rejection: failed/rejected and no raw upstream body stored or returned', async (t) => {
  const logs = captureLogs(t);
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503, text: async () => 'upstream says new@example.com is bad' }));
  const collection = createFakeCollection();
  const result = await run(collection);
  assert.equal(result.statusCode, 502);
  assert.deepEqual(result.body, { error: 'welcome_service_error' });
  assert.equal(collection.docs[0].status, 'failed');
  assert.equal(collection.docs[0].error_category, 'rejected');
  assert.ok(!JSON.stringify(result).includes(value.email));
  assertNoPersonalData('logs', logs.join('\n'));
});

test('invalid upstream response is categorised as invalid_response', async (t) => {
  captureLogs(t);
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ unexpected: true }) }));
  const collection = createFakeCollection();
  assert.equal((await run(collection)).statusCode, 502);
  assert.equal(collection.docs[0].error_category, 'invalid_response');
});

test('history store unavailable: fails closed (503) and sends nothing', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected call'); });
  const logs = captureLogs(t);
  const openFails = async () => { const e = new Error('connect failed'); e.name = 'DbError'; throw e; };
  const r1 = await main({ ...base, data: { value } }, { openHistory: openFails });
  assert.equal(r1.statusCode, 503);
  assert.deepEqual(r1.body, { error: 'history_unavailable' });
  const r2 = await run(createFakeCollection({ fail: { insertOne: true, findOne: true } }));
  assert.equal(r2.statusCode, 503);
  assert.equal(fetchMock.mock.callCount(), 0);
  assertNoPersonalData('logs', logs.join('\n'));
});

test('DB write failure after a successful send still returns the capture id and blocks a resend', async (t) => {
  captureLogs(t);
  const { calls } = okFetch(t);
  const collection = createFakeCollection();
  const original = collection.updateOne;
  collection.updateOne = async () => { throw new Error('write failed'); };
  const first = await run(collection);
  assert.deepEqual(first.body, { capture_id: 'cap-42' });
  assert.equal(collection.docs[0].status, 'received');
  collection.updateOne = original;
  const second = await run(collection);
  assert.equal(second.statusCode, 409);
  assert.equal(calls.length, 2);
});

test('response/DB consistency: every outcome matches the stored attempt; State is not used', async (t) => {
  captureLogs(t);
  const scenarios = [
    { fetch: async () => ({ ok: false, status: 500 }), status: 502, stored: 'failed' },
    { fetch: null, status: 200, stored: 'delivered' },
  ];
  for (const s of scenarios) {
    const collection = createFakeCollection();
    if (s.fetch) t.mock.method(globalThis, 'fetch', s.fetch); else okFetch(t, 'cap-c');
    const result = await run(collection);
    assert.equal(result.statusCode, s.status);
    assert.equal(collection.docs.length, 1);
    assert.equal(collection.docs[0].status, s.stored);
    if (s.stored === 'delivered') assert.equal(collection.docs[0].capture_id, result.body.capture_id);
    t.mock.restoreAll();
    captureLogs(t);
  }
  const sources = await Promise.all([
    readFile(new URL('./index.js', import.meta.url), 'utf8'),
    readFile(new URL('../../lib/delivery-history.js', import.meta.url), 'utf8'),
  ]);
  for (const src of sources) assert.ok(!src.includes('aio-lib-state'), 'history must not be kept in State');
});

test('nothing personal is written to the history store', async (t) => {
  okFetch(t);
  const collection = createFakeCollection();
  await run(collection);
  await run(collection);
  const written = JSON.stringify(collection.writes) + JSON.stringify(collection.docs);
  assertNoPersonalData('history writes', written);
  assert.ok(!written.includes('"42"'), 'raw entity id is not stored');
});
