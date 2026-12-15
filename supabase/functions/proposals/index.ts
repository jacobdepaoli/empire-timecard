// proposals: AI-drafted Empire Electric proposals, approvals, sending, and e-sign acceptance.
// verify_jwt = false: the customer's accept page has no hub login (authorized by the proposal's token).
// Staff actions check the caller's Supabase JWT and the Proposals user list (proposal_settings.users).
//
// Staff (POST, Authorization: Bearer <user JWT>):
//   ai_draft { id, instruction? }   Claude writes or revises the proposal (runs in the background; poll ai_busy)
//   submit { id }                   draft → review. Walkthrough by Oscar/Candace: Jacob approves. Email lead: Oscar, then Jacob.
//   approve { id }                  first approval (Oscar or Jacob) → final; final approval (Jacob) → sends to the customer
//   return { id, note }             approver sends it back to draft with a note
//   send { id }                     Jacob only: send now (his own proposals, or skipping the queue)
//   resend { id } · void { id }
//   status {}                       { has_ai_key, gmail_connected, is_super }
//   save_ai_key { key }             Jacob only
//   upload_pdf { id, filename, data } a proposal PDF built outside the hub (source "upload"); sent as-is, signed on an added page
//   remove_upload { id }
//   add_attachment { id, filename, type, data } · remove_attachment { id, path } · set_attachment { id, path, customer?, group?, caption? }
//                                   plans, photos, spec sheets. Each is placed under the price group it belongs to (picked by
//                                   Claude from the file and the group names; editable). Customer images print in the proposal's
//                                   Reference section; customer files also go with the email and the accept page. The estimator sees them.
// Public (no login):
//   public_get { token } · public_accept { token, name, signature, consent } · public_decline { token, reason }
//
// Secrets (app_secrets): anthropic_api_key, gmail_* (shared with offers), pdf_key.
import { createClient } from "npm:@supabase/supabase-js@2"
// proposalTemplate.js and describe.js are copies of src/tools/proposals/proposalTemplate.js and
// src/tools/inventory/describe.js. After editing either, copy it here and redeploy.
import { renderProposalHTML, proposalAssets, computeProposal, addDaysISO, longDate, money, PREPARERS } from "./proposalTemplate.js"
import { describe } from "./describe.js"
import { PDFDocument } from "npm:pdf-lib@1.17.1"

const SITE = "https://www.empireelectricnv.app"
const REPLY_TO = "info@empireelectricnv.com"
const TZ = "America/Los_Angeles"
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } })

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } })

// ─── helpers ─────────────────────────────────────────────────────────────────
const pacificToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
const pacificStamp = (d = new Date()) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric" }).format(d) + " at " +
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(d) + " PT"
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!))
const b64 = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s) }
const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)))
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const hubLink = (id: string) => `${SITE}/#/proposals/${id}`
const acceptLink = (token: string) => `${SITE}/#/proposal/${token}`

async function getSecret(key: string) { const { data } = await db.from("app_secrets").select("value").eq("key", key).maybeSingle(); return data?.value || "" }
async function setSecret(key: string, value: string) { await db.from("app_secrets").upsert({ key, value, updated_at: new Date().toISOString() }) }

async function loadSettings() {
  const { data } = await db.from("proposal_settings").select("*").eq("id", 1).single()
  return data
}
async function caller(req: Request) {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "")
  if (!jwt) return null
  const { data } = await db.auth.getUser(jwt)
  if (!data?.user) return null
  const { data: me } = await db.from("employees").select("id,name,email,is_admin,is_super,active").eq("id", data.user.id).maybeSingle()
  return me?.active ? me : null
}
const canPropose = (me: any, s: any) => me.is_super || (s.users || []).map((u: string) => u.toLowerCase()).includes(String(me.email).toLowerCase())
// p (optional) is the proposal: its own labor_rate, when set, overrides the default.
const settingsForTemplate = (s: any, p: any = null) => ({ laborRate: Number(p?.labor_rate) > 0 ? Number(p.labor_rate) : Number(s.labor_rate), depotMarkup: Number(s.depot_markup), costMarkup: Number(s.cost_markup), validDays: s.valid_days, paymentTerms: s.payment_terms, ...(s.payment_terms_commercial ? { paymentTermsCommercial: s.payment_terms_commercial } : {}), warranty: s.warranty })

function templateInput(p: any, s: any, extra: Record<string, unknown> = {}) {
  return {
    number: p.number, kind: p.kind, title: p.title, subtitle: p.subtitle, customer: p.customer, site: p.site, gc: p.gc, permitted: p.permitted,
    preparedBy: p.prepared_by, difficulty: p.difficulty, overview: p.overview, scope: p.scope, groups: p.groups, notes: p.notes,
    exclusions: p.exclusions, discount: p.discount, settings: p.settings || settingsForTemplate(s, p),
    date: p.sent_date || pacificToday(), sentDate: p.sent_date, validUntil: p.valid_until, attachments: p.__att || [], choice: p.accepted_choice || undefined, ...extra,
  }
}
// Either/or options on a built proposal: [{ label, title, total }] (empty when there's one price).
const choicesOf = (p: any, s: any) => p.upload_path ? [] : computeProposal(templateInput({ ...p, accepted_choice: null }, s)).choices.map((x: any) => ({ label: x.label, title: x.title, total: x.total }))
const priceText = (p: any, s: any, total: number) => { const ch = choicesOf(p, s); return ch.length ? ch.map((x: any) => `${x.label} ${money(x.total)}`).join(" or ") : money(total) }
async function signatures() {
  const { data } = await db.from("offer_signatures").select("signer,data_url")
  return Object.fromEntries((data || []).map((r: any) => [r.signer, r.data_url]))
}
async function renderPdf(html: string) {
  const key = Deno.env.get("OFFER_PDF_KEY") || await getSecret("pdf_key")
  const r = await fetch(`${SITE}/api/pdf`, { method: "POST", headers: { "Content-Type": "application/json", "x-pdf-key": key }, body: JSON.stringify({ html }) })
  if (!r.ok) throw new Error(`PDF service error (${r.status}).`)
  return new Uint8Array(await r.arrayBuffer())
}
async function upload(path: string, bytes: Uint8Array, contentType: string) {
  const { error } = await db.storage.from("proposals").upload(path, bytes, { contentType, upsert: true })
  if (error) throw new Error("Couldn't save the file: " + error.message)
}
async function download(path: string) {
  const { data, error } = await db.storage.from("proposals").download(path)
  if (error || !data) throw new Error("Couldn't load the saved file.")
  return new Uint8Array(await data.arrayBuffer())
}
const fileName = (p: any, signed: boolean) => `${signed ? "Accepted " : ""}Empire Electric Proposal ${p.number} - ${p.customer?.company || p.customer?.name || ""}.pdf`.replace(/[\\/:*?"<>|]/g, "").replace(/\s+-\s*\.pdf$/, ".pdf")

// ─── attachments ───
const ATTACH_MAX = 15 * 1024 * 1024       // per file
const EMAIL_MAX = 18 * 1024 * 1024        // everything attached to one email
const BLOCKED_EXT = /\.(exe|bat|cmd|com|msi|js|vbs|ps1|sh|scr|jar|app|dmg)$/i
const forCustomer = (p: any) => (p.attachments || []).filter((a: any) => a.customer !== false)
async function attachmentFiles(p: any, room: number) {
  // Customer attachments for an email, as long as they fit; the rest are left to the accept page links.
  const out: { filename: string; content: Uint8Array; type: string }[] = []
  let used = 0, skipped = 0
  for (const a of forCustomer(p)) {
    if (used + Number(a.size || 0) > room) { skipped++; continue }
    try { const bytes = await download(a.path); used += bytes.length; out.push({ filename: a.name, content: bytes, type: a.type || "application/octet-stream" }) }
    catch { skipped++ }
  }
  return { files: out, skipped }
}
const IMAGE_RE = /^image\/(png|jpe?g|gif|webp)$/i
// Attachments for the template, with signed URLs for the images that print in the proposal.
async function attachList(p: any, seconds = 60 * 60 * 24 * 7) {
  return await Promise.all(forCustomer(p).map(async (a: any) => ({
    name: a.name, type: a.type, customer: true, group: a.group || "", caption: a.caption || "",
    url: IMAGE_RE.test(a.type || "") ? (await db.storage.from("proposals").createSignedUrl(a.path, seconds)).data?.signedUrl || "" : "",
  })))
}
// Claude content blocks for the estimator and for placing an attachment (images and PDFs it can read).
function fileBlock(type: string, bytes: Uint8Array) {
  if (IMAGE_RE.test(type) && bytes.length <= 4_500_000) return { type: "image", source: { type: "base64", media_type: type.toLowerCase().replace("jpg", "jpeg"), data: b64(bytes) } }
  if (/pdf/i.test(type) && bytes.length <= 12_000_000) return { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(bytes) } }
  return null
}
// Which price group does a new attachment belong to? Claude looks at the file and the group names;
// without a key or on any error, fall back to matching words in the file name.
async function placeAttachment(p: any, name: string, type: string, bytes: Uint8Array) {
  const groups = (p.groups || []).map((g: any) => String(g.name || "")).filter(Boolean)
  const byName = () => {
    const words = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2)
    let best = "", score = 0
    for (const g of groups) { const s = words.filter((w) => g.toLowerCase().includes(w)).length; if (s > score) { score = s; best = g } }
    return { group: best, caption: "" }
  }
  if (!groups.length) return { group: "", caption: "" }
  const key = await getSecret("anthropic_api_key")
  if (!key) return byName()
  try {
    const block = fileBlock(type, bytes)
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-haiku-5-5", max_tokens: 400,
        tools: [{ name: "place", description: "Say which price group of the proposal this file supports.", input_schema: { type: "object", properties: {
          group: { type: "string", enum: [...groups, "General"], description: "The price group this file shows or documents, or General if it covers the whole job or none fits" },
          caption: { type: "string", description: "Short customer-facing caption for the file, under 80 characters, e.g. 'Display cabinet: LED channel under each shelf'" },
        }, required: ["group", "caption"] } }],
        tool_choice: { type: "tool", name: "place" },
        system: "You file attachments (photos, plans, spec sheets) into an electrical contractor's proposal. Pick the one price group the file belongs to.",
        messages: [{ role: "user", content: [
          ...(block ? [block] : []),
          { type: "text", text: `Proposal: ${p.title || ""}\nFile name: ${name}\nPrice groups:\n${groups.map((g: string) => "- " + g).join("\n")}${block ? "" : "\n(The file itself can't be shown; go by its name.)"}` },
        ] }],
      }),
    })
    const j = await r.json()
    const out = (j.content || []).find((c: any) => c.type === "tool_use")?.input
    if (!r.ok || !out) return byName()
    return { group: out.group === "General" ? "" : groups.includes(out.group) ? out.group : "", caption: String(out.caption || "").slice(0, 120) }
  } catch { return byName() }
}

// ─── Gmail ───────────────────────────────────────────────────────────────────
// Two connections share one Google app: "main" (admin@, set up in Offers → Email setup) sends offers,
// staff notices, and walkthrough proposals; "leads" (info@, Proposals → Settings → Lead inbox) is read
// by the inbox bot and answers email leads in their original thread.
type Account = "main" | "leads"
const PREFIX: Record<Account, string> = { main: "gmail_", leads: "leads_" }
// The leads (info@) connection may use its own Google app; if none is saved it shares admin@'s.
async function googleClient(account: Account = "main") {
  if (account === "leads") {
    const [id, secret] = await Promise.all([getSecret("leads_client_id"), getSecret("leads_client_secret")])
    if (id && secret) return { id, secret, own: true }
  }
  const [id, secret] = await Promise.all([getSecret("gmail_client_id"), getSecret("gmail_client_secret")])
  return { id, secret, own: false }
}
async function gmailToken(account: Account = "main") {
  const [{ id, secret }, refresh] = await Promise.all([googleClient(account), getSecret(PREFIX[account] + "refresh_token")])
  if (!id || !secret || !refresh) throw new Error(account === "main" ? "Email isn't connected. Connect it in Offers → Email setup." : "The lead inbox isn't connected. Connect it in Proposals → Settings.")
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }) })
  const j = await r.json()
  if (!r.ok || !j.access_token) throw new Error("Couldn't sign in to Gmail. Reconnect it in Offers → Email setup.")
  return j.access_token as string
}
const encodeHeader = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(new TextEncoder().encode(s))}?=`
const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n").trimEnd()
async function sendMail(o: { to: string[]; cc?: string[]; subject: string; html: string; text: string; attachments?: { filename: string; content: Uint8Array; type?: string }[]; account?: Account; threadId?: string; inReplyTo?: string }) {
  const account = o.account || "main"
  const from = await getSecret(PREFIX[account] + "email"); const token = await gmailToken(account)
  const mixed = "mix_" + randomToken(12), alt = "alt_" + randomToken(12)
  const enc = (s: string) => wrap76(b64(new TextEncoder().encode(s)))
  const L = [`From: ${encodeHeader("Empire Electric")} <${from}>`, `To: ${o.to.join(", ")}`, ...(o.cc?.length ? [`Cc: ${o.cc.join(", ")}`] : []),
    `Reply-To: ${REPLY_TO}`, ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`] : []), `Subject: ${encodeHeader(o.subject)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${mixed}"`, "",
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", enc(o.text), "",
    `--${alt}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", enc(o.html), "", `--${alt}--`]
  for (const a of o.attachments || []) L.push(`--${mixed}`, `Content-Type: ${a.type || "application/pdf"}; name="${encodeHeader(a.filename)}"`, `Content-Disposition: attachment; filename="${encodeHeader(a.filename)}"`, "Content-Transfer-Encoding: base64", "", wrap76(b64(a.content)), "")
  L.push(`--${mixed}--`, "")
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw: b64url(new TextEncoder().encode(L.join("\r\n"))), ...(o.threadId ? { threadId: o.threadId } : {}) }) })
  if (!r.ok) { console.error("gmail", r.status, await r.text()); throw new Error("Gmail refused the message.") }
}
function emailHtml(title: string, body: string) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f4f4f1;font-family:Arial,Helvetica,sans-serif;color:#202624">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f1;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#000;padding:18px 24px"><img src="${SITE}/offers/logo-email.png" alt="Empire Electric" width="170" style="display:block;border:0"></td></tr>
<tr><td style="padding:26px 28px 8px"><div style="font-size:20px;font-weight:bold;margin-bottom:14px">${title}</div>${body}</td></tr>
<tr><td style="padding:18px 28px 26px;font-size:12px;color:#6b736f;border-top:1px solid #eee">Empire Electric &amp; Integrated Technologies · 19 Glen Carran Circle, Sparks, NV 89431 · ${REPLY_TO}</td></tr>
</table></td></tr></table></body></html>`
}
const btn = (href: string, label: string) => `<p style="margin:22px 0"><a href="${href}" style="background:#4AA04A;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:8px;display:inline-block">${label}</a></p>`
const P = (t: string) => `<p style="font-size:15px;line-height:1.55">${t}</p>`

async function notifyStaff(to: string, subject: string, lines: string[], id: string) {
  try {
    await sendMail({ to: [to], subject, text: lines.join("\n\n") + `\n\nOpen it: ${hubLink(id)}`, html: emailHtml(subject, lines.map((l) => P(esc(l))).join("") + btn(hubLink(id), "Open in Empire Hub")) })
  } catch (e) { console.error("notify failed", e) }
}

// ─── AI drafting ─────────────────────────────────────────────────────────────
// 8,000 was too small: on a 2026-12-04 commercial TI the model spent up to 7,100 tokens thinking and the
// write_proposal call was cut off. 20,000 leaves room for both and stays under the non-streaming limit.
const AI_MAX_TOKENS = 20000
const PROPOSAL_TOOL = {
  name: "write_proposal",
  description: "Return the complete proposal. Quantities and descriptions only for labor; the server prices everything.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" }, subtitle: { type: "string" },
      kind: { type: "string", enum: ["residential", "commercial"] },
      difficulty: { type: "number", enum: [1, 1.15, 1.3, 1.5] },
      overview: { type: "array", items: { type: "string" }, description: "1-2 short customer-facing paragraphs" },
      scope: { type: "array", items: { type: "string" }, description: "Customer-facing bullets of what's included, max 14, each under 70 characters" },
      groups: {
        type: "array", description: "Customer-facing price groups (max 9). Each holds the internal lines that make it up.",
        items: {
          type: "object", properties: {
            name: { type: "string" },
            choice: { type: "string", description: "Either/or pricing: when the request wants separate prices to choose between (e.g. repair vs replace), put each alternative's groups under a label like \"Option 1\", \"Option 2\". Leave empty for work included in every option." },
            option: { type: "boolean", description: "true for an optional add-on: priced on the proposal but never in a total (e.g. extra work the customer may add)" },
            lines: {
              type: "array", items: {
                type: "object", properties: {
                  type: { type: "string", enum: ["labor", "material", "other"] },
                  code: { type: "string", description: "labor: a labor unit code from the list" },
                  sku: { type: "string", description: "material: an inventory SKU from the list, when one fits" },
                  desc: { type: "string" },
                  qty: { type: "number" },
                  unit: { type: "string" },
                  hours_each: { type: "number", description: "labor only, ONLY when no listed code fits: your hours per unit estimate" },
                  est_hd_price: { type: "number", description: "material not in inventory: your best estimate of the current Home Depot unit price" },
                  price: { type: "number", description: "other only: unit price (permit allowance, rental, etc.)" },
                },
                required: ["type", "desc", "qty"],
              },
            },
          }, required: ["name", "lines"],
        },
      },
      notes: { type: "array", items: { type: "string" }, description: "Customer-facing allowance notes (max 3)" },
      exclusions: { type: "array", items: { type: "string" } },
      assumptions: { type: "array", items: { type: "string" }, description: "Internal: assumptions you made that the team should verify" },
      questions: { type: "array", items: { type: "string" }, description: "Internal: questions to ask the customer before pricing is firm" },
      // Last on purpose: the note to the team is written after the groups, so it can only describe numbers that exist.
      reply: { type: "string", description: "Short note to the Empire team: what you did or changed, and anything they should check. Plain language, 1-4 sentences. Don't quote totals; the hub shows them." },
    },
    required: ["title", "kind", "difficulty", "overview", "scope", "groups", "exclusions", "assumptions", "questions", "reply"],
  },
}

function systemPrompt(s: any, units: any[], items: any[]) {
  const unitList = units.map((u) => `${u.code} | ${u.description} | per ${u.unit} | ${u.hours} hr`).join("\n")
  const itemList = items.map((i) => `${i.sku} | ${describe(i)} | ${i.unit || "ea"}${Number(i.sell_price) > 0 ? ` | HD $${i.sell_price}` : ""}${Number(i.unit_cost) > 0 ? ` | cost $${i.unit_cost}` : ""}`).join("\n")
  return `You are the estimator for Empire Electric & Integrated Technologies, a licensed (C-2) electrical and low-voltage contractor in Sparks/Reno, Nevada, serving homeowners and general contractors. You turn job walkthrough notes or customer emails into a proposal.

How pricing works (the server does all math; you only choose items and quantities):
- Labor: use a labor unit CODE from the list with a quantity. Prefer the company short codes (LTG-, DEV-, CKT-, DEMO-, OCC-, PNL-, GEN-) when they fit; they are our own production rates. Hours per unit are already set. Convert counts or footage to the listed unit before setting qty (250 ft with a per 100 ft unit is qty 2.5). Only if nothing fits, give hours_each and keep it realistic for one electrician.
- Difficulty factor multiplies all labor: 1 = new work/open framing, 1.15 = finished space, 1.3 = old work/occupied/tight access, 1.5 = plaster, attic/crawl, heavy fishing.
- Materials: prefer an inventory SKU. If nothing fits, describe the item and give est_hd_price (your best current Home Depot unit price). Include wire, boxes, connectors, breakers, fittings in realistic quantities.
- Other: permits (use a $250 allowance for typical residential permits unless told otherwise), equipment rental, disposal.
- Labor rate is $${s.labor_rate}/hr. No sales tax. Never write prices in text.

Writing:
- Customer-facing text is plain, confident, specific, and short. No hype. Group lines into clear customer-facing groups (e.g. "Kitchen lighting (6 recessed)").
- Two kinds of extra pricing:
  * Either/or options (the request asks for two prices, "price it both ways", repair vs replace): give each alternative's groups a choice label ("Option 1", "Option 2"). Each option gets its own total and the customer picks one when signing. Work done either way goes in groups with no choice label. Name the groups plainly (e.g. "Restore 55 fixtures to four lamps"); the label is added for you. Never mark an either/or option as option: true.
  * Optional add-ons (extra work the customer may add on top, e.g. LED cabinet lighting): their own group with option: true. They are priced but never in a total.
- List real exclusions (drywall finish/paint, fixtures by others, utility fees, unforeseen code corrections, etc.).
- Put every guess in assumptions and anything that changes price in questions. If the request lacks the information to price a part, price a reasonable allowance and say so in notes and assumptions.
- When revising, apply the team's instruction exactly and keep everything else unless it conflicts.
- Keep it compact: one line per real item (no more than about 60 lines in all), short descriptions, and don't think through every line at length. Call write_proposal once with the complete draft.

LABOR UNITS (code | description | unit | hours per unit):
${unitList}

INVENTORY (sku | item | unit | Home Depot price | our cost):
${itemList}`
}

async function runDraft(id: string, me: any, instruction: string, opts: { autoSubmit?: boolean } = {}) {
  const s = await loadSettings()
  const { data: p } = await db.from("proposals").select("*").eq("id", id).single()
  try {
    const key = await getSecret("anthropic_api_key")
    if (!key) throw new Error("Add the Anthropic API key in Proposals → Settings first.")
    const existingCodes = [...new Set<string>((p.groups || []).flatMap((group: any) =>
      (group.lines || []).filter((line: any) => line.type === "labor" && line.code).map((line: any) => String(line.code).toUpperCase())
    ))]
    const jobText = [instruction, p.title, p.walk_notes, p.lead?.subject, p.lead?.body,
      ...(p.groups || []).flatMap((group: any) => [group.name, ...(group.lines || []).map((line: any) => line.desc)]),
    ].filter(Boolean).join("\n")
    const [labor, inventory] = await Promise.all([
      db.rpc("find_proposal_labor_units", { job_text: jobText, existing_codes: existingCodes }),
      db.from("inv_items").select("sku,name,size_rating,configuration,unit,unit_cost,sell_price").eq("active", true).order("sku"),
    ])
    if (labor.error) throw new Error("Labor catalog lookup failed: " + labor.error.message)
    if (inventory.error) throw new Error("Inventory lookup failed: " + inventory.error.message)
    const units = labor.data || [], items = inventory.data || []
    const current = (p.groups || []).length ? JSON.stringify({ title: p.title, subtitle: p.subtitle, kind: p.kind, difficulty: p.difficulty, overview: p.overview, scope: p.scope, groups: p.groups, notes: p.notes, exclusions: p.exclusions, assumptions: p.assumptions, questions: p.questions }) : ""
    const history = (p.ai_log || []).slice(-8).map((m: any) => `${m.who}: ${m.text}`).join("\n")
    const user = [
      `Customer: ${JSON.stringify(p.customer || {})}`,
      p.site?.address ? `Job site: ${JSON.stringify(p.site)}` : "",
      p.gc ? `General contractor: ${p.gc}` : "",
      `Prepared by: ${(PREPARERS as any)[p.prepared_by]?.name || "Jacob DePaoli"}`,
      p.lead ? `Customer email (lead):\nFrom: ${p.lead.from}\nSubject: ${p.lead.subject}\n\n${p.lead.body || ""}` : "",
      p.walk_notes ? `Walkthrough notes:\n${p.walk_notes}` : "",
      current ? `Current proposal (JSON):\n${current}` : "",
      history ? `Conversation so far:\n${history}` : "",
      instruction ? `Instruction from the team: ${instruction}` : (current ? "Re-check and improve the proposal." : "Write the proposal."),
    ].filter(Boolean).join("\n\n")

    // Photos, plans and spec sheets attached to the proposal (up to 6 the model can read).
    const files: any[] = []
    for (const a of (p.attachments || []).slice(0, 12)) {
      if (files.length >= 6) break
      try { const blk = fileBlock(a.type || "", await download(a.path)); if (blk) files.push(blk, { type: "text", text: `Attachment above: ${a.name}${a.group ? ` (filed under "${a.group}")` : ""}${a.caption ? `: ${a.caption}` : ""}` }) } catch { /* skip */ }
    }
    const fileNote = (p.attachments || []).length ? `\n\nAttachments on this proposal: ${(p.attachments || []).map((a: any) => a.name + (a.group ? ` [${a.group}]` : "")).join("; ")}. Use the ones shown above for counts, sizes and conditions. Keep each attachment's price group name unchanged unless the instruction says otherwise, so the photos stay with their section.` : ""
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: s.ai_model || "claude-opus-5-5", max_tokens: AI_MAX_TOKENS,
        system: [{ type: "text", text: systemPrompt(s, units || [], items || []), cache_control: { type: "ephemeral" } }],
        tools: [PROPOSAL_TOOL], tool_choice: { type: "auto" },
        messages: [{ role: "user", content: [...files, { type: "text", text: user + fileNote + "\n\nReturn the proposal by calling write_proposal with the completed draft." }] }],
      }),
    })
    const j = await r.json()
    if (!r.ok) throw new Error(j?.error?.message ? `AI error: ${j.error.message}` : `AI error (${r.status}).`)
    // A reply cut off at the token limit still parses, but with groups missing; that used to save a $0 draft with no error.
    if (j.stop_reason === "max_tokens") throw new Error(`The estimator ran out of room before finishing (${j.usage?.output_tokens || "?"} tokens). Nothing was changed. Try again, or ask for fewer, larger line items.`)
    const out = (j.content || []).find((c: any) => c.type === "tool_use")?.input
    if (!out) throw new Error("The AI didn't return a proposal. Try again.")
    if (!Array.isArray(out.groups) || !out.groups.some((g: any) => Array.isArray(g?.lines) && g.lines.length)) throw new Error("The estimator returned no price lines. Nothing was changed. Try again.")

    // Resolve codes and SKUs against our own data; the AI never sets our prices.
    const unitMap = new Map((units || []).map((u: any) => [u.code.toUpperCase(), u]))
    const itemMap = new Map((items || []).map((i: any) => [String(i.sku).toUpperCase(), i]))
    const groups = (out.groups || []).map((g: any) => ({
      name: String(g.name || "").slice(0, 90),
      ...(g.option ? { option: true } : g.choice ? { choice: String(g.choice).trim().slice(0, 30) } : {}),
      lines: (g.lines || []).map((l: any) => {
        const base = { type: l.type, desc: String(l.desc || ""), qty: Number(l.qty) || 0, unit: l.unit || "" }
        if (l.type === "labor") {
          const u: any = l.code && unitMap.get(String(l.code).toUpperCase())
          return u ? { ...base, code: u.code, unit: u.unit, hoursEach: Number(u.hours) } : { ...base, hoursEach: Number(l.hours_each) || 0, custom: true }
        }
        if (l.type === "material") {
          const it: any = l.sku && itemMap.get(String(l.sku).toUpperCase())
          if (it) return { ...base, sku: it.sku, desc: describe(it), unit: it.unit || base.unit, depot: Number(it.sell_price) || 0, cost: Number(it.unit_cost) || 0 }
          return { ...base, depot: Number(l.est_hd_price) || 0, est: true }
        }
        return { ...base, price: Number(l.price) || 0 }
      }),
    }))
    const next = {
      title: out.title || p.title, subtitle: out.subtitle || "", kind: out.kind || p.kind, difficulty: Number(out.difficulty) || 1,
      overview: out.overview || [], scope: out.scope || [], groups, notes: out.notes || [], exclusions: out.exclusions || [],
      assumptions: out.assumptions || [], questions: out.questions || [],
    }
    const total = computeProposal({ ...next, settings: settingsForTemplate(s, p) }).total
    // If a revision renamed or removed the group an attachment was filed under, file it again.
    const names = new Set(groups.map((g: any) => g.name))
    const { data: curAtt } = await db.from("proposals").select("attachments").eq("id", id).single()
    let attachments = curAtt?.attachments || []
    if (attachments.some((a: any) => a.group && !names.has(a.group))) {
      attachments = await Promise.all(attachments.map(async (a: any) => {
        if (!a.group || names.has(a.group)) return a
        try { const placed = await placeAttachment({ ...p, ...next }, a.name, a.type || "", await download(a.path)); return { ...a, group: placed.group, caption: a.caption || placed.caption } } catch { return { ...a, group: "" } }
      }))
      await db.from("proposals").update({ attachments }).eq("id", id)
    }
    const log = [...(p.ai_log || [])]
    if (instruction) log.push({ who: me.name, text: instruction, at: new Date().toISOString() })
    log.push({ who: "Estimator", text: out.reply || "Done.", at: new Date().toISOString(), usage: j.usage })
    await db.from("proposals").update({ ...next, total, ai_log: log, ai_busy: false, last_error: null }).eq("id", id)
    if (opts.autoSubmit && p.source === "email" && p.status === "draft") await submitLead({ ...p, ...next, total })
  } catch (e) {
    const log = [...(p?.ai_log || [])]
    if (instruction) log.push({ who: me.name, text: instruction, at: new Date().toISOString() })
    await db.from("proposals").update({ ai_busy: false, ai_log: log, last_error: (e as Error).message }).eq("id", id)
  }
}

// ─── workflow ────────────────────────────────────────────────────────────────
function readyProblems(p: any) {
  const m: string[] = []
  if (p.upload_path) { if (!(Number(p.total) > 0)) m.push("the proposal total") }
  else if (!(p.groups || []).length) m.push("add pricing (draft it with AI or add lines)")
  if (p.source === "upload" && !p.upload_path) m.push("upload the proposal PDF")
  if (!EMAIL_RE.test(p.customer?.email || "")) m.push("customer email")
  if (!p.title) m.push("title")
  return m
}

async function sendProposal(p: any, me: any) {
  const s = await loadSettings()
  const sigs = await signatures()
  const sentDate = pacificToday()
  const settings = settingsForTemplate(s, p)
  const row = { ...p, sent_date: sentDate, valid_until: addDaysISO(sentDate, s.valid_days), settings, token: p.token || randomToken(), __att: await attachList(p, 60 * 60) }
  // Uploaded proposals go out exactly as uploaded, at the total typed in the hub.
  const total = p.upload_path ? Math.round(Number(p.total) || 0) : computeProposal({ ...templateInput(row, s) }).total
  const pdf = p.upload_path ? await download(p.upload_path) : await renderPdf(renderProposalHTML(templateInput(row, s), proposalAssets(SITE, sigs)))
  const path = `${p.id}/proposal.pdf`
  await upload(path, pdf, "application/pdf")
  const c = row.customer || {}
  const greet = (c.contact_name || c.name || "").split(" ")[0] || "there"
  const extra = await attachmentFiles(row, EMAIL_MAX - pdf.length)
  const attachNote = forCustomer(row).length ? (extra.skipped ? `Supporting documents are on your proposal page (${forCustomer(row).length} file${forCustomer(row).length === 1 ? "" : "s"}).` : `Supporting documents are attached too.`) : ""
  const html = emailHtml(`Your proposal from Empire Electric`, P(`Hi ${esc(greet)},`) +
    P(`Thank you for the opportunity. Your proposal for <b>${esc(row.title)}</b> is attached. ${choicesOf(row, s).length ? `It has ${choicesOf(row, s).length} options to choose from: <b>${esc(priceText(row, s, total))}</b>. It's` : `The total is <b>${money(total)}</b>, and it's`} valid through ${esc(longDate(row.valid_until))}.`) + (attachNote ? P(esc(attachNote)) : "") +
    P("You can review it and accept online here:") + btn(acceptLink(row.token), "Review and accept") +
    P(`Questions or changes? Just reply to this email.`) + P("Thank you,<br>Empire Electric"))
  const text = `Hi ${greet},\n\nThank you for the opportunity. Your proposal for ${row.title} is attached. ${choicesOf(row, s).length ? `Options: ${priceText(row, s, total)}.` : `The total is ${money(total)}.`} Valid through ${longDate(row.valid_until)}.${attachNote ? " " + attachNote : ""}\n\nReview and accept online: ${acceptLink(row.token)}\n\nQuestions or changes? Just reply to this email.\n\nThank you,\nEmpire Electric`
  const lead = row.source === "email" ? row.lead : null
  const inThread = !!(lead?.thread_id && await getSecret("leads_refresh_token"))
  await sendMail({
    to: [c.email], html, text, attachments: [{ filename: fileName(row, false), content: pdf }, ...extra.files],
    subject: inThread ? (/^re:/i.test(lead.subject || "") ? lead.subject : `Re: ${lead.subject || row.title}`) : `Proposal ${row.number}: ${row.title}`,
    ...(inThread ? { account: "leads" as Account, threadId: lead.thread_id, inReplyTo: lead.message_id } : {}),
  })
  await db.from("proposals").update({
    status: "sent", stage: null, token: row.token, sent_at: new Date().toISOString(), sent_by: me.id, sent_date: sentDate,
    valid_until: row.valid_until, settings, total, sent_pdf_path: path, last_error: null,
  }).eq("id", p.id)
}

async function staffAction(me: any, s: any, b: any) {
  const id = String(b.id || "")
  const { data: p } = await db.from("proposals").select("*").eq("id", id).maybeSingle()
  if (!p) return json({ error: "Proposal not found." }, 404)
  const jacob = await db.from("employees").select("email,name").eq("is_super", true).limit(1).maybeSingle()
  const jacobEmail = jacob.data?.email || "jacob@empireelectricnv.com"
  const firstApprover = s.first_approver ? (await db.from("employees").select("id,email,name").eq("id", s.first_approver).maybeSingle()).data : null

  switch (b.action) {
    case "upload_pdf": {
      // A proposal built outside the hub: store the PDF as-is. Body: { id, filename, data: base64 PDF }.
      if (!["draft", "review"].includes(p.status)) return json({ error: "Sent proposals can't be changed. Duplicate it instead." }, 400)
      const raw = String(b.data || "").replace(/^data:[^,]*,/, "")
      if (!raw) return json({ error: "Pick a PDF to upload." }, 400)
      if (raw.length > 20_000_000) return json({ error: "That PDF is too large (15 MB max)." }, 400)
      let bytes: Uint8Array
      try { bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)) } catch { return json({ error: "Couldn't read that file." }, 400) }
      if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") return json({ error: "That file isn't a PDF." }, 400)
      let pages = 0
      try { pages = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount() } catch { return json({ error: "That PDF couldn't be opened. Re-save it and try again." }, 400) }
      const path = `${id}/uploaded.pdf`
      await upload(path, bytes, "application/pdf")
      const name = String(b.filename || "proposal.pdf").replace(/[\\/:*?"<>|]/g, "").slice(0, 160)
      const log = [...(p.ai_log || []), { who: me.name, text: `Uploaded ${name} (${pages} page${pages === 1 ? "" : "s"}).`, at: new Date().toISOString(), kind: "note" }]
      await db.from("proposals").update({ upload_path: path, upload_name: name, ai_log: log, last_error: null }).eq("id", id)
      return json({ ok: true, pages })
    }
    case "add_attachment": {
      // Plans, photos, spec sheets. Body: { id, filename, type, data: base64 }. Allowed until the proposal is accepted.
      if (["accepted", "void", "declined"].includes(p.status)) return json({ error: "This proposal is closed." }, 400)
      const name = String(b.filename || "file").replace(/[\\/:*?"<>|]/g, "").trim().slice(0, 160) || "file"
      if (BLOCKED_EXT.test(name)) return json({ error: "That type of file can't be attached." }, 400)
      const raw = String(b.data || "").replace(/^data:[^,]*,/, "")
      if (!raw) return json({ error: "Pick a file to attach." }, 400)
      if (raw.length > Math.ceil(ATTACH_MAX * 4 / 3) + 4) return json({ error: `${name} is over 15 MB.` }, 400)
      let bytes: Uint8Array
      try { bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)) } catch { return json({ error: "Couldn't read that file." }, 400) }
      if ((p.attachments || []).length >= 20) return json({ error: "20 attachments max per proposal." }, 400)
      const type = String(b.type || "").slice(0, 120) || "application/octet-stream"
      const path = `${id}/attachments/${randomToken(6)}-${name.replace(/[^A-Za-z0-9._-]+/g, "_")}`
      await upload(path, bytes, type)
      const placed = await placeAttachment(p, name, type, bytes)
      const entry = { path, name, size: bytes.length, type, customer: b.customer !== false, group: placed.group, caption: placed.caption, by: me.name, at: new Date().toISOString() }
      // Re-read so two uploads at once don't overwrite each other.
      const { data: cur } = await db.from("proposals").select("attachments").eq("id", id).single()
      await db.from("proposals").update({ attachments: [...(cur?.attachments || []), entry] }).eq("id", id)
      return json({ ok: true, attachment: entry })
    }
    case "remove_attachment": {
      if (["accepted", "void", "declined"].includes(p.status)) return json({ error: "This proposal is closed." }, 400)
      const path = String(b.path || "")
      const a = (p.attachments || []).find((x: any) => x.path === path)
      if (!a) return json({ error: "Attachment not found." }, 404)
      await db.storage.from("proposals").remove([path])
      await db.from("proposals").update({ attachments: (p.attachments || []).filter((x: any) => x.path !== path) }).eq("id", id)
      return json({ ok: true })
    }
    case "set_attachment": {
      if (["accepted", "void", "declined"].includes(p.status)) return json({ error: "This proposal is closed." }, 400)
      const path = String(b.path || "")
      const patch: Record<string, unknown> = {}
      if ("customer" in b) patch.customer = !!b.customer
      if ("group" in b) patch.group = String(b.group || "").slice(0, 90)
      if ("caption" in b) patch.caption = String(b.caption || "").slice(0, 120)
      await db.from("proposals").update({ attachments: (p.attachments || []).map((x: any) => x.path === path ? { ...x, ...patch } : x) }).eq("id", id)
      return json({ ok: true })
    }
    case "remove_upload": {
      if (!["draft", "review"].includes(p.status)) return json({ error: "Sent proposals can't be changed." }, 400)
      if (p.upload_path) await db.storage.from("proposals").remove([p.upload_path])
      await db.from("proposals").update({ upload_path: null, upload_name: null }).eq("id", id)
      return json({ ok: true })
    }
    case "ai_draft": {
      if (p.source === "upload" || p.upload_path) return json({ error: "This proposal is an uploaded PDF. Remove the PDF to draft one with the estimator." }, 400)
      if (!["draft", "review"].includes(p.status)) return json({ error: "Sent proposals can't be changed. Duplicate it instead." }, 400)
      if (p.ai_busy) return json({ error: "The estimator is already working on this one." }, 409)
      await db.from("proposals").update({ ai_busy: true, last_error: null }).eq("id", id)
      // @ts-ignore EdgeRuntime is provided by Supabase
      EdgeRuntime.waitUntil(runDraft(id, me, String(b.instruction || "").slice(0, 4000)))
      return json({ ok: true, started: true })
    }
    case "submit": {
      if (p.status !== "draft") return json({ error: "Only drafts can be submitted." }, 400)
      const miss = readyProblems(p)
      if (miss.length) return json({ error: `Before submitting: ${miss.join(", ")}.` }, 400)
      const stage = p.source === "email" ? "first" : "final"
      await db.from("proposals").update({ status: "review", stage, submitted_at: new Date().toISOString() }).eq("id", id)
      const to = stage === "first" ? firstApprover?.email : jacobEmail
      if (to) await notifyStaff(to, `Approval needed: ${p.number} ${p.title}`, [`${me.name} submitted proposal ${p.number} (${p.title}) for ${p.customer?.company || p.customer?.name || "a customer"}.`, `Total: ${money(p.total)}.`], id)
      return json({ ok: true })
    }
    case "approve": {
      if (p.status !== "review") return json({ error: "This proposal isn't waiting for approval." }, 400)
      if (p.stage === "first") {
        if (!(me.is_super || me.id === s.first_approver)) return json({ error: "Waiting on the first approver." }, 403)
        await db.from("proposals").update({ stage: "final", first_approved_by: me.id, first_approved_at: new Date().toISOString() }).eq("id", id)
        if (!me.is_super) await notifyStaff(jacobEmail, `Final approval needed: ${p.number} ${p.title}`, [`${me.name} approved proposal ${p.number} (${p.title}). It's waiting for your final approval before it goes to the customer.`, `Total: ${money(p.total)}.`], id)
        if (!me.is_super) return json({ ok: true })
      }
      if (!me.is_super) return json({ error: "Only Jacob gives final approval." }, 403)
      const miss = readyProblems(p)
      if (miss.length) return json({ error: `Before sending: ${miss.join(", ")}.` }, 400)
      await db.from("proposals").update({ final_approved_by: me.id, final_approved_at: new Date().toISOString(), status: "approved" }).eq("id", id)
      try { await sendProposal({ ...p, status: "approved" }, me); return json({ ok: true, sent: true }) }
      catch (e) { await db.from("proposals").update({ last_error: (e as Error).message }).eq("id", id); return json({ error: (e as Error).message }, 500) }
    }
    case "return": {
      if (p.status !== "review") return json({ error: "Nothing to send back." }, 400)
      const note = String(b.note || "").trim().slice(0, 2000)
      const log = [...(p.ai_log || []), { who: me.name, text: `Sent back for changes${note ? ": " + note : "."}`, at: new Date().toISOString(), kind: "note" }]
      await db.from("proposals").update({ status: "draft", stage: null, ai_log: log }).eq("id", id)
      const creator = p.created_by ? (await db.from("employees").select("email").eq("id", p.created_by).maybeSingle()).data : null
      if (creator?.email && creator.email !== me.email) await notifyStaff(creator.email, `Changes requested: ${p.number} ${p.title}`, [`${me.name} sent proposal ${p.number} back for changes.`, note], id)
      return json({ ok: true })
    }
    case "send": {
      if (!me.is_super) return json({ error: "Only Jacob can send directly." }, 403)
      if (!["draft", "review", "approved"].includes(p.status)) return json({ error: "Already sent." }, 400)
      const miss = readyProblems(p)
      if (miss.length) return json({ error: `Before sending: ${miss.join(", ")}.` }, 400)
      try { await sendProposal(p, me); return json({ ok: true, sent: true }) }
      catch (e) { await db.from("proposals").update({ last_error: (e as Error).message }).eq("id", id); return json({ error: (e as Error).message }, 500) }
    }
    case "export_pdf": {
      // Download a PDF at any stage. Accepted → the signed copy; uploaded → the file as uploaded;
      // otherwise rendered now from the current lines, exactly like the emailed PDF (no email sent).
      try {
        let pdf: Uint8Array, name = fileName(p, false)
        if (p.signed_pdf_path) { pdf = await download(p.signed_pdf_path); name = fileName(p, true) }
        else if (p.upload_path) pdf = await download(p.upload_path)
        else if (p.sent_pdf_path && !["draft", "review"].includes(p.status)) pdf = await download(p.sent_pdf_path)
        else {
          if (!(p.groups || []).length) return json({ error: "Add pricing before exporting a PDF." }, 400)
          const today = pacificToday()
          const row = { ...p, settings: p.settings || settingsForTemplate(s, p), valid_until: p.valid_until || addDaysISO(today, s.valid_days), __att: await attachList(p, 60 * 60) }
          pdf = await renderPdf(renderProposalHTML(templateInput(row, s), proposalAssets(SITE, await signatures())))
          if (["draft", "review"].includes(p.status)) name = name.replace(/\.pdf$/, " (draft).pdf")
        }
        const path = `${p.id}/export.pdf`
        await upload(path, pdf, "application/pdf")
        const { data } = await db.storage.from("proposals").createSignedUrl(path, 3600, { download: name })
        const { data: view } = await db.storage.from("proposals").createSignedUrl(path, 3600)
        if (!data?.signedUrl) return json({ error: "Couldn't create the download link." }, 500)
        return json({ url: data.signedUrl, view: view?.signedUrl || data.signedUrl, name })
      } catch (e) { return json({ error: (e as Error).message }, 500) }
    }
    case "resend": {
      if (!["sent", "viewed"].includes(p.status)) return json({ error: "Only sent proposals can be resent." }, 400)
      try {
        const pdf = await download(p.sent_pdf_path)
        const extra = await attachmentFiles(p, EMAIL_MAX - pdf.length)
        await sendMail({ to: [p.customer.email], subject: `Proposal ${p.number}: ${p.title}`, attachments: [{ filename: fileName(p, false), content: pdf }, ...extra.files],
          html: emailHtml("Your proposal from Empire Electric", P(`Here's your proposal for <b>${esc(p.title)}</b> again (${money(p.total)}).`) + btn(acceptLink(p.token), "Review and accept") + P("Thank you,<br>Empire Electric")),
          text: `Here's your proposal for ${p.title} again (${money(p.total)}).\n\nReview and accept: ${acceptLink(p.token)}\n\nThank you,\nEmpire Electric` })
        return json({ ok: true })
      } catch (e) { return json({ error: (e as Error).message }, 500) }
    }
    case "confirm_accept": {
      if (!me.is_super) return json({ error: "Only Jacob can confirm an acceptance." }, 403)
      if (!["sent", "viewed"].includes(p.status)) return json({ error: "Only sent proposals can be accepted." }, 400)
      const at = new Date().toISOString(), who = `${p.reply_flag?.from_name || p.customer?.name || "Customer"} (by email, confirmed by ${me.name})`
      const choices = choicesOf(p, s), chosen = choices.find((x: any) => x.label === String(b.choice || ""))
      if (choices.length && !chosen) return json({ error: "Pick which option the customer accepted." }, 400)
      if (chosen) { p.accepted_choice = chosen.label; p.total = chosen.total }
      const { data: locked } = await db.from("proposals").update({ status: "accepted", accepted_at: at, accepted_name: who, reply_flag: null, ...(chosen ? { accepted_choice: chosen.label, total: chosen.total } : {}) })
        .eq("id", id).in("status", ["sent", "viewed"]).select("id")
      if (!locked?.length) return json({ error: "Already accepted." }, 400)
      const { jobNumber, job, jobErr } = await createJob(p, at, who)
      await db.from("proposals").update({ job_id: job?.id || null, job_number: jobNumber, last_error: jobErr ? "Accepted, but the job couldn't be created: " + jobErr.message : null }).eq("id", id)
      try {
        const lead = p.source === "email" ? p.lead : null
        const inThread = !!(lead?.thread_id && await getSecret("leads_refresh_token"))
        await sendMail({ to: [p.customer.email], subject: `Accepted: Proposal ${p.number}, ${p.title}`,
          html: emailHtml("Thank you, we've got your acceptance", P(`Thanks for accepting proposal ${esc(p.number)} for <b>${esc(p.title)}</b> (${money(p.total)}).`) + P(`Your job number is <b>${esc(jobNumber)}</b>. We'll reach out shortly to schedule the work.`) + P("Empire Electric")),
          text: `Thanks for accepting proposal ${p.number} for ${p.title} (${money(p.total)}).\n\nYour job number is ${jobNumber}. We'll reach out shortly to schedule the work.\n\nEmpire Electric`,
          ...(inThread ? { account: "leads" as Account, threadId: lead.thread_id } : {}) })
      } catch (e) { console.error("accept email", e) }
      return json({ ok: true, jobNumber })
    }
    case "dismiss_flag": {
      await db.from("proposals").update({ reply_flag: null }).eq("id", id)
      return json({ ok: true })
    }
    case "void": {
      if (p.status === "accepted") return json({ error: "Accepted proposals can't be voided." }, 400)
      await db.from("proposals").update({ status: "void", stage: null }).eq("id", id)
      return json({ ok: true })
    }
  }
  return json({ error: "Unknown action." }, 400)
}

// ─── public (customer) ───────────────────────────────────────────────────────
async function byToken(token: string) {
  if (!token || token.length < 30) return null
  const { data } = await db.from("proposals").select("*").eq("token", token).maybeSingle()
  return data
}
const expired = (p: any) => p.valid_until && pacificToday() > p.valid_until

async function nextJobNumber() {
  const [y, m, d] = pacificToday().split("-").map(Number)
  const base = `EENV${String(y).slice(-2)}${m}${String(d).padStart(2, "0")}`
  const { data } = await db.from("jobs").select("job_number").like("job_number", `${base}%`)
  const taken = new Set((data || []).map((r: any) => r.job_number))
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`
  return `${base}-${Date.now() % 1000}`
}

async function publicGet(token: string) {
  const p = await byToken(token)
  if (!p || ["draft", "review", "approved"].includes(p.status)) return json({ error: "This proposal link isn't valid. Please contact Empire Electric." }, 404)
  if (p.status === "void") return json({ error: "This proposal is no longer active. Please contact Empire Electric." }, 410)
  const s = await loadSettings(); const sigs = await signatures()
  if (p.status === "sent") { await db.from("proposals").update({ status: "viewed", viewed_at: new Date().toISOString() }).eq("id", p.id); p.status = "viewed" }
  let html = "", pdfUrl = "", viewUrl = ""
  if (!p.upload_path) p.__att = await attachList(p)
  const signedUrl = async (path: string, dl?: string) => (await db.storage.from("proposals").createSignedUrl(path, 60 * 60 * 24 * 7, dl ? { download: dl } : undefined)).data?.signedUrl || ""
  if (p.upload_path) {
    // Uploaded proposal: the customer reads the PDF itself.
    viewUrl = await signedUrl(p.status === "accepted" && p.signed_pdf_path ? p.signed_pdf_path : (p.sent_pdf_path || p.upload_path))
    if (p.status === "accepted" && p.signed_pdf_path) pdfUrl = await signedUrl(p.signed_pdf_path, fileName(p, true))
  } else if (p.status === "accepted") {
    // Accepted by email (Confirm acceptance) has no drawn signature or signed PDF.
    const sig = p.signature_path ? await download(p.signature_path) : null
    html = renderProposalHTML(templateInput(p, s, sig ? { signed: signedBlock(p, "data:image/png;base64," + b64(sig)) } : {}), proposalAssets(SITE, sigs))
    if (p.signed_pdf_path) pdfUrl = (await db.storage.from("proposals").createSignedUrl(p.signed_pdf_path, 60 * 60 * 24 * 7, { download: fileName(p, true) })).data?.signedUrl || ""
  } else html = renderProposalHTML(templateInput(p, s), proposalAssets(SITE, sigs))
  const attachments = await Promise.all(forCustomer(p).map(async (a: any) => ({ name: a.name, size: a.size, type: a.type, url: await signedUrl(a.path, a.name) })))
  return json({ choices: p.status === "accepted" ? [] : choicesOf(p, s), acceptedChoice: p.accepted_choice || null, attachments, status: p.status, title: p.title, number: p.number, total: p.total, customerName: p.customer?.contact_name || p.customer?.name || "", html, pdfUrl, viewUrl, uploaded: !!p.upload_path, validUntil: p.valid_until, expired: !!expired(p), jobNumber: p.job_number })
}
// Uploaded proposals: the customer's signature goes on an added last page, appended to the PDF they read.
async function withAcceptancePage(original: Uint8Array, page: Uint8Array) {
  const out = await PDFDocument.load(original, { ignoreEncryption: true })
  const add = await PDFDocument.load(page)
  for (const pg of await out.copyPages(add, add.getPageIndices())) out.addPage(pg)
  return new Uint8Array(await out.save())
}
function acceptanceHTML(p: any, sg: any, sigs: Record<string, string>) {
  const a = proposalAssets(SITE, sigs), c = p.customer || {}
  const font = a.fonts.map(([w, u]: any) => `@font-face{font-family:Inter;font-weight:${w};src:url(${u}) format('woff2')}`).join("")
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${font}
@page{size:8.5in 11in;margin:0}html,body{margin:0}body{font-family:Inter,Arial,sans-serif;color:#1c1b17}
.pg{width:816px;height:1056px;padding:0 56px 40px;box-sizing:border-box;display:flex;flex-direction:column}
.band{margin:0 -56px 36px;height:72px;flex-shrink:0;background:#1c1b17;border-bottom:5px solid #4AA04A;padding:0 56px;display:flex;justify-content:space-between;align-items:center}
.band img{height:44px}.band b{color:#fff;font-size:12px;letter-spacing:.18em;font-weight:700}
.k{font-size:12px;font-weight:700;letter-spacing:.18em;color:#3c8a3c;margin-bottom:6px}h1{font-size:30px;margin:0 0 18px;font-weight:800}
p{font-size:14px;line-height:1.6;margin:0 0 12px}.sigs{display:grid;grid-template-columns:2fr 1fr;gap:28px 40px;margin-top:34px}
.sig{height:110px;display:flex;flex-direction:column;justify-content:flex-end}.sig img{max-height:76px;max-width:300px;object-fit:contain;align-self:flex-start}
.ln{border-top:1.5px solid #1c1b17;margin-top:4px}.cap{font-size:12px;color:#6e6c66;margin-top:6px}.dv{font-size:15px;font-weight:600}
.audit{margin-top:30px;background:#f6f7f4;border-top:3px solid #4AA04A;padding:12px 18px;font-size:12px;line-height:1.6;color:#34332e}
.g{flex:1}.foot{flex-shrink:0;border-top:1px solid #dadcd6;padding-top:16px;font-size:12px;color:#6e6c66;display:flex;justify-content:space-between}</style></head><body>
<section class="pg"><div class="band"><img src="${a.logo}" alt="Empire Electric"><b>ACCEPTANCE</b></div>
<div class="k">PROPOSAL ${esc(p.number)}</div><h1>Accepted and signed</h1>
<p>By signing below, ${esc(c.company || c.name || "the customer")} accepts Empire Electric &amp; Integrated Technologies proposal ${esc(p.number)}, <b>${esc(p.title)}</b>, for <b>${money(p.total)}</b>, including the scope, exclusions and terms in the pages above, and authorizes Empire Electric to schedule the work.</p>
<div class="sigs">
<div class="sig"><img src="${sg.signature}" alt=""><div class="ln"></div><div class="cap">Customer signature · ${esc(sg.name)}</div></div>
<div class="sig"><div class="dv">${esc(sg.date)}</div><div class="ln"></div><div class="cap">Date</div></div>
<div class="sig">${sigs.jacob ? `<img src="${sigs.jacob}" alt="">` : ""}<div class="ln"></div><div class="cap">Empire Electric · ${esc(PREPARERS.jacob.name)}</div></div>
<div class="sig"><div class="dv">${esc(p.sent_date || "")}</div><div class="ln"></div><div class="cap">Date</div></div></div>
<div class="audit">Accepted electronically by ${esc(sg.name)}${sg.email ? " (" + esc(sg.email) + ")" : ""} on ${esc(sg.atText)}${sg.ip ? ", IP " + esc(sg.ip) : ""}, through Empire Hub.${sg.jobNumber ? " Job " + esc(sg.jobNumber) + "." : ""}</div>
<div class="g"></div><div class="foot"><div>Empire Electric &amp; Integrated Technologies<br>19 Glen Carran Circle, Sparks, NV 89431</div><div>info@empireelectricnv.com · ${esc(p.number)}</div></div></section></body></html>`
}
function signedBlock(p: any, sig: string) {
  return { signature: sig, name: p.accepted_name, date: new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(p.accepted_at)), atText: pacificStamp(new Date(p.accepted_at)), email: p.customer?.email, ip: p.accepted_ip, jobNumber: p.job_number }
}

async function createJob(p: any, acceptedAt: string, acceptedBy: string) {
  const jobNumber = await nextJobNumber()
  const c = p.customer || {}, site = p.site?.separate && p.site?.address ? p.site : c
  const { data: job, error: jobErr } = await db.from("jobs").insert({
    name: `${jobNumber} · ${c.company || c.name || "Customer"} · ${p.title}`.slice(0, 200), client: c.company || c.name || "",
    address: [site.address, site.city, site.state].filter(Boolean).join(", "), status: "Active", customer_id: p.customer_id || null,
    job_number: jobNumber, notes: `From proposal ${p.number}${p.accepted_choice ? ` (${p.accepted_choice})` : ""}, accepted ${pacificStamp(new Date(acceptedAt))} by ${acceptedBy}. Total ${money(p.total)}.`,
  }).select("id").single()
  if (jobErr) console.error("job insert", jobErr)
  return { jobNumber, job, jobErr }
}

async function publicAccept(req: Request, b: any) {
  const p = await byToken(String(b.token || ""))
  if (!p || !["sent", "viewed"].includes(p.status)) return json({ error: p?.status === "accepted" ? "This proposal is already accepted." : "This proposal can't be accepted. Please contact Empire Electric." }, 400)
  if (expired(p)) return json({ error: "This proposal has expired. Reply to the proposal email and we'll update it." }, 400)
  const name = String(b.name || "").trim().replace(/\s+/g, " ")
  if (!b.consent) return json({ error: "Please agree to sign electronically." }, 400)
  if (name.length < 3) return json({ error: "Please type your full name." }, 400)
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature || ""))
  if (!m || m[1].length < 800) return json({ error: "Please draw your signature." }, 400)
  if (m[1].length > 1_500_000) return json({ error: "Signature image is too large. Clear it and try again." }, 400)
  const sigBytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))
  const s = await loadSettings(); const sigs = await signatures()
  // Proposals with either/or options: the customer accepts one, at that option's total.
  const choices = choicesOf(p, s)
  const chosen = choices.length ? choices.find((x: any) => x.label === String(b.choice || "")) : null
  if (choices.length && !chosen) return json({ error: "Please choose which option you're accepting." }, 400)
  if (chosen) { p.accepted_choice = chosen.label; p.total = chosen.total }
  const acceptedAt = new Date().toISOString()
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null
  try {
    // Lock the row first so a double click can't create two jobs.
    const { data: locked } = await db.from("proposals").update({ status: "accepted", accepted_at: acceptedAt, accepted_name: name, accepted_ip: ip, accepted_ua: (req.headers.get("user-agent") || "").slice(0, 300), reply_flag: null, ...(chosen ? { accepted_choice: chosen.label, total: chosen.total } : {}) })
      .eq("id", p.id).in("status", ["sent", "viewed"]).select("id")
    if (!locked?.length) return json({ error: "This proposal is already accepted." }, 400)
    const c = p.customer || {}
    const { jobNumber, job, jobErr } = await createJob(p, acceptedAt, name)
    const sigPath = `${p.id}/customer-signature.png`
    await upload(sigPath, sigBytes, "image/png")
    const row = { ...p, accepted_at: acceptedAt, accepted_name: name, accepted_ip: ip, job_number: jobNumber, __att: await attachList(p, 60 * 60) }
    const pdf = p.upload_path
      ? await withAcceptancePage(await download(p.sent_pdf_path || p.upload_path), await renderPdf(acceptanceHTML(row, signedBlock(row, b.signature), sigs)))
      : await renderPdf(renderProposalHTML(templateInput(row, s, { signed: signedBlock(row, b.signature) }), proposalAssets(SITE, sigs)))
    const pdfPath = `${p.id}/signed.pdf`
    await upload(pdfPath, pdf, "application/pdf")
    await db.from("proposals").update({ job_id: job?.id || null, job_number: jobNumber, signature_path: sigPath, signed_pdf_path: pdfPath, last_error: jobErr ? "Accepted, but the job couldn't be created: " + jobErr.message : null }).eq("id", p.id)
    try {
      const office = await getSecret("gmail_email")
      await sendMail({ to: [c.email], cc: [REPLY_TO, office].filter((x, i, a) => x && a.indexOf(x) === i), subject: `Accepted: Proposal ${p.number}, ${p.title}`, attachments: [{ filename: fileName(row, true), content: pdf }],
        html: emailHtml("Thank you, your proposal is accepted", P(`Thanks, ${esc(name.split(" ")[0])}. Your accepted proposal for <b>${esc(p.title)}</b> (${money(p.total)}) is attached for your records.`) + P(`Your job number is <b>${esc(jobNumber)}</b>. We'll reach out shortly to schedule the work.`) + P("Empire Electric")),
        text: `Thanks, ${name.split(" ")[0]}. Your accepted proposal for ${p.title} (${money(p.total)}) is attached.\n\nYour job number is ${jobNumber}. We'll reach out shortly to schedule the work.\n\nEmpire Electric` })
    } catch (e) { await db.from("proposals").update({ last_error: "Accepted, but the confirmation email failed: " + (e as Error).message }).eq("id", p.id) }
    const url = (await db.storage.from("proposals").createSignedUrl(pdfPath, 60 * 60 * 24 * 7, { download: fileName(row, true) })).data?.signedUrl || ""
    return json({ ok: true, pdfUrl: url, jobNumber })
  } catch (e) { return json({ error: (e as Error).message || "Something went wrong." }, 500) }
}

async function publicDecline(b: any) {
  const p = await byToken(String(b.token || ""))
  if (!p || !["sent", "viewed"].includes(p.status)) return json({ error: "This proposal can't be changed." }, 400)
  const reason = String(b.reason || "").trim().slice(0, 1000)
  await db.from("proposals").update({ status: "declined", declined_at: new Date().toISOString(), decline_reason: reason || null }).eq("id", p.id)
  try {
    await sendMail({ to: [REPLY_TO], subject: `Declined: Proposal ${p.number}, ${p.title}`, text: `${p.customer?.name || "The customer"} declined proposal ${p.number}.${reason ? "\n\nReason: " + reason : ""}\n\n${hubLink(p.id)}`,
      html: emailHtml("Proposal declined", P(`${esc(p.customer?.name || "The customer")} declined proposal ${esc(p.number)} (${esc(p.title)}).`) + (reason ? P(`<b>Reason:</b> ${esc(reason)}`) : "") + btn(hubLink(p.id), "Open in Empire Hub")) })
  } catch { /* recorded either way */ }
  return json({ ok: true })
}


// ─── Customers tab: email our W-9 / COI (or a customer's documents) as attachments ───
const DOC_LABEL: Record<string, string> = { w9: "W-9", coi: "Certificate of insurance", tax_exempt: "Tax-exempt certificate", contract: "Contract", credit_app: "Credit application", lien_waiver: "Lien waiver", other: "Document" }
const MIME: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", webp: "image/webp", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }
async function sendDocs(me: any, b: any) {
  if (!me.is_admin) return json({ error: "Only admins can send documents." }, 403)
  const to = [...new Set((Array.isArray(b.to) ? b.to : []).map((x: unknown) => String(x).trim().toLowerCase()))].filter((x) => EMAIL_RE.test(x as string)) as string[]
  if (!to.length || to.length > 5) return json({ error: "Enter one to five email addresses." }, 400)
  const ids = (Array.isArray(b.doc_ids) ? b.doc_ids : []).map(String).slice(0, 10)
  const { data: docs } = await db.from("customer_docs").select("*").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"])
  if (!docs?.length) return json({ error: "Pick at least one document." }, 400)
  const attachments: { filename: string; content: Uint8Array; type: string }[] = []
  let total = 0
  for (const d of docs) {
    const { data, error } = await db.storage.from("customer-docs").download(d.file_path)
    if (error || !data) return json({ error: `Couldn't load ${d.title || "a document"}.` }, 500)
    const bytes = new Uint8Array(await data.arrayBuffer()); total += bytes.length
    const ext = (String(d.file_name || d.file_path).split(".").pop() || "pdf").toLowerCase()
    const base = (d.customer_id ? "" : "Empire Electric ") + (d.title || DOC_LABEL[d.kind] || "Document")
    attachments.push({ filename: `${base.replace(/[\\/:*?"<>|]/g, "").slice(0, 90)}.${ext}`, content: bytes, type: MIME[ext] || "application/octet-stream" })
  }
  if (total > 18 * 1024 * 1024) return json({ error: "Those files are too big for one email (18 MB max). Send fewer at a time." }, 400)
  const names = docs.map((d: any) => d.title || DOC_LABEL[d.kind]).join(", ")
  const note = String(b.note || "").trim().slice(0, 3000)
  const first = me.name.split(" ")[0]
  try {
    await sendMail({ to, subject: `Empire Electric: ${names}`.slice(0, 150), attachments,
      text: `${note ? note + "\n\n" : "Hello,\n\nAttached: " + names + ".\n\n"}Thank you,\n${me.name}\nEmpire Electric & Integrated Technologies`,
      html: emailHtml("Documents from Empire Electric", (note ? note.split(/\n+/).map((l) => P(esc(l))).join("") : P(`Hello,`) + P(`Attached: <b>${esc(names)}</b>.`)) + P(`Thank you,<br>${esc(me.name)}<br>Empire Electric &amp; Integrated Technologies`)) })
  } catch (e) { return json({ error: (e as Error).message }, 500) }
  console.log("send_docs", first, to.join(","), names)
  return json({ ok: true })
}

// ─── Inbox bot (info@) ───────────────────────────────────────────────────────
// Every 5 minutes pg_cron calls { action: "poll_inbox" } with x-cron-key. New mail since info@ was
// connected is screened (bulk/automated/our own mail skipped without AI), sorted by a small model,
// and handled: leads → proposal draft → Oscar; replies that read as a yes → flag for Jacob to confirm.
const LEADS_REDIRECT = `${SUPABASE_URL}/functions/v1/proposals/google-callback`
const BOT = { id: null, name: "Inbox bot", email: "", is_super: false }
const LABEL = "EmpireHub"

async function gapi(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) } })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`Gmail ${r.status}: ${j?.error?.message || "request failed"}`)
  return j
}
async function ensureLabel(token: string) {
  const saved = await getSecret("leads_label_id")
  if (saved) return saved
  const list = await gapi(token, "labels")
  let label = (list.labels || []).find((l: any) => l.name === LABEL)
  if (!label) label = await gapi(token, "labels", { method: "POST", body: JSON.stringify({ name: LABEL, labelListVisibility: "labelShow", messageListVisibility: "show" }) })
  await setSecret("leads_label_id", label.id)
  return label.id as string
}
const b64urlDecode = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))
function htmlToText(h: string) {
  return h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim()
}
function messageText(payload: any) {
  let plain = "", html = ""
  const files: string[] = []
  const walk = (part: any) => {
    if (!part) return
    if (part.filename) files.push(part.filename)
    else if (part.mimeType === "text/plain" && part.body?.data && !plain) plain = b64urlDecode(part.body.data)
    else if (part.mimeType === "text/html" && part.body?.data && !html) html = b64urlDecode(part.body.data)
    for (const c of part.parts || []) walk(c)
  }
  walk(payload)
  let text = plain || htmlToText(html)
  // Drop the quoted earlier conversation.
  const cut = text.search(/\n(On .{5,200}wrote:|-{2,}\s*Original Message\s*-{2,}|From: .+\nSent: )/i)
  if (cut > 0) text = text.slice(0, cut)
  text = text.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n").trim()
  return { text: text.slice(0, 8000), files }
}
const header = (m: any, name: string) => (m.payload?.headers || []).find((h: any) => h.name.toLowerCase() === name.toLowerCase())?.value || ""
function parseFrom(v: string) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(v)
  return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: "", email: v.trim().toLowerCase() }
}

const CLASSIFY_TOOL = {
  name: "classify_email",
  description: "Classify an email that arrived at an electrical contractor's info@ inbox.",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["lead", "reply", "other"], description: "lead = someone asking for electrical/low-voltage work or a quote; reply = about a proposal we already sent; other = vendors, sales pitches, spam, receipts, job seekers, anything else" },
      accepting: { type: "boolean", description: "reply only: true when the customer clearly accepts/approves the proposal without asking for changes" },
      confidence: { type: "number", description: "0 to 1" },
      summary: { type: "string", description: "One plain sentence for the team" },
      title: { type: "string", description: "lead only: short job title, e.g. 'Garage EV charger circuit'" },
      job_type: { type: "string", enum: ["residential", "commercial"] },
      customer: { type: "object", properties: { name: { type: "string" }, company: { type: "string" }, email: { type: "string" }, phone: { type: "string" }, address: { type: "string" }, city: { type: "string" }, state: { type: "string" }, zip: { type: "string" } } },
      site: { type: "object", description: "job site if different from the customer's address", properties: { address: { type: "string" }, city: { type: "string" }, state: { type: "string" }, zip: { type: "string" } } },
    },
    required: ["kind", "confidence", "summary"],
  },
}
async function classify(key: string, mail: { from: string; fromName: string; subject: string; text: string; files: string[] }, proposalContext: string) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: "claude-haiku-5-5", max_tokens: 800, tools: [CLASSIFY_TOOL], tool_choice: { type: "tool", name: "classify_email" },
      system: "You sort email for Empire Electric & Integrated Technologies, an electrical and low-voltage contractor in Sparks/Reno, Nevada. Be conservative: only call something a lead when a person is asking for work or pricing. Only set accepting when the message is a clear yes to the proposal with no requested changes.",
      messages: [{ role: "user", content: `${proposalContext ? proposalContext + "\n\n" : ""}From: ${mail.fromName} <${mail.from}>\nSubject: ${mail.subject}\nAttachments: ${mail.files.join(", ") || "none"}\n\n${mail.text}` }],
    }),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(j?.error?.message ? `AI error: ${j.error.message}` : `AI error (${r.status}).`)
  return (j.content || []).find((c: any) => c.type === "tool_use")?.input || { kind: "other", confidence: 0, summary: "Couldn't classify." }
}

async function submitLead(p: any) {
  const s = await loadSettings()
  await db.from("proposals").update({ status: "review", stage: "first", submitted_at: new Date().toISOString() }).eq("id", p.id).eq("status", "draft")
  const first = s.first_approver ? (await db.from("employees").select("email").eq("id", s.first_approver).maybeSingle()).data : null
  if (first?.email) await notifyStaff(first.email, `New lead proposal to review: ${p.number} ${p.title}`, [
    `A lead came in from ${p.customer?.name || p.lead?.from || "a customer"} (${p.lead?.from || ""}). The estimator drafted proposal ${p.number}: ${p.title}, ${money(p.total)}.`,
    "Review it, make changes if needed, and approve it for Jacob's final OK.",
  ], p.id)
}

async function selfCall(body: Record<string, unknown>) {
  const key = await getSecret("cron_key")
  await fetch(`${SUPABASE_URL}/functions/v1/proposals`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": key }, body: JSON.stringify(body) }).catch((e) => console.error("selfCall", e))
}

async function createLeadProposal(im: any, cls: any, text: string, files: string[], s: any) {
  const c = cls.customer || {}
  const email = (EMAIL_RE.test(c.email || "") ? c.email : im.from_addr || "").toLowerCase()
  const { data: known } = email ? await db.from("customers").select("*").ilike("email", email).limit(1).maybeSingle() : { data: null }
  const customer = known
    ? { name: known.name, company: known.company, contact_name: known.contact_name || known.name, email: known.email || email, phone: known.phone || c.phone || "", address: known.address || "", city: known.city || "", state: known.state || "NV", zip: known.zip || "" }
    : { name: c.name || im.from_name || "", company: c.company || "", contact_name: c.name || im.from_name || "", email, phone: c.phone || "", address: c.address || "", city: c.city || "", state: c.state || "NV", zip: c.zip || "" }
  const site = cls.site?.address ? { separate: true, ...cls.site } : {}
  const { data: prop, error } = await db.from("proposals").insert({
    source: "email", status: "draft", kind: cls.job_type === "commercial" ? "commercial" : "residential", title: (cls.title || im.subject || "New lead").slice(0, 120),
    customer_id: known?.id || null, customer, site, prepared_by: "oscar", created_by: null,
    lead: { from: im.from_addr, from_name: im.from_name, subject: im.subject, body: text + (files.length ? `\n\n[Attachments: ${files.join(", ")}]` : ""), message_id: im.message_id, thread_id: im.thread_id, received_at: im.received_at, inbox_id: im.id },
    ai_busy: !!s.inbox_auto_draft,
  }).select("id,number").single()
  if (error) throw new Error("Couldn't create the proposal: " + error.message)
  await db.from("inbox_messages").update({ proposal_id: prop.id }).eq("id", im.id)
  if (s.inbox_auto_draft) await selfCall({ action: "draft_internal", id: prop.id })
  else {
    const first = s.first_approver ? (await db.from("employees").select("email").eq("id", s.first_approver).maybeSingle()).data : null
    if (first?.email) await notifyStaff(first.email, `New lead: ${im.subject}`, [`New lead from ${im.from_name || im.from_addr}. Auto-drafting is off, so open it and draft when ready.`], prop.id)
  }
  return prop
}

async function pollInbox() {
  const s = await loadSettings()
  if (!s.inbox_enabled) return { skipped: "disabled" }
  if (!(await getSecret("leads_refresh_token"))) return { skipped: "not connected" }
  const key = await getSecret("anthropic_api_key")
  const results: any[] = []
  try {
    const token = await gmailToken("leads")
    const ours = (await getSecret("leads_email")).toLowerCase()
    const since = Number(await getSecret("leads_connected_at") || 0)
    const labelId = await ensureLabel(token)
    const list = await gapi(token, `messages?maxResults=10&q=${encodeURIComponent(`in:inbox newer_than:3d -label:${LABEL}`)}`)
    for (const ref of list.messages || []) {
      const mark = () => gapi(token, `messages/${ref.id}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: [labelId] }) }).catch(() => {})
      const { data: seen } = await db.from("inbox_messages").select("id").eq("gmail_id", ref.id).maybeSingle()
      if (seen) { await mark(); continue }
      const m = await gapi(token, `messages/${ref.id}?format=full`)
      if (Number(m.internalDate) < since) { await mark(); continue }
      const from = parseFrom(header(m, "From")), subject = header(m, "Subject")
      const { text, files } = messageText(m.payload)
      const base = { gmail_id: m.id, thread_id: m.threadId, message_id: header(m, "Message-ID"), from_addr: from.email, from_name: from.name, subject, snippet: (m.snippet || "").slice(0, 300), received_at: new Date(Number(m.internalDate)).toISOString() }
      const { data: im, error: insErr } = await db.from("inbox_messages").insert(base).select("*").single()
      if (insErr) { await mark(); continue }   // another run got it first
      try {
        const auto = header(m, "Auto-Submitted"), prec = header(m, "Precedence").toLowerCase()
        const skipReason =
          from.email.endsWith("@empireelectricnv.com") || from.email === ours ? "From our own address" :
          /(no-?reply|mailer-daemon|postmaster|notifications?@|bounce)/i.test(from.email) ? "Automated sender" :
          header(m, "List-Unsubscribe") || ["bulk", "list", "junk"].includes(prec) ? "Newsletter or mailing list" :
          auto && auto.toLowerCase() !== "no" ? "Auto-generated message" : ""
        if (skipReason) { await db.from("inbox_messages").update({ kind: "skipped", summary: skipReason }).eq("id", im.id); await mark(); results.push({ id: m.id, kind: "skipped" }); continue }
        if (!key) throw new Error("Add the Anthropic API key in Proposals → Settings.")

        // Is this about a proposal we sent? Match the EP number or the original lead thread.
        const num = /EP-\d{6}-\d{2}/i.exec(`${subject} ${text}`)?.[0]?.toUpperCase()
        let related: any = null
        if (num) related = (await db.from("proposals").select("*").eq("number", num).maybeSingle()).data
        if (!related) related = (await db.from("proposals").select("*").eq("lead->>thread_id", m.threadId).not("sent_at", "is", null).limit(1).maybeSingle()).data
        const ctx = related ? `This email may be about proposal ${related.number} ("${related.title}", ${money(related.total)}) that we sent to ${related.customer?.email}. Its status is ${related.status}.` : ""
        const cls: any = await classify(key, { from: from.email, fromName: from.name, subject, text, files }, ctx)

        if (related && (cls.kind === "reply" || cls.kind === "lead")) {
          const isYes = cls.accepting && Number(cls.confidence) >= 0.6 && ["sent", "viewed"].includes(related.status)
          await db.from("inbox_messages").update({ kind: isYes ? "acceptance" : "reply", summary: cls.summary, proposal_id: related.id }).eq("id", im.id)
          if (isYes) {
            await db.from("proposals").update({ reply_flag: { inbox_id: im.id, from: from.email, from_name: from.name, at: base.received_at, excerpt: text.slice(0, 600), summary: cls.summary, confidence: cls.confidence } }).eq("id", related.id)
            const jacob = (await db.from("employees").select("email").eq("is_super", true).limit(1).maybeSingle()).data
            if (jacob?.email) await notifyStaff(jacob.email, `Looks like a yes: ${related.number} ${related.title}`, [`${from.name || from.email} replied to proposal ${related.number} and it reads like an acceptance: "${cls.summary}"`, "Open it and click Confirm acceptance to create the job, or dismiss the flag if it isn't a yes."], related.id)
          }
        } else if (cls.kind === "lead" && Number(cls.confidence) >= 0.5) {
          await db.from("inbox_messages").update({ kind: "lead", summary: cls.summary }).eq("id", im.id)
          await createLeadProposal(im, cls, text, files, s)
        } else {
          await db.from("inbox_messages").update({ kind: cls.kind === "reply" ? "reply" : "other", summary: cls.summary }).eq("id", im.id)
        }
        await mark(); results.push({ id: m.id, kind: cls.kind })
      } catch (e) {
        await db.from("inbox_messages").update({ kind: "error", error: (e as Error).message }).eq("id", im.id)
        results.push({ id: m.id, error: (e as Error).message })
      }
    }
    await db.from("proposal_settings").update({ inbox_last_check: new Date().toISOString(), inbox_last_error: null }).eq("id", 1)
  } catch (e) {
    await db.from("proposal_settings").update({ inbox_last_check: new Date().toISOString(), inbox_last_error: (e as Error).message }).eq("id", 1)
    return { error: (e as Error).message }
  }
  return { ok: true, results }
}

async function inboxAction(me: any, b: any) {
  switch (b.action) {
    case "inbox_status": {
      const s = await loadSettings(); const gc = await googleClient("leads")
      return json({ connected: !!(await getSecret("leads_refresh_token")), email: await getSecret("leads_email"), has_client: !!gc.id,
        client_hint: gc.id ? gc.id.split("-")[0] : "", own_client: gc.own,
        redirect_uri: LEADS_REDIRECT, enabled: s.inbox_enabled, auto_draft: s.inbox_auto_draft, last_check: s.inbox_last_check, last_error: s.inbox_last_error })
    }
    case "inbox_check": return json(await pollInbox())
    case "make_lead": {
      const { data: im } = await db.from("inbox_messages").select("*").eq("id", String(b.inbox_id || "")).maybeSingle()
      if (!im) return json({ error: "Email not found." }, 404)
      if (im.proposal_id && im.kind === "lead") return json({ ok: true, id: im.proposal_id })
      const s = await loadSettings()
      const token = await gmailToken("leads")
      const m = await gapi(token, `messages/${im.gmail_id}?format=full`)
      const { text, files } = messageText(m.payload)
      const prop = await createLeadProposal(im, { title: im.subject, customer: { name: im.from_name, email: im.from_addr } }, text, files, s)
      await db.from("inbox_messages").update({ kind: "lead", summary: (im.summary || "") + ` (made a lead by ${me.name})` }).eq("id", im.id)
      return json({ ok: true, id: prop.id })
    }
  }
  if (!me.is_super) return json({ error: "Only Jacob can change the lead inbox connection." }, 403)
  switch (b.action) {
    case "inbox_set_client": {
      // Use info@'s own Google app (pasted from Google Cloud → Credentials). Blank both to go back to admin@'s app.
      const id = String(b.client_id || "").trim(), secret = String(b.client_secret || "").trim()
      if (!id && !secret) { await db.from("app_secrets").delete().in("key", ["leads_client_id", "leads_client_secret"]) }
      else {
        if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id)) return json({ error: "That Client ID doesn't look right. It ends in .apps.googleusercontent.com." }, 400)
        if (secret.length < 10) return json({ error: "Paste the client secret too (the copy button next to it in Google Cloud)." }, 400)
        await setSecret("leads_client_id", id); await setSecret("leads_client_secret", secret)
      }
      // A connection made with the old app won't work with the new one.
      await db.from("app_secrets").delete().in("key", ["leads_refresh_token", "leads_email", "leads_label_id", "leads_connected_at"])
      return json({ ok: true })
    }
    case "inbox_auth_url": {
      const { id } = await googleClient("leads")
      if (!id) return json({ error: "Set up the Google app first (Offers → Email setup)." }, 400)
      const state = randomToken(24)
      await setSecret("leads_oauth_state", JSON.stringify({ state, at: Date.now() }))
      const q = new URLSearchParams({ client_id: id, redirect_uri: LEADS_REDIRECT, response_type: "code", access_type: "offline", prompt: "consent", state, login_hint: "info@empireelectricnv.com",
        scope: "openid email https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send" })
      return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` })
    }
    case "inbox_disconnect": {
      await db.from("app_secrets").delete().in("key", ["leads_refresh_token", "leads_email", "leads_label_id", "leads_connected_at"])
      return json({ ok: true })
    }
  }
  return null
}

async function leadsCallback(url: URL) {
  const back = (q: string) => Response.redirect(`${SITE}/#/proposals/settings?${q}`, 302)
  if (url.searchParams.get("error")) return back("inbox=denied")
  const code = url.searchParams.get("code"), state = url.searchParams.get("state")
  let saved: any = {}
  try { saved = JSON.parse(await getSecret("leads_oauth_state") || "{}") } catch { /* */ }
  if (!code || !state || state !== saved.state || Date.now() - (saved.at || 0) > 15 * 60 * 1000) return back("inbox=expired")
  await db.from("app_secrets").delete().eq("key", "leads_oauth_state")
  const gc = await googleClient("leads")
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: gc.id, client_secret: gc.secret, redirect_uri: LEADS_REDIRECT, grant_type: "authorization_code" }) })
  const j = await r.json()
  if (!r.ok || !j.refresh_token) { console.error("leads oauth", j); return back("inbox=failed") }
  let email = ""
  try { email = JSON.parse(atob(j.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email || "" } catch { /* */ }
  await setSecret("leads_refresh_token", j.refresh_token); await setSecret("leads_email", email)
  await setSecret("leads_connected_at", String(Date.now())); await db.from("app_secrets").delete().eq("key", "leads_label_id")
  return back("inbox=connected")
}

// ─── router ──────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors })
  if (req.method === "GET" && new URL(req.url).pathname.endsWith("/google-callback")) return leadsCallback(new URL(req.url))
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405)
  let b: any
  try { b = await req.json() } catch { return json({ error: "Bad request." }, 400) }

  if (b.action === "public_get") return publicGet(String(b.token || ""))
  if (b.action === "public_accept") return publicAccept(req, b)
  if (b.action === "public_decline") return publicDecline(b)

  // Scheduler and the function's own background calls.
  const cronKey = req.headers.get("x-cron-key")
  if (cronKey) {
    if (cronKey !== await getSecret("cron_key")) return json({ error: "Unauthorized." }, 401)
    if (b.action === "poll_inbox") return json(await pollInbox())
    if (b.action === "draft_internal") {
      // @ts-ignore EdgeRuntime is provided by Supabase
      EdgeRuntime.waitUntil(runDraft(String(b.id || ""), BOT, "", { autoSubmit: true }))
      return json({ ok: true })
    }
    return json({ error: "Unknown action." }, 400)
  }

  const me = await caller(req)
  if (!me) return json({ error: "Please sign in again." }, 401)
  if (b.action === "send_docs") return sendDocs(me, b)
  const s = await loadSettings()
  if (!canPropose(me, s)) return json({ error: "You don't have access to Proposals." }, 403)

  if (b.action === "status") return json({ has_ai_key: !!(await getSecret("anthropic_api_key")), gmail_connected: !!(await getSecret("gmail_refresh_token")), is_super: !!me.is_super, me: me.id, first_approver: s.first_approver })
  if (b.action === "save_ai_key") {
    if (!me.is_super) return json({ error: "Only Jacob can change the API key." }, 403)
    const k = String(b.key || "").trim()
    if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(k)) return json({ error: "That doesn't look like an Anthropic API key (it starts with sk-ant-)." }, 400)
    await setSecret("anthropic_api_key", k)
    return json({ ok: true })
  }
  if (String(b.action || "").startsWith("inbox_") || b.action === "make_lead") { const r = await inboxAction(me, b); if (r) return r }
  return staffAction(me, s, b)
})
