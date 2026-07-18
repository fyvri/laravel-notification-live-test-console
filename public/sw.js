// Service worker for Web Push notifications.
// Copy this file to the PWA's web root (it must be served from the app's own
// origin — a service worker cannot be registered cross-origin).

self.addEventListener("push", (event) => {
    if (!event.data) return;

    // Payload shape comes from GenericNotification::toWebPush():
    // { title, body, data: { action: { module, resource, operation, params } } }
    const msg = event.data.json();

    event.waitUntil(
        self.registration.showNotification(msg.title, {
            body: msg.body,
            icon: "./icons/icon-192.png",
            badge: "./icons/badge-72.png",
            // The backend is FE-agnostic: it ships a semantic routing hint
            // ({ action: { module, resource, operation, params } }), never a URL. The
            // app maps that to its own route.
            data: msg.data ?? {},
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data ?? {};

    // The SW can't build a URL — it doesn't know the app's routes. Focus an open
    // tab and hand it the routing hint via postMessage; if none is open, open the
    // app root and let it route from there.
    event.waitUntil(
        clients
            .matchAll({ type: "window", includeUncontrolled: true })
            .then((windows) => {
                for (const client of windows) {
                    if (
                        client.url.startsWith(self.location.origin) &&
                        "focus" in client
                    ) {
                        client.postMessage({
                            type: "notification-click",
                            data,
                        });
                        return client.focus();
                    }
                }
                return clients.openWindow("/");
            }),
    );
});
