/*
 * Welcome delivery history in App Builder Database Storage (@adobe/aio-lib-db).
 *
 * One document per delivery attempt in `welcome-delivery-history`. Documents are never deleted
 * and only move forward through guarded status transitions (see docs/DATA-BOUNDARY.md).
 * Nothing here stores or logs names, emails, tokens, raw events or upstream bodies.
 */
import { createHmac } from 'node:crypto';
import libDb from '@adobe/aio-lib-db';
import { generateAccessToken } from '@adobe/aio-lib-core-auth';
import { getImsAuthProvider, resolveImsAuthParams } from '@adobe/aio-commerce-sdk/auth';

export const HISTORY_COLLECTION = 'welcome-delivery-history';
export const DB_REGION = 'amer';
export const STATUSES = Object.freeze(['received', 'delivered', 'failed']);
export const ERROR_CATEGORIES = Object.freeze(['timeout', 'rejected', 'invalid_response', 'network', 'configuration']);
/** @typedef {{ key: Record<string, 1 | -1>, options: { name: string, unique?: boolean } }} IndexDef */
/** @type {ReadonlyArray<IndexDef>} */
export const HISTORY_INDEXES = Object.freeze(/** @type {IndexDef[]} */ ([
  { key: { attempt_id: 1 }, options: { name: 'attempt_id_unique', unique: true } },
  { key: { customer_key: 1, event_time: -1 }, options: { name: 'customer_key_event_time' } },
]));
/**
 * @typedef {Record<string, unknown>} Params
 * @typedef {{ attempt_id: string, customer_key: string, status: string, event_time: Date,
 *   capture_id?: string, completed_at?: Date, error_category?: string }} AttemptDoc
 * @typedef {import('@adobe/aio-lib-db').DbCollection<any>} HistoryCollection
 * @typedef {import('@adobe/aio-lib-db').DbClient} HistoryClient
 * @typedef {{ event_time: Date, attempt_id: string }} Cursor
 */

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

const MIN_KEY_LENGTH = 32;
const HEX_64 = /^[0-9a-f]{64}$/;
const ENTITY_ID = /^[1-9][0-9]{0,9}$/;
const COMMERCE_TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]00:?00)?$/;

export class HistoryError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.name = 'HistoryError';
    this.code = code;
  }
}

/**
 * Returns the customer entity id as a canonical decimal string, or null when invalid.
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseEntityId(value) {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !ENTITY_ID.test(text)) return null;
  return Number(text) <= 2147483647 ? text : null;
}

/**
 * Parses a Commerce UTC timestamp ("YYYY-MM-DD HH:MM:SS"), returning a Date or null.
 * @param {unknown} value
 * @returns {Date | null}
 */
export function parseEventTime(value) {
  if (typeof value !== 'string') return null;
  const match = COMMERCE_TIME.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d ||
      date.getUTCHours() !== h || date.getUTCMinutes() !== mi || date.getUTCSeconds() !== s) {
    return null;
  }
  return date;
}

/** @param {Params | undefined} params */
function hmacKey(params) {
  const key = params?.WELCOME_HISTORY_HMAC_KEY;
  if (typeof key !== 'string' || key.trim().length < MIN_KEY_LENGTH) {
    throw new HistoryError('history_not_configured');
  }
  return key.trim();
}

/**
 * One-way, keyed customer reference. Never derived from name or email.
 * @param {Params | undefined} params
 * @param {string} entityId
 */
export function customerKey(params, entityId) {
  return createHmac('sha256', hmacKey(params)).update(`customer:v1:${entityId}`).digest('hex');
}

/**
 * Deterministic attempt id from the event idempotency key: the customer entity id plus its
 * immutable `created_at`. A redelivered or re-emitted "customer created" event maps to the
 * same attempt.
 * @param {Params | undefined} params
 * @param {string} entityId
 * @param {string} createdAt
 */
export function attemptId(params, entityId, createdAt) {
  return createHmac('sha256', hmacKey(params)).update(`welcome:v1:${entityId}:${createdAt}`).digest('hex');
}

/**
 * @param {Params} params
 * @returns {Promise<string | undefined>}
 */
async function accessToken(params) {
  if (params?.__ims_oauth_s2s) {
    // Credentials injected by the include-ims-credentials annotation.
    const token = /** @type {any} */ (await generateAccessToken(/** @type {any} */ (params)));
    return typeof token === 'string' ? token : token?.access_token;
  }
  // Generated App Management actions (installation) receive AIO_COMMERCE_AUTH_IMS_* inputs.
  return getImsAuthProvider(resolveImsAuthParams(params)).getAccessToken();
}

/**
 * Opens the history collection.
 * @param {Params} params
 * @returns {Promise<{ collection: HistoryCollection, client: HistoryClient, close: () => Promise<void> }>}
 */
export async function openHistoryCollection(params) {
  const token = await accessToken(params);
  if (typeof token !== 'string' || !token) throw new HistoryError('history_unavailable');
  const db = await libDb.init({ token, region: DB_REGION });
  const client = await db.connect();
  return { collection: client.collection(HISTORY_COLLECTION), client, close: () => client.close() };
}

/**
 * Creates the collection (if missing) and both indexes. Safe to run repeatedly.
 * @param {Pick<HistoryClient, 'listCollections' | 'collection' | 'createCollection'>} client
 */
export async function ensureHistoryStorage(client) {
  const existing = await client.listCollections({ name: HISTORY_COLLECTION });
  const collection = Array.isArray(existing) && existing.some((c) => c?.name === HISTORY_COLLECTION)
    ? client.collection(HISTORY_COLLECTION)
    : await client.createCollection(HISTORY_COLLECTION);
  for (const { key, options } of HISTORY_INDEXES) {
    await collection.createIndex(key, options);
  }
  return HISTORY_INDEXES.map(({ options }) => options.name);
}

/** @param {any} error */
function isDuplicateKey(error) {
  return error?.code === 11000 || error?.httpStatusCode === 409 || /E11000|duplicate key/i.test(String(error?.message));
}

/**
 * Claims an attempt before any external call.
 * @param {HistoryCollection} collection
 * @param {{ attempt_id: string, customer_key: string, event_time: Date }} attempt
 * @returns {Promise<{ state: 'new' | 'retry' | 'delivered' | 'in_progress', capture_id?: string }>}
 */
export async function claimAttempt(collection, { attempt_id, customer_key, event_time }) {
  try {
    await collection.insertOne({ attempt_id, customer_key, status: 'received', event_time });
    return { state: 'new' };
  } catch (error) {
    // Any insert failure: look for an existing attempt; if there is none, the store is failing.
    const existing = await collection.findOne({ attempt_id }, { projection: { _id: 0, status: 1, capture_id: 1 } });
    if (!existing) {
      throw isDuplicateKey(error) ? new HistoryError('history_unavailable') : error;
    }
    if (existing.status === 'delivered') {
      return { state: 'delivered', capture_id: existing.capture_id == null ? undefined : String(existing.capture_id) };
    }
    if (existing.status === 'failed') {
      const claimed = await collection.findOneAndUpdate(
        { attempt_id, status: 'failed' },
        { $set: { status: 'received' }, $unset: { error_category: '', completed_at: '' } },
        { returnDocument: 'after', projection: { _id: 0, status: 1 } },
      );
      return claimed && claimed.status === 'received' ? { state: 'retry' } : { state: 'in_progress' };
    }
    return { state: 'in_progress' };
  }
}

/**
 * @param {HistoryCollection} collection
 * @param {string} attempt_id
 * @param {string} capture_id
 */
export async function markDelivered(collection, attempt_id, capture_id, now = new Date()) {
  await collection.updateOne(
    { attempt_id, status: 'received' },
    { $set: { status: 'delivered', capture_id: String(capture_id), completed_at: now } },
  );
}

/**
 * @param {HistoryCollection} collection
 * @param {string} attempt_id
 * @param {string | undefined} category
 */
export async function markFailed(collection, attempt_id, category, now = new Date()) {
  const error_category = category && ERROR_CATEGORIES.includes(category) ? category : 'network';
  await collection.updateOne(
    { attempt_id, status: 'received' },
    { $set: { status: 'failed', error_category, completed_at: now } },
  );
}

/**
 * Opaque keyset cursor: base64url JSON of the last row's event_time and attempt_id.
 * @param {Cursor} row
 */
export function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ t: row.event_time.toISOString(), a: row.attempt_id })).toString('base64url');
}

/**
 * Strictly decodes a cursor.
 * @param {unknown} cursor
 * @returns {Cursor | null}
 */
export function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed).sort();
    if (keys.length !== 2 || keys[0] !== 'a' || keys[1] !== 't') return null;
    if (typeof parsed.a !== 'string' || !HEX_64.test(parsed.a) || typeof parsed.t !== 'string') return null;
    const event_time = new Date(parsed.t);
    if (Number.isNaN(event_time.getTime()) || event_time.toISOString() !== parsed.t) return null;
    return { event_time, attempt_id: parsed.a };
  } catch {
    return null;
  }
}

/** @param {unknown} value */
function toDate(value) {
  const date = value instanceof Date ? value : new Date(/** @type {string | number} */ (value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Only allowlisted fields leave the store.
 * @param {any} doc
 */
function toHistoryItem(doc) {
  const event_time = toDate(doc.event_time);
  const completed = doc.completed_at == null ? null : toDate(doc.completed_at);
  return {
    attempt_id: String(doc.attempt_id),
    status: STATUSES.includes(doc.status) ? doc.status : 'received',
    capture_id: doc.status === 'delivered' && doc.capture_id != null ? String(doc.capture_id) : null,
    event_time: event_time ? event_time.toISOString() : null,
    completed_at: completed ? completed.toISOString() : null,
    error_category: doc.status === 'failed' && ERROR_CATEGORIES.includes(doc.error_category) ? doc.error_category : null,
  };
}

/**
 * Lists one page of attempts for a customer key, newest first.
 * The filter is built here from validated scalars only.
 * @param {HistoryCollection} collection
 * @param {{ customer_key: string, limit: number, cursor: Cursor | null }} query
 */
export async function listAttempts(collection, { customer_key, limit, cursor }) {
  if (!HEX_64.test(customer_key) || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new HistoryError('invalid_query');
  }
  const filter = cursor
    ? {
        customer_key,
        $or: [
          { event_time: { $lt: cursor.event_time } },
          { event_time: cursor.event_time, attempt_id: { $lt: cursor.attempt_id } },
        ],
      }
    : { customer_key };
  const rows = await collection.find(filter, {
    projection: { _id: 0, attempt_id: 1, status: 1, capture_id: 1, event_time: 1, completed_at: 1, error_category: 1 },
    sort: { event_time: -1, attempt_id: -1 },
    limit: limit + 1,
  }).toArray();
  if (!Array.isArray(rows)) throw new HistoryError('history_unavailable');
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const lastTime = last ? toDate(last.event_time) : null;
  return {
    items: page.map(toHistoryItem),
    next_cursor: rows.length > limit && lastTime ? encodeCursor({ event_time: lastTime, attempt_id: String(last.attempt_id) }) : null,
  };
}
