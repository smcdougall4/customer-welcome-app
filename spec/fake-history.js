/*
 * In-memory stand-in for an aio-lib-db collection: enough MongoDB semantics for the history code
 * (unique attempt_id index, equality / $lt / $or filters, sort, limit, projection). Every write is
 * recorded in `writes` so tests can check that nothing personal is persisted.
 */
function cmp(a, b) {
  const x = a instanceof Date ? a.getTime() : a;
  const y = b instanceof Date ? b.getTime() : b;
  return x < y ? -1 : x > y ? 1 : 0;
}

function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some((f) => matches(doc, f));
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, v]) => {
        if (op === '$lt') return doc[key] !== undefined && cmp(doc[key], v) < 0;
        throw new Error(`unsupported operator ${op}`);
      });
    }
    return doc[key] !== undefined && cmp(doc[key], cond) === 0;
  });
}

function project(doc, projection) {
  if (!projection) return structuredClone(doc);
  const out = {};
  for (const [k, v] of Object.entries(projection)) if (v && doc[k] !== undefined) out[k] = structuredClone(doc[k]);
  return out;
}

function applyUpdate(doc, update) {
  for (const [k, v] of Object.entries(update.$set ?? {})) doc[k] = v;
  for (const k of Object.keys(update.$unset ?? {})) delete doc[k];
}

export function duplicateKeyError() {
  const error = new Error('Request failed with code 400: E11000 duplicate key error collection: welcome-delivery-history index: attempt_id_unique');
  error.name = 'DbError';
  error.httpStatusCode = 400;
  return error;
}

export function createFakeCollection({ fail = {} } = {}) {
  const docs = [];
  const writes = [];
  const indexes = [];
  const maybeFail = (op) => {
    if (fail[op]) {
      const error = new Error(`simulated ${op} failure`);
      error.name = 'DbError';
      throw error;
    }
  };
  return {
    docs,
    writes,
    indexes,
    async createIndex(key, options) {
      maybeFail('createIndex');
      indexes.push({ key, options });
      return options.name;
    },
    async insertOne(doc) {
      maybeFail('insertOne');
      writes.push({ op: 'insertOne', doc: structuredClone(doc) });
      if (docs.some((d) => d.attempt_id === doc.attempt_id)) throw duplicateKeyError();
      docs.push(structuredClone(doc));
      return { acknowledged: true };
    },
    async findOne(filter, options = {}) {
      maybeFail('findOne');
      const doc = docs.find((d) => matches(d, filter));
      return doc ? project(doc, options.projection) : null;
    },
    async findOneAndUpdate(filter, update, options = {}) {
      maybeFail('findOneAndUpdate');
      writes.push({ op: 'findOneAndUpdate', filter: structuredClone(filter), update: structuredClone(update) });
      const doc = docs.find((d) => matches(d, filter));
      if (!doc) return null;
      const before = project(doc, options.projection);
      applyUpdate(doc, update);
      return options.returnDocument === 'after' ? project(doc, options.projection) : before;
    },
    async updateOne(filter, update) {
      maybeFail('updateOne');
      writes.push({ op: 'updateOne', filter: structuredClone(filter), update: structuredClone(update) });
      const doc = docs.find((d) => matches(d, filter));
      if (doc) applyUpdate(doc, update);
      return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 };
    },
    find(filter, options = {}) {
      return {
        toArray: async () => {
          maybeFail('find');
          let rows = docs.filter((d) => matches(d, filter));
          if (options.sort) {
            const keys = Object.entries(options.sort);
            rows = rows.toSorted((a, b) => {
              for (const [k, dir] of keys) {
                const c = cmp(a[k], b[k]) * dir;
                if (c !== 0) return c;
              }
              return 0;
            });
          }
          if (options.limit) rows = rows.slice(0, options.limit);
          return rows.map((d) => project(d, options.projection));
        },
      };
    },
  };
}

export function createFakeClient(collection, { existingCollections = [] } = {}) {
  const calls = [];
  return {
    calls,
    async listCollections(filter) {
      calls.push({ op: 'listCollections', filter });
      return existingCollections.map((name) => ({ name }));
    },
    async createCollection(name) {
      calls.push({ op: 'createCollection', name });
      return collection;
    },
    collection(name) {
      calls.push({ op: 'collection', name });
      return collection;
    },
  };
}

/** openHistory replacement for action deps. */
export function fakeOpener(collection) {
  const opener = async () => {
    opener.opened += 1;
    return { collection, close: async () => { opener.closed += 1; } };
  };
  opener.opened = 0;
  opener.closed = 0;
  return opener;
}

export const TEST_HMAC_KEY = 'k'.repeat(40); // fixture only, not a secret
