// Push subscription flow for the PWA client.
// apiBase is the tenant's API origin (e.g. https://toko-a.example.com),
// TOKEN is the Sanctum bearer token obtained at login.

const headers = (token) => {
    return {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
    };
};

const assertOk = async (res, what) => {
    if (res.ok) return;
    const json = await res.json().catch(() => null);
    throw new Error(
        `${what} failed: ${res.status} ${json?.meta?.message ?? ""}`.trim(),
    );
};

// The applicationServerKey must be passed as a Uint8Array.
const urlBase64ToUint8Array = (base64String) => {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding)
        .replace(/-/g, "+")
        .replace(/_/g, "/");
    const raw = atob(base64);
    return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
};

// Current browser push subscription, or null when not subscribed.
export async function getPushSubscription() {
    if (!("serviceWorker" in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration("./");
    return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function subscribeToPush(apiBase, token) {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        throw new Error("Push is not supported in this browser");
    }

    const registration = await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;

    const permission = await Notification.requestPermission();
    if (permission !== "granted")
        throw new Error("Notification permission denied");

    const keyRes = await fetch(
        `${apiBase}/api/tenant/auth/notifications/subscriptions`,
        {
            headers: headers(token),
        },
    );
    await assertOk(keyRes, "VAPID key fetch");
    const { data } = await keyRes.json();

    const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.public_key),
    });

    // The backend stores the encoding the browser will actually use;
    // modern browsers all speak aes128gcm, aesgcm is the legacy fallback.
    const encodings = PushManager.supportedContentEncodings ?? ["aesgcm"];

    // subscription.toJSON() => { endpoint, keys: { p256dh, auth } }
    const storeRes = await fetch(
        `${apiBase}/api/tenant/auth/notifications/subscriptions`,
        {
            method: "POST",
            headers: headers(token),
            body: JSON.stringify({
                ...subscription.toJSON(),
                content_encoding: encodings.includes("aes128gcm")
                    ? "aes128gcm"
                    : encodings[0],
            }),
        },
    );
    await assertOk(storeRes, "Push subscription store");

    return subscription;
}

export async function unsubscribeFromPush(apiBase, token) {
    const subscription = await getPushSubscription();
    if (!subscription) return;

    // Delete server-side first: if this fails, keep the local subscription so
    // the server never holds an endpoint the browser has already dropped.
    const res = await fetch(
        `${apiBase}/api/tenant/auth/notifications/subscriptions`,
        {
            method: "DELETE",
            headers: headers(token),
            body: JSON.stringify({ endpoint: subscription.endpoint }),
        },
    );
    await assertOk(res, "Push subscription delete");
    await subscription.unsubscribe();
}
