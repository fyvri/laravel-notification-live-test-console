# Notification flow — backend → frontend

Reference for the Frontend team. Explains how a single backend `notify()` reaches the
user, why the broadcast channel is named the way it is, and the exact payloads the client
receives on each path.

- Endpoint list: [`README.md`](./README.md)
- Live end-to-end demo: [`public/index.html`](./public/index.html) (open in a browser)

---

## 1. Backend → frontend flow

Everything starts with one line anywhere in the backend:

```php
$user->notify(new GenericNotification($title, $body, [
    'module' => 'inventory',
    'resource' => 'product',
    'operation' => 'view',
    'params' => ['id' => 'abc-123'],
]));
```

The third argument (`action`) is a nullable array — omit it for a plain informational
notification.

`GenericNotification` is **queued** (`implements ShouldQueue`) and declares three delivery
channels in `via()`:

```php
return ['database', 'broadcast', WebPushChannel::class];
```

So one `notify()` fans out to **three independent paths**, each solving a different problem:

| Path          | Method          | Transport                                 | Reaches the user when…           | Used for                                            |
| ------------- | --------------- | ----------------------------------------- | -------------------------------- | --------------------------------------------------- |
| **database**  | `toArray()`     | Row in the tenant's `notifications` table | Any time — it's history          | Bell dropdown list, unread count, "mark as read"    |
| **broadcast** | `toBroadcast()` | Reverb WebSocket → Laravel Echo           | App is **open** (foreground)     | Live in-app: badge ticks, toast appears, no polling |
| **WebPush**   | `toWebPush()`   | Browser push service → Service Worker     | App is **closed / backgrounded** | OS-level notification (works with the tab shut)     |

### Lifecycle

1. **Trigger** — `$user->notify(...)` pushes a queued job. A worker must be running
   (`php artisan queue:work`; queue connection is `landlord` in this project).
2. **database** — writes `{ title, body, action: { module, resource, operation, params } }` into the
   tenant DB's `notifications` table (UUID PK, `uuidMorphs('notifiable')`). Read later
   via `GET /api/tenant/auth/notifications/cursor` (list) and
   `GET /api/tenant/auth/notifications` (counts).
3. **broadcast** — fires Laravel's `BroadcastNotificationCreated` event onto the private
   channel `tenant.users.{userId}` through Reverb. A client running Laravel Echo (see
   `index.html`) subscribed to that channel receives it instantly via `.notification()`.
4. **WebPush** — for each `push_subscriptions` row, `Minishlink\WebPush` sends an encrypted
   message (signed with the app VAPID keys) to the browser push service. The browser wakes
   the **service worker** (`sw.js`), which calls `showNotification()` — even if the PWA is
   closed.

### Subscription (one-time client setup)

`subscribe.js`: registers `/sw.js` → requests permission → fetches the VAPID public key
(`GET /api/tenant/auth/notifications/subscriptions`) → `pushManager.subscribe()` → POSTs
`{ endpoint, keys: { p256dh, auth }, content_encoding }` to `POST /api/tenant/auth/notifications/subscriptions`.
`NotificationService::subscribe()` stores it and stamps `device_id` from the current
Sanctum token's name, tying the subscription to a device.

### Reverb vs WebPush — the key distinction

> Reverb only delivers **while the app is open** — use it for the unread badge, not for
> delivery guarantees. Web Push works with the tab **closed**.

Both exist on purpose: Reverb = instant in-app reactivity; WebPush = reliable
reach-the-user-anywhere. The **database row is the durable source of truth** behind both.

---

## 2. Broadcast channel rationale — why `tenant.users.{userId}`

```php
// routes/channels.php
Broadcast::channel('tenant.users.{userId}', TenantUserChannel::class, ['guards' => ['sanctum']]);
Broadcast::channel('landlord.users.{userId}', LandlordUserChannel::class, ['guards' => ['landlord']]);
```

**Reverb is a shared global namespace.** Domain isolation protects the **HTTP + database
layer**: the tenancy middleware reads the request domain, resolves the tenant, and swaps the
DB connection. But **Reverb (the WebSocket server) is not partitioned by domain** — it's a
single shared process with one set of credentials (`REVERB_APP_*`, see
`config/broadcasting.php`), and channel names form one flat global namespace shared by all
tenants **and** the landlord app.

**Why `{userId}`?** A tenant has many users sharing one database. Without `{userId}` in the
name, every user would receive every other user's notifications. `userId` gives each user a
private channel.

**Why the `tenant.` / `landlord.` prefix?** Channel authorization is registered per channel
_name pattern_, and each pattern binds its own auth guard. Tenant users authenticate with
`sanctum`; landlord users with `landlord`. A single flat `users.{userId}` pattern could only
carry one guard — the prefix splits the shared Reverb namespace into two guard domains.
Note the prefix is a fixed literal, **not** a `{tenantId}`: user ids are globally-unique
UUIDs (`HasUuids` on `TenantBaseModel`), so channels can never collide between tenants, and
an internal tenant id never leaks into the client-visible channel name.

**Delivery can't cross tenants — authorization is the real fence, not the name.** For a
tenant-B socket to receive a tenant-A notification it would have to _subscribe_ to
`tenant.users.{uuid-A}`, and `/api/tenant/broadcasting/auth` blocks that:

```php
// TenantUserChannel::join()
return Tenant::current() !== null              // must run inside a resolved tenant context
    && (string) $user->getKey() === $userId;   // channel user == authenticated user
```

`$user` is the Sanctum-authenticated user resolved through tenant B's domain (uuid-B).
Requesting `tenant.users.{uuid-A}` fails `uuid-B === uuid-A`, so the subscription is denied.
The `Tenant::current()` check is defense-in-depth — authorization must happen inside a
resolved tenant context, guaranteed by the `bootstrap/app.php` broadcasting middleware
(`api, tenant, tenant.active, auth:sanctum`).

**In one line:** the prefix separates the `sanctum` and `landlord` guard domains on one
shared Reverb server; UUID uniqueness + the `join()` user-id check secure delivery.

---

## 3. Payload reference (3 formats)

There are three payloads because there are three paths. The frontend consumes all three;
the `id` links them.

### 3a. Real-time broadcast — Laravel Echo `.notification()` (`index.html`)

`BroadcastNotificationCreated` merges `toArray()` data with `id` and `type`:

```json
{
  "id": "9b1e7c2a-4f3d-4a10-9c2e-1f2a3b4c5d6e",
  "type": "GenericNotification",
  "title": "Stok menipis",
  "body": "Produk Indomie Goreng tersisa 5 unit.",
  "action": {
    "module": "inventory",
    "resource": "product",
    "operation": "view",
    "params": { "id": "abc-123" }
  }
}
```

| Field              | Type           | Required    | Notes                                                                              |
| ------------------ | -------------- | ----------- | ---------------------------------------------------------------------------------- |
| `id`               | string (UUID)  | ✅ always   | Same UUID as the DB row — pass to `PATCH /api/tenant/auth/notifications/{id}/read` |
| `type`             | string         | ✅ always   | Short notification class name (e.g. `GenericNotification`), for routing/icon logic |
| `title`            | string         | ✅ always   | From the constructor                                                               |
| `body`             | string         | ✅ always   | From the constructor                                                               |
| `action`           | object         | ✅ always   | FE routing hint (fields below); values `null`/`{}` when not passed at creation     |
| `action.module`    | string \| null | ⚠️ optional | Top-level area (e.g. `inventory`)                                                  |
| `action.resource`  | string \| null | ⚠️ optional | Entity within the module (e.g. `product`)                                          |
| `action.operation` | string \| null | ⚠️ optional | Operation on the resource (e.g. `view`)                                            |
| `action.params`    | object         | ⚠️ optional | Free-form deep-link context (e.g. `{ "id": "abc-123" }`); `{}` if omitted          |

### 3b. Web Push — Service Worker `event.data.json()` (`sw.js`)

From `toWebPush()`:

```json
{
  "title": "Stok menipis",
  "body": "Produk Indomie Goreng tersisa 5 unit.",
  "data": {
    "action": {
      "module": "inventory",
      "resource": "product",
      "operation": "view",
      "params": { "id": "abc-123" }
    }
  }
}
```

| Field         | Type   | Required  | Notes                                                                                                     |
| ------------- | ------ | --------- | --------------------------------------------------------------------------------------------------------- |
| `title`       | string | ✅ always | OS notification title                                                                                     |
| `body`        | string | ✅ always | OS notification body                                                                                      |
| `data.action` | object | ✅ always | `{ module, resource, operation, params }` — `sw.js` `postMessage`s it to the app on click; the app routes |

No `id` / `type` here — WebPush is a fire-and-display path, not tied to the DB record
client-side.

### 3c. REST history — `GET /api/tenant/auth/notifications/cursor` (bell dropdown)

Wrapped in the standard `ApiResponseHelper::cursorPaginated` envelope:

```json
{
  "meta": { "success": true, "code": 200, "message": "Ok", "errors": [] },
  "data": {
    "pagination": {
      "limit": 10,
      "next_cursor": "eyJpZCI6Ii4uLiJ9",
      "prev_cursor": null,
      "has_next": true
    },
    "items": [
      {
        "id": "9b1e7c2a-4f3d-4a10-9c2e-1f2a3b4c5d6e",
        "type": "GenericNotification",
        "notifiable_type": "User",
        "notifiable_id": "7a2b9c10-3d4e-4f50-8a1b-2c3d4e5f6071",
        "data": {
          "title": "Stok menipis",
          "body": "Produk Indomie Goreng tersisa 5 unit.",
          "action": {
            "module": "inventory",
            "resource": "product",
            "operation": "view",
            "params": {
              "id": "abc-123"
            }
          }
        },
        "read_at": null,
        "created_at": "2026-07-13T04:21:00.000000Z",
        "updated_at": "2026-07-13T04:21:00.000000Z"
      }
    ]
  }
}
```

| Field                          | Type              | Required    | Notes                                                      |
| ------------------------------ | ----------------- | ----------- | ---------------------------------------------------------- |
| `data.pagination.next_cursor`  | string \| null    | ✅          | Pass back as `?cursor=` for the next page; `null` = end    |
| `data.pagination.has_next`     | boolean           | ✅          |                                                            |
| `items[].id`                   | string (UUID)     | ✅          |                                                            |
| `items[].data.title` / `.body` | string            | ✅          |                                                            |
| `items[].data.action`          | object            | ✅          | FE routing hint: `{ module, resource, operation, params }` |
| `items[].data.action.params`   | object            | ⚠️ optional | Deep-link context (e.g. `{ "id": "abc-123" }`)             |
| `items[].read_at`              | string \| null    | ✅ present  | **`null` = unread** — drives the badge / bold styling      |
| `items[].created_at`           | string (ISO 8601) | ✅          | For "2 min ago" timestamps                                 |

**Frontend mental model:** a live Echo/WebPush event says _something arrived_; the REST list
is the durable record; `read_at` is the read/unread flag; `module` / `resource` / `operation`
(+ `params`) tell the FE which of its own routes a click should open.
