# Data and threat boundary: customer-welcome app

Reviewed against the CDA baseline (`4a8072b`) before any production change. Target: **Stage only**.
Updated for Lab 10 (delivery history).

## What the app does
`welcome-notifications/handle-customer-registered` receives a Commerce customer-saved event and:
1. validates `data.value.entity_id` (positive integer), `email`, `created_at`, `updated_at`
   (400 `invalid_event` otherwise; `created_at` must be a valid `YYYY-MM-DD HH:MM:SS` UTC time);
2. skips updates (`created_at !== updated_at` → 200 `skipped`), with no network or database access;
3. derives `attempt_id` and `customer_key` (HMAC-SHA-256 with `WELCOME_HISTORY_HMAC_KEY`;
   500 `history_not_configured` if the key is missing or shorter than 32 characters);
4. claims the attempt in `welcome-delivery-history` **before** any external call (see "Retry and replay");
   if the store is unreachable it fails closed with 503 `history_unavailable` and sends nothing;
5. opens a capture session at the welcome service (HTTPS only, no URL credentials), then posts `{ email, created_at }`;
6. records `delivered` + `capture_id`, or `failed` + `error_category`, and returns the `capture_id`
   (or 502 `welcome_service_error`).

The event subscription (`app.commerce.config.ts`) now also requests `entity_id`; the generated
`app.commerce.manifest.json` was regenerated.

## What it stores
| Store | Contents |
|---|---|
| State (`aio-lib-state`) | nothing. The attempt document in Database Storage holds the current status; a second copy in State would only add a consistency problem. |
| Database Storage | `welcome-delivery-history` (region `amer`, `auto-provision: true`) |
| Logs | `operation`, HTTP `status`, `errorType`, `category`, DB error `code` only |

## Never stored or logged
Raw events, names, email addresses, addresses, payment data, access tokens, complete customer payloads,
the raw customer entity ID, upstream response bodies. The email is **transmitted** to the approved welcome
service and nowhere else.

## `welcome-delivery-history`
One document per attempt. Only these fields are written:

- `attempt_id`: HMAC of the event idempotency key `entity_id` + `created_at` (the "customer created"
  fact, so an I/O Events redelivery *or* a Commerce re-emit of the same creation resolves to the same attempt)
- `customer_key`: one-way HMAC of the customer entity ID (never name or email)
- `status`: `received` | `delivered` | `failed`
- `capture_id` from the welcome service when accepted
- `event_time` (customer `created_at`, as a UTC date), `completed_at`
- `error_category`: bounded enum (`timeout`, `rejected`, `invalid_response`, `network`, `configuration`),
  never a raw upstream body

Indexes (created by the `Create welcome delivery history storage` custom installation step,
`scripts/setup-delivery-history.js`, idempotent):
- `attempt_id_unique`: `{ attempt_id: 1 }`, unique
- `customer_key_event_time`: `{ customer_key: 1, event_time: -1 }`

"Append-only" here means: documents are never deleted or replaced, and status only moves through guarded
transitions (`received → delivered`, `received → failed`, `failed → received` for a retry). A `delivered`
attempt never changes again. Uninstall leaves the collection in place.

`WELCOME_HISTORY_HMAC_KEY` is a deploy prerequisite (see `.env.template`); the CI deploy workflows do not
pass it yet. The HMAC key must stay stable per workspace: rotating it orphans existing history (old `customer_key`s no
longer match) and resets dedupe for in-flight attempts.

## Actions that can be invoked
- `welcome-notifications/handle-customer-registered`: event-triggered, `web: no`, `include-ims-credentials: true`.
- `app-management/*`: generated, `require-adobe-auth: true`. The installation action opens the database
  for the custom step using its `AIO_COMMERCE_AUTH_IMS_*` inputs (the generator strips extra annotations
  from generated actions, so it cannot carry `include-ims-credentials`).
- `welcome-history/delivery-history` (in `commerce/backend-ui/2`): web, `require-adobe-auth: true`,
  `include-ims-credentials: true`, GET only. Accepts only `customer_id` (positive integer), `limit`
  (1–50, default 20) and an opaque `cursor`; any other caller parameter is rejected (400
  `unexpected_parameter`). The filter is built server-side from those scalars. Responses:
  200 `{ status: "ok" | "no_attempts", items, next_cursor, limit }`, 400 for invalid input,
  503 `history_unavailable` on any read failure (never an empty list), `cache-control: no-store`.
  Items carry only `attempt_id`, `status`, `capture_id`, `event_time`, `completed_at`, `error_category`.
- Admin UI: customer-grid mass action `welcome_delivery_history` (`type: view`, `selectionLimit: 1`,
  `aclProtected: true`) opening `#/delivery-history`. It calls the action with the Admin user's IMS token
  and `x-gw-ims-org-id`, and closes through the host connection.

## Retry and replay behaviour
The baseline gap (a redelivered event sent a second welcome) is closed:

| Existing attempt | Behaviour |
|---|---|
| none | insert `received` (unique index), send, record outcome |
| `delivered` | return the stored `capture_id`, no send, no new record |
| `received` (in flight, or crashed after sending) | 409 `attempt_in_progress`, no send, no new record |
| `failed` | conditional claim `failed → received`; only the winner sends |

Known limitation: an attempt left in `received` (action killed mid-send, or the final DB write failed
after a successful send) is never retried automatically. That is deliberate (it cannot be known whether the
welcome went out); the history view shows it as `received` for an operator to investigate.
