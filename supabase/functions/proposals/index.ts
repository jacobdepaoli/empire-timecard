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
// Public (no login):
//   public_get { token } · public_accept { token, name, signature, consent } · public_decline { token, reason }
//
// Secrets (app_secrets): anthropic_api_key, gmail_* (shared with offers), pdf_key.
import { createClient } from "npm:@supabase/supabase-js@2"
// proposalTemplate.js and describe.js are copies of src/tools/proposals/proposalTemplate.js and
// src/tools/inventory/describe.js. After editing either, copy it here and redeploy.
import { renderProposalHTML, proposalAssets, computeProposal, addDaysISO, longDate, money, PREPARERS } from "./proposalTemplate.js"
import { describe } from "./describe.js"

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
const settingsForTemplate = (s: any) => ({ laborRate: Number(s.labor_rate), depotMarkup: Number(s.depot_markup), costMarkup: Number(s.cost_markup), validDays: s.valid_days, paymentTerms: s.payment_terms, warranty: s.warranty })

function templateInput(p: any, s: any, extra: Record<string, unknown> = {}) {
  return {
    number: p.number, kind: p.kind, title: p.title, subtitle: p.subtitle, customer: p.customer, site: p.site, gc: p.gc,
    preparedBy: p.prepared_by, difficulty: p.difficulty, overview: p.overview, scope: p.scope, groups: p.groups, notes: p.notes,
    exclusions: p.exclusions, discount: p.discount, settings: p.settings || settingsForTemplate(s),
    date: p.sent_date || pacificToday(), sentDate: p.sent_date, validUntil: p.valid_until, ...extra,
  }
}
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

// ─── Gmail (same connection as Offers) ───────────────────────────────────────
async function gmailToken() {
  const [id, secret, refresh] = await Promise.all([getSecret("gmail_client_id"), getSecret("gmail_client_secret"), getSecret("gmail_refresh_token")])
  if (!id || !secret || !refresh) throw new Error("Email isn't connected. Connect it in Offers → Email setup.")
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }) })
  const j = await r.json()
  if (!r.ok || !j.access_token) throw new Error("Couldn't sign in to Gmail. Reconnect it in Offers → Email setup.")
  return j.access_token as string
}
const encodeHeader = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(new TextEncoder().encode(s))}?=`
const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n").trimEnd()
async function sendMail(o: { to: string[]; cc?: string[]; subject: string; html: string; text: string; attachments?: { filename: string; content: Uint8Array }[] }) {
  const from = await getSecret("gmail_email"); const token = await gmailToken()
  const mixed = "mix_" + randomToken(12), alt = "alt_" + randomToken(12)
  const enc = (s: string) => wrap76(b64(new TextEncoder().encode(s)))
  const L = [`From: ${encodeHeader("Empire Electric")} <${from}>`, `To: ${o.to.join(", ")}`, ...(o.cc?.length ? [`Cc: ${o.cc.join(", ")}`] : []),
    `Reply-To: ${REPLY_TO}`, `Subject: ${encodeHeader(o.subject)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${mixed}"`, "",
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", enc(o.text), "",
    `--${alt}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", enc(o.html), "", `--${alt}--`]
  for (const a of o.attachments || []) L.push(`--${mixed}`, `Content-Type: application/pdf; name="${a.filename}"`, `Content-Disposition: attachment; filename="${a.filename}"`, "Content-Transfer-Encoding: base64", "", wrap76(b64(a.content)), "")
  L.push(`--${mixed}--`, "")
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw: b64url(new TextEncoder().encode(L.join("\r\n"))) }) })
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
const PROPOSAL_TOOL = {
  name: "write_proposal",
  description: "Return the complete proposal. Quantities and descriptions only for labor; the server prices everything.",
  input_schema: {
    type: "object",
    properties: {
      reply: { type: "string", description: "Short note to the Empire team: what you did or changed, and anything they should check. Plain language, 1-4 sentences." },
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
    },
    required: ["reply", "title", "kind", "difficulty", "overview", "scope", "groups", "exclusions", "assumptions", "questions"],
  },
}

function systemPrompt(s: any, units: any[], items: any[]) {
  const unitList = units.map((u) => `${u.code} | ${u.description} | per ${u.unit} | ${u.hours} hr`).join("\n")
  const itemList = items.map((i) => `${i.sku} | ${describe(i)} | ${i.unit || "ea"}${Number(i.sell_price) > 0 ? ` | HD $${i.sell_price}` : ""}${Number(i.unit_cost) > 0 ? ` | cost $${i.unit_cost}` : ""}`).join("\n")
  return `You are the estimator for Empire Electric & Integrated Technologies, a licensed (C-2) electrical and low-voltage contractor in Sparks/Reno, Nevada, serving homeowners and general contractors. You turn job walkthrough notes or customer emails into a proposal.

How pricing works (the server does all math; you only choose items and quantities):
- Labor: use a labor unit CODE from the list with a quantity. Hours per unit are already set. Convert counts or footage to the listed unit before setting qty (250 ft with a per 100 ft unit is qty 2.5). Only if nothing fits, give hours_each and keep it realistic for one electrician.
- Difficulty factor multiplies all labor: 1 = new work/open framing, 1.15 = finished space, 1.3 = old work/occupied/tight access, 1.5 = plaster, attic/crawl, heavy fishing.
- Materials: prefer an inventory SKU. If nothing fits, describe the item and give est_hd_price (your best current Home Depot unit price). Include wire, boxes, connectors, breakers, fittings in realistic quantities.
- Other: permits (use a $250 allowance for typical residential permits unless told otherwise), equipment rental, disposal.
- Labor rate is $${s.labor_rate}/hr. No sales tax. Never write prices in text.

Writing:
- Customer-facing text is plain, confident, specific, and short. No hype. Group lines into clear customer-facing groups (e.g. "Kitchen lighting (6 recessed)").
- List real exclusions (drywall finish/paint, fixtures by others, utility fees, unforeseen code corrections, etc.).
- Put every guess in assumptions and anything that changes price in questions. If the request lacks the information to price a part, price a reasonable allowance and say so in notes and assumptions.
- When revising, apply the team's instruction exactly and keep everything else unless it conflicts.

LABOR UNITS (code | description | unit | hours per unit):
${unitList}

INVENTORY (sku | item | unit | Home Depot price | our cost):
${itemList}`
}

async function runDraft(id: string, me: any, instruction: string) {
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

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: s.ai_model || "claude-opus-5-5", max_tokens: 8000,
        system: [{ type: "text", text: systemPrompt(s, units || [], items || []), cache_control: { type: "ephemeral" } }],
        tools: [PROPOSAL_TOOL], tool_choice: { type: "auto" },
        messages: [{ role: "user", content: user + "\n\nReturn the proposal by calling write_proposal with the completed draft." }],
      }),
    })
    const j = await r.json()
    if (!r.ok) throw new Error(j?.error?.message ? `AI error: ${j.error.message}` : `AI error (${r.status}).`)
    const out = (j.content || []).find((c: any) => c.type === "tool_use")?.input
    if (!out) throw new Error("The AI didn't return a proposal. Try again.")

    // Resolve codes and SKUs against our own data; the AI never sets our prices.
    const unitMap = new Map((units || []).map((u: any) => [u.code.toUpperCase(), u]))
    const itemMap = new Map((items || []).map((i: any) => [String(i.sku).toUpperCase(), i]))
    const groups = (out.groups || []).map((g: any) => ({
      name: String(g.name || "").slice(0, 90),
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
    const total = computeProposal({ ...next, settings: settingsForTemplate(s) }).total
    const log = [...(p.ai_log || [])]
    if (instruction) log.push({ who: me.name, text: instruction, at: new Date().toISOString() })
    log.push({ who: "Estimator", text: out.reply || "Done.", at: new Date().toISOString(), usage: j.usage })
    await db.from("proposals").update({ ...next, total, ai_log: log, ai_busy: false, last_error: null }).eq("id", id)
  } catch (e) {
    const log = [...(p?.ai_log || [])]
    if (instruction) log.push({ who: me.name, text: instruction, at: new Date().toISOString() })
    await db.from("proposals").update({ ai_busy: false, ai_log: log, last_error: (e as Error).message }).eq("id", id)
  }
}

// ─── workflow ────────────────────────────────────────────────────────────────
function readyProblems(p: any) {
  const m: string[] = []
  if (!(p.groups || []).length) m.push("add pricing (draft it with AI or add lines)")
  if (!EMAIL_RE.test(p.customer?.email || "")) m.push("customer email")
  if (!p.title) m.push("title")
  return m
}

async function sendProposal(p: any, me: any) {
  const s = await loadSettings()
  const sigs = await signatures()
  const sentDate = pacificToday()
  const settings = settingsForTemplate(s)
  const row = { ...p, sent_date: sentDate, valid_until: addDaysISO(sentDate, s.valid_days), settings, token: p.token || randomToken() }
  const total = computeProposal({ ...templateInput(row, s) }).total
  const pdf = await renderPdf(renderProposalHTML(templateInput(row, s), proposalAssets(SITE, sigs)))
  const path = `${p.id}/proposal.pdf`
  await upload(path, pdf, "application/pdf")
  const c = row.customer || {}
  const greet = (c.contact_name || c.name || "").split(" ")[0] || "there"
  const html = emailHtml(`Your proposal from Empire Electric`, P(`Hi ${esc(greet)},`) +
    P(`Thank you for the opportunity. Your proposal for <b>${esc(row.title)}</b> is attached. The total is <b>${money(total)}</b>, and it's valid through ${esc(longDate(row.valid_until))}.`) +
    P("You can review it and accept online here:") + btn(acceptLink(row.token), "Review and accept") +
    P(`Questions or changes? Just reply to this email.`) + P("Thank you,<br>Empire Electric"))
  const text = `Hi ${greet},\n\nThank you for the opportunity. Your proposal for ${row.title} is attached. The total is ${money(total)}, valid through ${longDate(row.valid_until)}.\n\nReview and accept online: ${acceptLink(row.token)}\n\nQuestions or changes? Just reply to this email.\n\nThank you,\nEmpire Electric`
  await sendMail({ to: [c.email], subject: `Proposal ${row.number}: ${row.title}`, html, text, attachments: [{ filename: fileName(row, false), content: pdf }] })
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
    case "ai_draft": {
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
    case "resend": {
      if (!["sent", "viewed"].includes(p.status)) return json({ error: "Only sent proposals can be resent." }, 400)
      try {
        const pdf = await download(p.sent_pdf_path)
        await sendMail({ to: [p.customer.email], subject: `Proposal ${p.number}: ${p.title}`, attachments: [{ filename: fileName(p, false), content: pdf }],
          html: emailHtml("Your proposal from Empire Electric", P(`Here's your proposal for <b>${esc(p.title)}</b> again (${money(p.total)}).`) + btn(acceptLink(p.token), "Review and accept") + P("Thank you,<br>Empire Electric")),
          text: `Here's your proposal for ${p.title} again (${money(p.total)}).\n\nReview and accept: ${acceptLink(p.token)}\n\nThank you,\nEmpire Electric` })
        return json({ ok: true })
      } catch (e) { return json({ error: (e as Error).message }, 500) }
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
  let html: string, pdfUrl = ""
  if (p.status === "accepted") {
    const sig = await download(p.signature_path)
    html = renderProposalHTML(templateInput(p, s, { signed: signedBlock(p, "data:image/png;base64," + b64(sig)) }), proposalAssets(SITE, sigs))
    pdfUrl = (await db.storage.from("proposals").createSignedUrl(p.signed_pdf_path, 60 * 60 * 24 * 7, { download: fileName(p, true) })).data?.signedUrl || ""
  } else html = renderProposalHTML(templateInput(p, s), proposalAssets(SITE, sigs))
  return json({ status: p.status, title: p.title, number: p.number, total: p.total, customerName: p.customer?.contact_name || p.customer?.name || "", html, pdfUrl, validUntil: p.valid_until, expired: !!expired(p), jobNumber: p.job_number })
}
function signedBlock(p: any, sig: string) {
  return { signature: sig, name: p.accepted_name, date: new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(p.accepted_at)), atText: pacificStamp(new Date(p.accepted_at)), email: p.customer?.email, ip: p.accepted_ip, jobNumber: p.job_number }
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
  const acceptedAt = new Date().toISOString()
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null
  try {
    // Lock the row first so a double click can't create two jobs.
    const { data: locked } = await db.from("proposals").update({ status: "accepted", accepted_at: acceptedAt, accepted_name: name, accepted_ip: ip, accepted_ua: (req.headers.get("user-agent") || "").slice(0, 300) })
      .eq("id", p.id).in("status", ["sent", "viewed"]).select("id")
    if (!locked?.length) return json({ error: "This proposal is already accepted." }, 400)
    const jobNumber = await nextJobNumber()
    const c = p.customer || {}, site = p.site?.separate && p.site?.address ? p.site : c
    const { data: job, error: jobErr } = await db.from("jobs").insert({
      name: `${jobNumber} · ${c.company || c.name || "Customer"} · ${p.title}`.slice(0, 200), client: c.company || c.name || "",
      address: [site.address, site.city, site.state].filter(Boolean).join(", "), status: "Active", customer_id: p.customer_id || null,
      job_number: jobNumber, notes: `From proposal ${p.number}, accepted ${pacificStamp(new Date(acceptedAt))} by ${name}. Total ${money(p.total)}.`,
    }).select("id").single()
    if (jobErr) console.error("job insert", jobErr)
    const sigPath = `${p.id}/customer-signature.png`
    await upload(sigPath, sigBytes, "image/png")
    const row = { ...p, accepted_at: acceptedAt, accepted_name: name, accepted_ip: ip, job_number: jobNumber }
    const pdf = await renderPdf(renderProposalHTML(templateInput(row, s, { signed: signedBlock(row, b.signature) }), proposalAssets(SITE, sigs)))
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

// ─── router ──────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors })
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405)
  let b: any
  try { b = await req.json() } catch { return json({ error: "Bad request." }, 400) }

  if (b.action === "public_get") return publicGet(String(b.token || ""))
  if (b.action === "public_accept") return publicAccept(req, b)
  if (b.action === "public_decline") return publicDecline(b)

  const me = await caller(req)
  if (!me) return json({ error: "Please sign in again." }, 401)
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
  return staffAction(me, s, b)
})
