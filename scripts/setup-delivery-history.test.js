import test from 'node:test';
import assert from 'node:assert/strict';
import step, { setupDeliveryHistory } from './setup-delivery-history.js';
import { createFakeClient, createFakeCollection } from '../test/fake-history.js';

test('installation step creates the collection and indexes, then closes the client', async () => {
  const collection = createFakeCollection();
  const client = createFakeClient(collection);
  let closed = 0;
  const messages = [];
  const result = await setupDeliveryHistory(
    { params: {}, logger: { info: (m) => messages.push(m) } },
    async () => ({ client, close: async () => { closed += 1; } }),
  );
  assert.deepEqual(result, { status: 'success', indexes: ['attempt_id_unique', 'customer_key_event_time'] });
  assert.equal(collection.indexes.length, 2);
  assert.equal(closed, 1);
  assert.equal(typeof step.install, 'function');
});

test('installation step surfaces index failures and still closes the client', async () => {
  const client = createFakeClient(createFakeCollection({ fail: { createIndex: true } }));
  let closed = 0;
  await assert.rejects(setupDeliveryHistory(
    { params: {}, logger: { info() {} } },
    async () => ({ client, close: async () => { closed += 1; } }),
  ));
  assert.equal(closed, 1);
});
