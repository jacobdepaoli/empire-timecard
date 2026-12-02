// ─── Push notifications on this device ───────────────────────────────────────
// The browser subscribes with the hub's public key (from the notify function); the subscription is saved in
// push_subscriptions so the server can reach this device. iPhone/iPad: only works when Empire Hub was added
// to the Home Screen and opened from that icon (iOS 16.4+).
import { supabase } from "./supabase.js"

export function pushSupport() {
  const ua = navigator.userAgent || ""
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  return { ios, standalone, supported, needsInstall: ios && !standalone, permission: supported ? Notification.permission : "unsupported" }
}

export async function registerSW() {
  if (!("serviceWorker" in navigator)) return null
  try { await navigator.serviceWorker.register("/sw.js"); return await navigator.serviceWorker.ready } catch { return null }
}

let keyCache = ""
async function publicKey() {
  if (keyCache) return keyCache
  const { data, error } = await supabase.functions.invoke("notify", { body: { action: "public_key" } })
  if (error || !data?.key) throw new Error("Couldn't reach the notification server. Try again.")
  return (keyCache = data.key)
}
const toBytes = (b64) => { const s = (b64 + "===".slice((b64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/"); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) }
const sameKey = (sub, key) => {
  const k = sub?.options?.applicationServerKey
  if (!k) return true
  const a = new Uint8Array(k), b = toBytes(key)
  return a.length === b.length && a.every((v, i) => v === b[i])
}

async function save(sub, user) {
  const j = sub.toJSON()
  const row = { employee_id: user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_agent: (navigator.userAgent || "").slice(0, 200) }
  const { error } = await supabase.from("push_subscriptions").upsert(row, { onConflict: "endpoint" })
  return !error
}

async function subscribe(reg, user, fresh = false) {
  const key = await publicKey()
  let sub = await reg.pushManager.getSubscription()
  if (sub && (fresh || !sameKey(sub, key))) { await sub.unsubscribe(); sub = null }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) })
  if (await save(sub, user)) return true
  // The device was last used by someone else: get a fresh subscription that belongs to this person.
  if (!fresh) return subscribe(reg, user, true)
  throw new Error("Couldn't save this device. Try again.")
}

// Turn on from a button tap (the permission prompt needs a tap, especially on iPhone).
export async function enablePush(user) {
  const sup = pushSupport()
  if (sup.needsInstall) throw new Error("On iPhone, first add Empire Hub to your Home Screen (Share → Add to Home Screen), open it from that icon, then turn notifications on.")
  if (!sup.supported) throw new Error("This browser can't receive notifications. Try Chrome, Edge, or Safari on a Mac, or the Home Screen app on iPhone.")
  const perm = await Notification.requestPermission()
  if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for this site. Allow them in your browser or phone settings, then try again." : "Notifications weren't allowed.")
  const reg = await registerSW()
  if (!reg) throw new Error("Couldn't start notifications on this device.")
  await subscribe(reg, user)
}

// On every load: if this device already allowed notifications, make sure the server has it for this person.
export async function syncPush(user) {
  const sup = pushSupport()
  if (!sup.supported) return
  const reg = await registerSW()
  if (!reg || Notification.permission !== "granted") return
  try { await subscribe(reg, user) } catch { /* try again next load */ }
}

export async function devicePushOn() {
  if (!pushSupport().supported || Notification.permission !== "granted") return false
  const reg = await navigator.serviceWorker.getRegistration()
  return !!(await reg?.pushManager.getSubscription())
}

// Turn off on this device, or on sign-out (so the next person on a shared device doesn't get your alerts).
export async function disablePush({ keepSubscription = false } = {}) {
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint)
    if (!keepSubscription) await sub.unsubscribe()
  } catch { /* nothing to undo */ }
}
