// offers: employment offer letters — send, online signing, Gmail delivery.
// Deployed with verify_jwt = false because two callers have no hub login:
//   • the candidate's signing page (authorized by the offer's secret token), and
//   • Google's OAuth redirect (authorized by a one-time state value).
// Every admin action checks the caller's Supabase JWT itself.
//
// Admin actions (POST, Authorization: Bearer <user JWT>):
//   send { id }          draft → sent: stamps today's date, builds the PDF, emails the link + PDF
//   resend { id }        re-emails a sent/viewed offer (same link, same PDF)
//   void { id }          stops the link from working (not for signed offers)
//   gmail_status {}      { connected, email, has_client, redirect_uri }
//   gmail_test { to? }   sends a test email (defaults to the caller)
// Super admin only:
//   gmail_save_client { client_id, client_secret }
//   gmail_auth_url {}    → { url } (Google consent screen for the sending mailbox)
//   gmail_disconnect {}
// Public (no login):
//   public_get { token }                                   → letter HTML + what the sign form needs
//   public_sign { token, signature, name, initials, start_date, consent }
//   public_decline { token, reason }
//   GET  /offers/google-callback?code&state               (Google OAuth redirect)
//
// Secrets: app_secrets table (gmail_*, pdf_key: shared with Vercel /api/pdf as env OFFER_PDF_KEY).
import { createClient } from "npm:@supabase/supabase-js@2"
import { renderOfferHTML, assetsFor, ROLES, SIGNERS } from "./offerTemplate.js"

const SITE = "https://www.empireelectricnv.app"
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/offers/google-callback`
const TZ = "America/Los_Angeles"

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } })

const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } })

// ─── small helpers ────────────────────────────────────────────────────────────
const pacificToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
const pacificStamp = (d = new Date()) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric" }).format(d) + " at " +
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(d) + " PT"
const longDate = (iso: string) => { if (!iso) return ""; const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }) }
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!))
const b64url = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") }
const b64 = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s) }
const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)))
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const fullName = (o: any) => `${o.first_name} ${o.last_name}`.trim()
const signLink = (token: string) => `${SITE}/#/offer/${token}`

async function getSecret(key: string) { const { data } = await db.from("app_secrets").select("value").eq("key", key).maybeSingle(); return data?.value || "" }
async function setSecret(key: string, value: string) { await db.from("app_secrets").upsert({ key, value, updated_at: new Date().toISOString() }) }
async function delSecret(keys: string[]) { await db.from("app_secrets").delete().in("key", keys) }

async function caller(req: Request) {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "")
  if (!jwt) return null
  const { data } = await db.auth.getUser(jwt)
  if (!data?.user) return null
  const { data: me } = await db.from("employees").select("id,name,email,is_admin,is_super,active").eq("id", data.user.id).maybeSingle()
  return me?.active ? me : null
}

async function signatureMap() {
  const { data } = await db.from("offer_signatures").select("signer,data_url")
  return Object.fromEntries((data || []).map((r: any) => [r.signer, r.data_url]))
}

// The data the template needs, built from a row (+ optional signed block).
function letterInput(o: any, extra: Record<string, unknown> = {}) {
  return { ...(o.data || {}), role: o.role, firstName: o.first_name, lastName: o.last_name, sentDate: o.sent_date || o.data?.sentDate, ...extra }
}

async function renderPdf(html: string): Promise<Uint8Array> {
  const key = Deno.env.get("OFFER_PDF_KEY") || await getSecret("pdf_key")
  if (!key) throw new Error("PDF key is not set up on the server.")
  const r = await fetch(`${SITE}/api/pdf`, { method: "POST", headers: { "Content-Type": "application/json", "x-pdf-key": key }, body: JSON.stringify({ html }) })
  if (!r.ok) throw new Error(`PDF service error (${r.status}).`)
  return new Uint8Array(await r.arrayBuffer())
}

async function upload(path: string, bytes: Uint8Array, contentType: string) {
  const { error } = await db.storage.from("offers").upload(path, bytes, { contentType, upsert: true })
  if (error) throw new Error("Couldn't save the file: " + error.message)
}
async function download(path: string) {
  const { data, error } = await db.storage.from("offers").download(path)
  if (error || !data) throw new Error("Couldn't load the saved PDF.")
  return new Uint8Array(await data.arrayBuffer())
}

// ─── Gmail ────────────────────────────────────────────────────────────────────
async function gmailAccessToken() {
  const [id, secret, refresh] = await Promise.all([getSecret("gmail_client_id"), getSecret("gmail_client_secret"), getSecret("gmail_refresh_token")])
  if (!id || !secret || !refresh) throw new Error("Email isn't connected yet. Open Offers → Email setup.")
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }),
  })
  const j = await r.json()
  if (!r.ok || !j.access_token) throw new Error(j.error === "invalid_grant" ? "Gmail access expired or was removed. Reconnect it in Offers → Email setup." : "Couldn't sign in to Gmail.")
  return j.access_token as string
}

type Attachment = { filename: string; content: Uint8Array; type?: string }
function encodeHeader(s: string) { return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(new TextEncoder().encode(s))}?=` }
function wrap76(s: string) { return s.replace(/.{1,76}/g, "$&\r\n").trimEnd() }

async function sendMail(opts: { to: string[]; cc?: string[]; subject: string; html: string; text: string; attachments?: Attachment[] }) {
  const from = await getSecret("gmail_email")
  const token = await gmailAccessToken()
  const mixed = "mix_" + randomToken(12), alt = "alt_" + randomToken(12)
  const enc = (s: string) => wrap76(b64(new TextEncoder().encode(s)))
  const lines = [
    `From: ${encodeHeader("Empire Electric")} <${from}>`,
    `To: ${opts.to.join(", ")}`,
    ...(opts.cc?.length ? [`Cc: ${opts.cc.join(", ")}`] : []),
    `Reply-To: ${from}`,
    `Subject: ${encodeHeader(opts.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${mixed}"`, "",
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", enc(opts.text), "",
    `--${alt}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", enc(opts.html), "",
    `--${alt}--`,
  ]
  for (const a of opts.attachments || []) {
    lines.push(`--${mixed}`, `Content-Type: ${a.type || "application/pdf"}; name="${a.filename}"`, `Content-Disposition: attachment; filename="${a.filename}"`,
      "Content-Transfer-Encoding: base64", "", wrap76(b64(a.content)), "")
  }
  lines.push(`--${mixed}--`, "")
  const raw = b64url(new TextEncoder().encode(lines.join("\r\n")))
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw }),
  })
  if (!r.ok) { const t = await r.text(); console.error("gmail send failed", r.status, t); throw new Error("Gmail refused the message. Check Offers → Email setup.") }
  return from
}

// Simple branded email wrapper.
function emailHtml(title: string, bodyHtml: string) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f4f4f1;font-family:Arial,Helvetica,sans-serif;color:#202624">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f1;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#000;padding:18px 24px"><img src="${SITE}/offers/logo-email.png" alt="Empire Electric" width="170" style="display:block;border:0"></td></tr>
<tr><td style="padding:26px 28px 8px"><div style="font-size:20px;font-weight:bold;margin-bottom:14px">${title}</div>${bodyHtml}</td></tr>
<tr><td style="padding:18px 28px 26px;font-size:12px;color:#6b736f;border-top:1px solid #eee">Empire Electric &amp; Integrated Technologies · 19 Glen Carran Circle, Sparks, NV 89431<br>People first. Pride in the work.</td></tr>
</table></td></tr></table></body></html>`
}
const button = (href: string, label: string) =>
  `<p style="margin:22px 0"><a href="${href}" style="background:#4AA04A;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:8px;display:inline-block">${label}</a></p>`

function offerEmail(o: any) {
  const d = o.data || {}
  const role = ROLES[o.role as keyof typeof ROLES].title
  const who = [d.extendedBy, d.coSigner].filter((k: string, i: number, a: string[]) => k && (SIGNERS as any)[k] && a.indexOf(k) === i).map((k: string) => (SIGNERS as any)[k].first)
  const contacts = who.length > 1 ? who.slice(0, -1).join(", ") + " or " + who[who.length - 1] : who[0] || "us"
  const link = signLink(o.token)
  const html = emailHtml(`Your offer from Empire Electric`, `
    <p style="font-size:15px;line-height:1.55">Hi ${esc(o.first_name)},</p>
    <p style="font-size:15px;line-height:1.55">We're excited to offer you the <b>${esc(role)}</b> position with Empire Electric &amp; Integrated Technologies. Your offer letter is attached, and you can review and sign it online here:</p>
    ${button(link, "Review and sign your offer")}
    <p style="font-size:14px;line-height:1.55">Please sign by <b>${esc(longDate(d.acceptBy))}</b>. The link is personal to you, so please don't forward it.</p>
    <p style="font-size:14px;line-height:1.55">Questions? Just reply to this email or reach out to ${esc(contacts)}.</p>
    <p style="font-size:14px;line-height:1.55">Welcome to Empire,<br>The Empire Electric team</p>
    <p style="font-size:12px;color:#6b736f">If the button doesn't work, copy this link into your browser:<br>${link}</p>`)
  const text = `Hi ${o.first_name},\n\nWe're excited to offer you the ${role} position with Empire Electric & Integrated Technologies. Your offer letter is attached. Review and sign it online here:\n${link}\n\nPlease sign by ${longDate(d.acceptBy)}. The link is personal to you, so please don't forward it.\n\nQuestions? Reply to this email or reach out to ${contacts}.\n\nWelcome to Empire,\nThe Empire Electric team`
  return { subject: `Your offer from Empire Electric & Integrated Technologies`, html, text }
}

const fileName = (o: any, signed: boolean) => `${signed ? "Signed " : ""}Employment Offer - ${fullName(o)}.pdf`.replace(/[\\/:*?"<>|]/g, "")

// ─── handlers ────────────────────────────────────────────────────────────────
async function loadOffer(id: string) {
  const { data } = await db.from("offers").select("*").eq("id", id).maybeSingle()
  return data
}

function missingFields(o: any) {
  const d = o.data || {}, m: string[] = []
  if (!o.first_name || !o.last_name) m.push("employee name")
  if (!EMAIL_RE.test(o.email || "")) m.push("employee email")
  if (!(Number(d.payRate) > 0)) m.push("pay rate")
  if (!d.acceptBy) m.push("acceptance deadline")
  if (!d.startDate) m.push(d.startMode === "window" ? "earliest start date" : "start date")
  if (d.startMode === "window" && !d.startWindowEnd) m.push("latest start date")
  if (d.insurance === "date" && !d.insuranceDate) m.push("insurance effective date")
  return m
}

async function handleSend(me: any, id: string) {
  const o = await loadOffer(id)
  if (!o) return json({ error: "Offer not found." }, 404)
  if (o.status !== "draft") return json({ error: "This offer was already sent. Use Resend." }, 400)
  const miss = missingFields(o)
  if (miss.length) return json({ error: `Fill in: ${miss.join(", ")}.` }, 400)
  const d = o.data || {}
  const sigs = await signatureMap()
  for (const k of [d.extendedBy || "jacob", d.coSigner].filter(Boolean)) if (!sigs[k]) return json({ error: `${(SIGNERS as any)[k]?.first || k}'s signature isn't uploaded yet (Offers → Email setup → Signatures).` }, 400)
  if (!(await getSecret("gmail_refresh_token"))) return json({ error: "Connect the admin@ mailbox first (Offers → Email setup)." }, 400)

  const sentDate = pacificToday()
  const sentRow = { ...o, sent_date: sentDate, token: randomToken(), data: { ...d, sentDate } }
  try {
    const pdf = await renderPdf(renderOfferHTML(letterInput(sentRow), assetsFor(SITE, sigs)))
    const path = `${o.id}/offer.pdf`
    await upload(path, pdf, "application/pdf")
    const m = offerEmail(sentRow)
    await sendMail({ to: [o.email], subject: m.subject, html: m.html, text: m.text, attachments: [{ filename: fileName(o, false), content: pdf }] })
    const { error } = await db.from("offers").update({
      status: "sent", token: sentRow.token, sent_at: new Date().toISOString(), sent_by: me.id, sent_date: sentDate,
      data: sentRow.data, sent_pdf_path: path, last_error: null,
    }).eq("id", o.id)
    if (error) throw new Error("Sent, but couldn't update the record: " + error.message)
    return json({ ok: true })
  } catch (e) {
    await db.from("offers").update({ last_error: String((e as Error).message || e) }).eq("id", o.id)
    return json({ error: (e as Error).message || "Send failed." }, 500)
  }
}

async function handleResend(id: string) {
  const o = await loadOffer(id)
  if (!o) return json({ error: "Offer not found." }, 404)
  if (!["sent", "viewed"].includes(o.status)) return json({ error: "Only sent offers that aren't signed can be resent." }, 400)
  try {
    const pdf = await download(o.sent_pdf_path)
    const m = offerEmail(o)
    await sendMail({ to: [o.email], subject: m.subject, html: m.html, text: m.text, attachments: [{ filename: fileName(o, false), content: pdf }] })
    return json({ ok: true })
  } catch (e) { return json({ error: (e as Error).message }, 500) }
}

async function handleVoid(id: string) {
  const o = await loadOffer(id)
  if (!o) return json({ error: "Offer not found." }, 404)
  if (o.status === "signed") return json({ error: "Signed offers can't be voided." }, 400)
  await db.from("offers").update({ status: "void" }).eq("id", id)
  return json({ ok: true })
}

// Public: by token
async function byToken(token: string) {
  if (!token || token.length < 30) return null
  const { data } = await db.from("offers").select("*").eq("token", token).maybeSingle()
  return data
}
function deadlinePassed(o: any) { const by = o.data?.acceptBy; return by && pacificToday() > by }

async function signedRender(o: any, sigs: Record<string, string>, employeeSig: string) {
  return renderOfferHTML(letterInput(o, {
    signed: {
      signature: employeeSig, name: o.signed_name, initials: o.signed_initials, startDate: o.selected_start_date || o.data?.startDate,
      date: new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(o.signed_at)), atText: pacificStamp(new Date(o.signed_at)),
      email: o.email, ip: o.signed_ip, ref: String(o.id).slice(0, 8).toUpperCase(),
    },
  }), assetsFor(SITE, sigs))
}

async function handlePublicGet(token: string) {
  const o = await byToken(token)
  if (!o || o.status === "draft") return json({ error: "This offer link isn't valid. Please contact Empire Electric." }, 404)
  if (o.status === "void") return json({ error: "This offer is no longer active. Please contact Empire Electric." }, 410)
  const sigs = await signatureMap()
  if (o.status === "sent") { await db.from("offers").update({ status: "viewed", viewed_at: new Date().toISOString() }).eq("id", o.id); o.status = "viewed" }
  let html: string, pdfUrl = ""
  if (o.status === "signed") {
    const sig = await download(o.signature_path)
    html = await signedRender(o, sigs, "data:image/png;base64," + b64(sig))
    const { data } = await db.storage.from("offers").createSignedUrl(o.signed_pdf_path, 60 * 60 * 24 * 7, { download: fileName(o, true) })
    pdfUrl = data?.signedUrl || ""
  } else {
    html = renderOfferHTML(letterInput(o), assetsFor(SITE, sigs))
  }
  const d = o.data || {}
  return json({
    status: o.status, firstName: o.first_name, fullName: fullName(o), roleTitle: ROLES[o.role as keyof typeof ROLES].title,
    html, pdfUrl, startMode: d.startMode, startDate: d.startDate, startWindowEnd: d.startWindowEnd, acceptBy: d.acceptBy,
    deadlinePassed: !!deadlinePassed(o), signedAt: o.signed_at, selectedStartDate: o.selected_start_date,
  })
}

async function handlePublicSign(req: Request, b: any) {
  const o = await byToken(b.token)
  if (!o || !["sent", "viewed"].includes(o.status)) return json({ error: o?.status === "signed" ? "This offer is already signed." : "This offer can't be signed. Please contact Empire Electric." }, 400)
  if (deadlinePassed(o)) return json({ error: "The acceptance deadline for this offer has passed. Please contact Empire Electric." }, 400)
  const d = o.data || {}
  const name = String(b.name || "").trim().replace(/\s+/g, " ")
  const initials = String(b.initials || "").trim().toUpperCase().slice(0, 4)
  if (!b.consent) return json({ error: "Please agree to sign electronically." }, 400)
  if (name.length < 3) return json({ error: "Please type your full name." }, 400)
  if (!initials) return json({ error: "Please enter your initials." }, 400)
  let start = d.startDate
  if (d.startMode === "window") {
    start = String(b.start_date || "")
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start < d.startDate || start > d.startWindowEnd) return json({ error: `Pick a start date between ${longDate(d.startDate)} and ${longDate(d.startWindowEnd)}.` }, 400)
  }
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature || ""))
  if (!m || m[1].length < 800) return json({ error: "Please draw your signature." }, 400)
  if (m[1].length > 1_500_000) return json({ error: "Signature image is too large. Clear it and try again." }, 400)
  const sigBytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))

  const signedAt = new Date().toISOString()
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null
  const row = { ...o, signed_at: signedAt, signed_name: name, signed_initials: initials, selected_start_date: start, signed_ip: ip }
  try {
    const sigPath = `${o.id}/employee-signature.png`
    await upload(sigPath, sigBytes, "image/png")
    const sigs = await signatureMap()
    const pdf = await renderPdf(await signedRender(row, sigs, b.signature))
    const pdfPath = `${o.id}/signed.pdf`
    await upload(pdfPath, pdf, "application/pdf")
    const { error } = await db.from("offers").update({
      status: "signed", signed_at: signedAt, signed_name: name, signed_initials: initials, selected_start_date: start,
      signed_ip: ip, signed_ua: (req.headers.get("user-agent") || "").slice(0, 300), signature_path: sigPath, signed_pdf_path: pdfPath, last_error: null,
    }).eq("id", o.id).in("status", ["sent", "viewed"])
    if (error) throw new Error("Couldn't save your signature. Please try again.")

    // Email the signed copy to the candidate, copy the office. A mail failure doesn't undo the signature.
    try {
      const office = await getSecret("gmail_email")
      const role = ROLES[o.role as keyof typeof ROLES].title
      const html = emailHtml("Your signed offer", `
        <p style="font-size:15px;line-height:1.55">Hi ${esc(o.first_name)},</p>
        <p style="font-size:15px;line-height:1.55">Thank you for accepting the <b>${esc(role)}</b> position. Your signed offer is attached for your records.</p>
        <p style="font-size:15px;line-height:1.55">Your start date: <b>${esc(longDate(start))}</b>. We'll be in touch about your first day and the paperwork to bring.</p>
        <p style="font-size:14px;line-height:1.55">Welcome to Empire,<br>The Empire Electric team</p>`)
      const text = `Hi ${o.first_name},\n\nThank you for accepting the ${role} position. Your signed offer is attached for your records.\n\nYour start date: ${longDate(start)}. We'll be in touch about your first day and the paperwork to bring.\n\nWelcome to Empire,\nThe Empire Electric team`
      await sendMail({ to: [o.email], cc: office ? [office] : [], subject: `Signed offer: ${fullName(o)}, ${role}`, html, text, attachments: [{ filename: fileName(o, true), content: pdf }] })
    } catch (e) {
      await db.from("offers").update({ last_error: "Signed, but the confirmation email failed: " + (e as Error).message }).eq("id", o.id)
    }
    const { data } = await db.storage.from("offers").createSignedUrl(pdfPath, 60 * 60 * 24 * 7, { download: fileName(o, true) })
    return json({ ok: true, pdfUrl: data?.signedUrl || "" })
  } catch (e) {
    return json({ error: (e as Error).message || "Something went wrong. Please try again." }, 500)
  }
}

async function handlePublicDecline(b: any) {
  const o = await byToken(b.token)
  if (!o || !["sent", "viewed"].includes(o.status)) return json({ error: "This offer can't be changed." }, 400)
  const reason = String(b.reason || "").trim().slice(0, 1000)
  await db.from("offers").update({ status: "declined", declined_at: new Date().toISOString(), decline_reason: reason || null }).eq("id", o.id)
  try {
    const office = await getSecret("gmail_email")
    if (office) {
      const role = ROLES[o.role as keyof typeof ROLES].title
      await sendMail({ to: [office], subject: `Offer declined: ${fullName(o)}, ${role}`,
        html: emailHtml("Offer declined", `<p style="font-size:15px">${esc(fullName(o))} declined the ${esc(role)} offer.</p>${reason ? `<p style="font-size:14px"><b>Reason:</b> ${esc(reason)}</p>` : ""}`),
        text: `${fullName(o)} declined the ${role} offer.${reason ? "\n\nReason: " + reason : ""}` })
    }
  } catch { /* the decline is recorded either way */ }
  return json({ ok: true })
}

// ─── Gmail connection ────────────────────────────────────────────────────────
async function gmailStatus() {
  const [id, refresh, email] = await Promise.all([getSecret("gmail_client_id"), getSecret("gmail_refresh_token"), getSecret("gmail_email")])
  return { has_client: !!id, connected: !!refresh, email, redirect_uri: REDIRECT_URI }
}

async function handleCallback(url: URL) {
  const back = (q: string) => Response.redirect(`${SITE}/#/offers/settings?${q}`, 302)
  const code = url.searchParams.get("code"), state = url.searchParams.get("state")
  if (url.searchParams.get("error")) return back("gmail=denied")
  let saved: any = {}
  try { saved = JSON.parse(await getSecret("gmail_oauth_state") || "{}") } catch { /* */ }
  if (!code || !state || state !== saved.state || Date.now() - (saved.at || 0) > 15 * 60 * 1000) return back("gmail=expired")
  await delSecret(["gmail_oauth_state"])
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: await getSecret("gmail_client_id"), client_secret: await getSecret("gmail_client_secret"), redirect_uri: REDIRECT_URI, grant_type: "authorization_code" }),
  })
  const j = await r.json()
  if (!r.ok || !j.refresh_token) { console.error("oauth exchange", j); return back("gmail=failed") }
  let email = ""
  try { email = JSON.parse(atob(j.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email || "" } catch { /* */ }
  await setSecret("gmail_refresh_token", j.refresh_token)
  await setSecret("gmail_email", email)
  return back("gmail=connected")
}

// ─── router ──────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors })
  const url = new URL(req.url)
  if (req.method === "GET" && url.pathname.endsWith("/google-callback")) return handleCallback(url)
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405)

  let b: any
  try { b = await req.json() } catch { return json({ error: "Bad request." }, 400) }

  if (b.action === "public_get") return handlePublicGet(String(b.token || ""))
  if (b.action === "public_sign") return handlePublicSign(req, b)
  if (b.action === "public_decline") return handlePublicDecline(b)

  const me = await caller(req)
  if (!me) return json({ error: "Please sign in again." }, 401)
  if (!me.is_admin) return json({ error: "Admins only." }, 403)

  switch (b.action) {
    case "send": return handleSend(me, String(b.id || ""))
    case "resend": return handleResend(String(b.id || ""))
    case "void": return handleVoid(String(b.id || ""))
    case "gmail_status": return json(await gmailStatus())
    case "gmail_test": {
      try {
        const to = EMAIL_RE.test(b.to || "") ? b.to : me.email
        const from = await sendMail({ to: [to], subject: "Empire Hub email test", text: "If you can read this, offer emails are working.", html: emailHtml("Email test", `<p style="font-size:15px">If you can read this, offer emails from the hub are working.</p>`) })
        return json({ ok: true, from, to })
      } catch (e) { return json({ error: (e as Error).message }, 500) }
    }
  }

  if (!me.is_super) return json({ error: "Only the super admin can change email setup." }, 403)
  switch (b.action) {
    case "gmail_save_client": {
      const id = String(b.client_id || "").trim(), secret = String(b.client_secret || "").trim()
      if (!id.endsWith(".apps.googleusercontent.com") || secret.length < 10) return json({ error: "That doesn't look like a Google OAuth client ID and secret." }, 400)
      await setSecret("gmail_client_id", id); await setSecret("gmail_client_secret", secret)
      return json({ ok: true })
    }
    case "gmail_auth_url": {
      const id = await getSecret("gmail_client_id")
      if (!id) return json({ error: "Save the Google client ID and secret first." }, 400)
      const state = randomToken(24)
      await setSecret("gmail_oauth_state", JSON.stringify({ state, at: Date.now() }))
      const p = new URLSearchParams({
        client_id: id, redirect_uri: REDIRECT_URI, response_type: "code", access_type: "offline", prompt: "consent",
        scope: "openid email https://www.googleapis.com/auth/gmail.send", state, login_hint: "admin@empireelectricnv.com",
      })
      return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${p}` })
    }
    case "gmail_disconnect": await delSecret(["gmail_refresh_token", "gmail_email"]); return json({ ok: true })
  }
  return json({ error: "Unknown action." }, 400)
})
