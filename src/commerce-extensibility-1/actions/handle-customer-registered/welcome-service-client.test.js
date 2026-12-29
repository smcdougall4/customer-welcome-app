import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CAPTURE_URL, notifyWelcome } from './welcome-service-client.js';

const silentLogger = { error() {} };
const email = 'new@example.com';
const created_at = '2026-12-08 18:40:00';

test('creates a session with an empty POST then sends only event email and timestamp', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1
      ? { ok: true, json: async () => ({ capture_id: 'cap-12', update_url: 'https://aisenseapi.com/update/cap-12' }) }
      : { ok: true };
  };
  assert.equal(await notifyWelcome(email, created_at, undefined, fetchImpl, silentLogger), 'cap-12');
  assert.equal(calls[0].url, DEFAULT_CAPTURE_URL);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.body, undefined);
  assert.equal(calls[1].url, 'https://aisenseapi.com/update/cap-12');
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].options.body), { email, created_at });
});

test('uses the configured capture URL and never retries an HTTP failure', async () => {
  const calls = [];
  const errors = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: false, status: 503 };
  };
  await assert.rejects(notifyWelcome(email, created_at, 'https://capture.example.test/create', fetchImpl,
    { error: (line) => errors.push(JSON.parse(line)) }), /welcome_service_error/);
  assert.deepEqual(calls, ['https://capture.example.test/create']);
  assert.equal(errors[0].operation, 'create_capture');
  assert.equal(errors[0].status, 503);
  assert.ok(!JSON.stringify(errors).includes(email));
});

test('does not send email when session response is invalid', async () => {
  let calls = 0;
  await assert.rejects(notifyWelcome(email, created_at, undefined, async () => {
    calls++;
    return { ok: true, json: async () => ({ capture_id: 'cap-1' }) };
  }, silentLogger), /welcome_service_error/);
  assert.equal(calls, 1);
});

test('reports update failure without retrying or logging PII', async () => {
  let calls = 0;
  const errors = [];
  await assert.rejects(notifyWelcome(email, created_at, undefined, async () => {
    calls++;
    return calls === 1
      ? { ok: true, json: async () => ({ capture_id: 'cap-1', update_url: 'https://aisenseapi.com/update' }) }
      : { ok: false, status: 502 };
  }, { error: (line) => errors.push(JSON.parse(line)) }), /welcome_service_error/);
  assert.equal(calls, 2);
  assert.equal(errors[0].operation, 'update_capture');
  assert.equal(errors[0].status, 502);
  assert.ok(!JSON.stringify(errors).includes(email));
});

test('attaches a bounded failure category without changing the error message', async () => {
  const timeoutError = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  const cases = [
    { url: 'http://insecure.example/capture', fetchImpl: async () => ({ ok: true }), category: 'configuration' },
    { fetchImpl: async () => { throw timeoutError; }, category: 'timeout' },
    { fetchImpl: async () => { throw new TypeError('fetch failed'); }, category: 'network' },
    { fetchImpl: async () => ({ ok: false, status: 422 }), category: 'rejected' },
    { fetchImpl: async () => ({ ok: true, json: async () => ({}) }), category: 'invalid_response' },
  ];
  for (const c of cases) {
    await assert.rejects(notifyWelcome(email, created_at, c.url, c.fetchImpl, silentLogger), (error) => {
      assert.equal(error.message, 'welcome_service_error');
      assert.equal(error.category, c.category);
      return true;
    });
  }
});
