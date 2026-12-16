# Data and threat boundary: customer-welcome app

Reviewed against the CDA baseline (`4a8072b`) before any production change. Target: **Stage only**.

## What the app does today
`welcome-notifications/handle-customer-registered` receives a Commerce customer-registered event and:
1. validates `data.value.email`, `created_at`, `updated_at` (400 `invalid_event` otherwise);
2. skips updates (`created_at !== updated_at` → 200 `skipped`);
3. opens a capture session at the welcome service (HTTPS only, no URL credentials), then posts `{ email, created_at }`;
4. returns the `capture_id`.

## What it stores
| Store | Today | Target (this lab) |
|---|---|---|
| State | nothing | current status per attempt ID |
| Database Storage | nothing | `welcome-delivery-history` (append-only) |
| Logs | `operation`, HTTP `status`, `errorType` only | unchanged |

## Never stored or logged
Raw events, names, email addresses, addresses, payment data, access tokens, complete customer payloads,
upstream response bodies. The email is **transmitted** to the approved welcome service and nowhere else.

## Allowed in delivery history
- `attempt_id`: deterministic, derived from the event idempotency key (unique index)
- `customer_key`: one-way HMAC of the customer entity ID (never name or email)
- `status`: `received` | `delivered` | `failed`
- `capture_id` from the welcome service when accepted
- `event_at`, `completed_at`
- `error_category`: bounded enum (`timeout`, `rejected`, `invalid_response`), never a raw upstream body

Index: `{ customer_key: 1, event_at: -1 }`, unique `{ attempt_id: 1 }`.

## Actions that can be invoked
- `handle-customer-registered`: event-triggered, `web: no`.
- `app-management/*`: generated, `require-adobe-auth: true`.
- Planned `delivery-history` read action: web, `require-adobe-auth: true`, ACL-protected Admin UI only.

## Retry and replay behaviour
**Gap found in the baseline:** there is no idempotency. A redelivered event, or an I/O Events retry after
a timeout, calls the welcome service again and sends a second welcome. The fix is to resolve the
deterministic `attempt_id` first and return the existing `capture_id` when the attempt is already `delivered`.
A retry after `failed` may try again; one after `received` must not create a second record.
