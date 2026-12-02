// Empire Hub service worker: shows push notifications and opens the right screen when one is tapped.
// No caching on purpose, so updates to the hub always load fresh.
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()))

// Bump the number on the Home Screen icon (the app resets it to the real total when opened).
async function bumpBadge() {
  try {
    const c = await caches.open("eh-badge"), r = await c.match("/badge")
    const n = (parseInt(r ? await r.text() : "0", 10) || 0) + 1
    await c.put("/badge", new Response(String(n)))
    if (self.navigator.setAppBadge) await self.navigator.setAppBadge(n)
  } catch { /* badges not supported */ }
}

self.addEventListener("push", (e) => {
  let d = {}
  try { d = e.data ? e.data.json() : {} } catch { d = { title: "Empire Hub", body: e.data ? e.data.text() : "" } }
  e.waitUntil(Promise.all([bumpBadge(), self.registration.showNotification(d.title || "Empire Hub", {
    body: d.body || "",
    icon: "/brand/apple-touch-icon.png",
    badge: "/brand/favicon-64.png",
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { url: d.url || "/" },
  })]))
})

self.addEventListener("notificationclick", (e) => {
  e.notification.close()
  const url = new URL(e.notification.data?.url || "/", self.location.origin).href
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus()
        try { await w.navigate(url) } catch { w.postMessage({ type: "open", url }) }
        return
      }
    }
    await self.clients.openWindow(url)
  })())
})
