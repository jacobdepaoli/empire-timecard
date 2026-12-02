// Minimal Web Push sender (RFC 8291 aes128gcm encryption + RFC 8292 VAPID), WebCrypto only.
// No dependencies, so it bundles and runs on Supabase Edge Functions.

const te = new TextEncoder()
export const b64u = {
  enc: (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") },
  dec: (str: string) => { const s = str.replace(/-/g, "+").replace(/_/g, "/"); const bin = atob(s + "===".slice((s.length + 3) % 4)); return Uint8Array.from(bin, (c) => c.charCodeAt(0)) },
}
const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length } return out }

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, key, length * 8))
}

export type Vapid = { publicKey: string; privateJwk: JsonWebKey; subject: string }

export async function generateVapid(): Promise<{ publicKey: string; privateJwk: JsonWebKey }> {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey)
  return { publicKey: b64u.enc(raw), privateJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d } }
}

// VAPID: a short-lived ES256 JWT for the push service's origin.
export async function vapidHeader(endpoint: string, v: Vapid) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64u.enc(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })))
  const body = b64u.enc(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: v.subject })))
  const key = await crypto.subtle.importKey("jwk", { ...v.privateJwk, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(`${head}.${body}`)))   // raw r||s, as JWS wants
  return `vapid t=${head}.${body}.${b64u.enc(sig)}, k=${v.publicKey}`
}

// RFC 8291: encrypt one record for the browser's key (p256dh) and auth secret.
export async function encryptPayload(payload: Uint8Array, p256dh: string, auth: string) {
  const uaPub = b64u.dec(p256dh), authSecret = b64u.dec(auth)
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey))
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as EcdhKeyDeriveParams, local.privateKey, 256))
  const ikm = await hkdf(authSecret, shared, concat(te.encode("WebPush: info\0"), uaPub, asPub), 32)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16)
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12)
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"])
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(payload, new Uint8Array([2]))))
  const header = new Uint8Array(16 + 4 + 1 + asPub.length)
  header.set(salt, 0); new DataView(header.buffer).setUint32(16, 4096); header[20] = asPub.length; header.set(asPub, 21)
  return concat(header, ct)
}

export async function sendPush(sub: { endpoint: string; p256dh: string; auth: string }, message: unknown, v: Vapid, urgency = "normal") {
  const body = await encryptPayload(te.encode(JSON.stringify(message)), sub.p256dh, sub.auth)
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: await vapidHeader(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: urgency },
    body,
  })
  const text = r.ok ? "" : (await r.text()).slice(0, 300)
  return { status: r.status, text }
}
