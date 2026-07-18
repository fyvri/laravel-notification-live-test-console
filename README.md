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
npx serve public -l 3000
```

Then open `http://localhost:3000` and: Login → Connect Echo → fire a test
notification. Config (API base, Reverb key/host/port) persists in
localStorage; use **Reset** in the Config panel to restore defaults.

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
