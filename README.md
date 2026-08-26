# PWA Notification Client Examples

Reference client code for the notification feature. Copy these files into the
separate PWA codebase and adjust `API_BASE` / tokens to that app's auth flow.

| File           | Purpose                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sw.js`        | Service worker: displays OS-level notifications on `push`; on click it focuses the app and `postMessage`s the routing hint (the app resolves the route). Must be served from the PWA's own origin (e.g. `/sw.js`). |
| `subscribe.js` | Registers the service worker, asks permission, subscribes with the app's VAPID public key, and syncs the subscription with the API.                                                                                |

Live in-app updates via Laravel Echo + Reverb (private channel
`tenant.users.{userId}`) are demonstrated end-to-end in `index.html`.
The landlord app mirrors everything below under `/api/landlord/auth/...`
with channel `landlord.users.{userId}` and `POST /api/landlord/broadcasting/auth`.

The client files live in `public/` — the only directory published on deploy.
Docs (`README.md`, `NOTIFICATION-FLOW.md`) and config (`wrangler.jsonc`) stay in
the repo root and are not served.

## Running the live demo console (`public/index.html`)

Needs PHP ≥ 8.2 + Composer, Node.js (for `npx serve`), and a seeded tenant.
Open four terminals from the project root — start them in this order:

```bash
# 1 · PHP dev server
php artisan serve --host 0.0.0.0 --port 1337

# 2 · queue worker — notifications are queued, so this must run BEFORE firing one
php artisan queue:work

# 3 · Reverb websocket — must run BEFORE clicking "Connect Echo"
php artisan reverb:start --port 8080

# 4 · serve the demo from this repo (index.html imports ES modules + registers a
#     service worker, so it needs an HTTP origin — file:// will not work)
npx serve docs/demo/notification/public -l 3000
```

Then open `http://localhost:3000` and: Login → Connect Echo → fire a test
notification. Config (API base, Reverb key/host/port) persists in
localStorage under `notif-live-test`; use **Reset** in the Config panel to
restore defaults.

The **session** is stored separately, under `retail-demo-auth` (`token`,
`refreshToken`, `profile`, `userId`) with the device id at
`retail-demo-auth:device` — the same keys the activity-log console uses. Serve
both consoles from one origin (both READMEs use `-l 3000`) and logging into
either one logs you into the other. Two Cloudflare Workers means two origins, so
the deployed copies cannot share a session; that is a browser boundary, not a
missing feature.

Access tokens expire after 60 minutes (`config/sanctum.php:51`), and the console
refreshes them by itself: any 401 fires one `POST /api/tenant/auth/refresh-token`
and retries the original request. Refresh tokens last 7 days, so a console left
open overnight keeps working. Three notes on the mechanics:

- Refresh is **single-flight**. The server rotates refresh tokens single-use and
  treats reuse as theft — revoking the device, its Sanctum tokens _and its push
  subscription_ (`RefreshTokenService.php:58-69`) — so two parallel refreshes
  would kill the session. More than one refresh request per expiry is a bug.
  Across tabs the same rule applies, which is why `doRefresh()` re-reads
  `retail-demo-auth` first: if the sibling console already rotated, it adopts
  those tokens rather than spending a burnt one, and a `storage` listener keeps
  the other tab's login, logout and rotation in sync live (re-priming the socket
  along the way).
- Echo copies the bearer once at connect time, so a refresh re-primes the live
  Pusher config in place (`primeSocketAuth()`); channel re-subscribes keep
  authorizing without rebuilding the socket.
- When the refresh token itself is rejected the API answers **422**, not 401, and
  the console clears the session and the login form comes back.

The Authenticate panel has two faces. Before login it is an email/password form;
once `/me` answers it becomes the account card — avatar, name, email, user id
(which is also the `tenant.users.{id}` channel), every role and every store from
`party.employee.stores[]` — with **Logout** in the panel's top-right corner. The
account is cached in `localStorage` so a reload renders the card without flashing
the form. The access token is never shown on screen; grab it from DevTools if you
need it for a manual `curl`.

> After editing any notification/broadcast code, restart the worker
> (`php artisan queue:restart`) — a stale `queue:work` holds the old code in
> memory and broadcasts to the previous channel name silently. This console is a
> dev/test tool, not a production end-user UI — the `/notifications/test`
> endpoint it fires is 404 in production.

## Deploy to Cloudflare (hosted test console)

Served as static assets on Cloudflare Workers — only `public/` is published.

- `wrangler.jsonc` — `assets.directory: "./public"`; `name` must match the Worker
  in the Workers & Pages dashboard, or deploy creates a new Worker.
- `public/_headers` — forces `sw.js` to no-cache so an updated service worker is
  never served stale from cache.

Deploy by connecting the Git repo in the dashboard (build command blank, deploy
command `npx wrangler deploy`), or run `npx wrangler deploy` locally.

## API endpoints (tenant domain, Sanctum bearer token)

- `POST   /api/tenant/auth/login` — bearer is `data.access_token.plain_text`; `data.refresh_token.plain_text` is kept for auto-refresh
- `POST   /api/tenant/auth/refresh-token` — body `{ refresh_token }`; same envelope as login, and outside `auth:sanctum` (`routes/tenant/api.php:69`) so an expired access token is fine
- `GET    /api/tenant/auth/notifications` — counts: `{ total, unread_total }`
- `GET    /api/tenant/auth/notifications/cursor?limit=10&cursor=...`
- `GET    /api/tenant/auth/notifications/subscriptions`
- `POST   /api/tenant/auth/notifications/subscriptions` — body: `{ endpoint, keys: { p256dh, auth }, content_encoding? }`
- `DELETE /api/tenant/auth/notifications/subscriptions` — body: `{ endpoint }`
- `PATCH  /api/tenant/auth/notifications/{id}/read`
- `PATCH  /api/tenant/auth/notifications/bulk` — mark all read
- `POST   /api/tenant/auth/notifications/test` — dev only (404 in production); body: `{ title?, body?, action?: { module, resource, operation, params } }`
- `POST   /api/tenant/broadcasting/auth` — Echo channel authorization

## Local development notes

- `http://localhost` is a secure context: service workers and
  `pushManager.subscribe()` work without HTTPS locally.
- Run the websocket server locally with `php artisan reverb:start --debug`
  and a queue worker with `php artisan queue:work` (notifications are queued).
- Web Push works with the browser tab closed; the OS notification is shown by
  the service worker. Reverb only delivers while the app is open — use it for
  the unread badge, not for delivery guarantees.
