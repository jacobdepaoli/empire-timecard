// notify: Web Push for Empire Hub.
// Database triggers (send_push_event, x-cron-key) post events here; this picks who should hear about it,
// checks each person's notify_prefs, and pushes to every device they turned on.
//   { action: "public_key" }                 → the VAPID public key browsers subscribe with (no login)
//   { action: "test" } + user JWT            → "Notifications are on" to the caller's devices
//   { event: ..., row | rows } + x-cron-key  → announcement, schedule, message, timeoff_request,
//                                              timeoff_decision, suggestion_new, suggestion_update
// verify_jwt = false (triggers and public_key have no user login; test checks the JWT itself).
import { createClient } from "npm:@supabase/supabase-js@2"
import { generateVapid, sendPush, type Vapid } from "./webpush.ts"

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } })
const TZ = "America/Los_Angeles"
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } })

// What each person gets unless they change it in My settings.
const DEFAULTS: Record<string, boolean> = { announcements: true, schedule: true, messages: true, channels: false, timeoff: true, suggestions: true }
const wants = (e: any, key: string) => { const v = e.notify_prefs?.[key]; return v === undefined || v === null ? DEFAULTS[key] : !!v }

async function getSecret(key: string) { const { data } = await db.from("app_secrets").select("value").eq("key", key).maybeSingle(); return data?.value || "" }

// One key pair for the whole hub, made on first use and never changed (changing it would break every device).
let vapidCache: Vapid | null = null
async function vapid(): Promise<Vapid> {
  if (vapidCache) return vapidCache
  let raw = await getSecret("vapid")
  if (!raw) {
    const k = await generateVapid()
    await db.from("app_secrets").upsert({ key: "vapid", value: JSON.stringify(k), updated_at: new Date().toISOString() }, { onConflict: "key", ignoreDuplicates: true })
    raw = await getSecret("vapid")   // read back, in case two calls raced
  }
  const k = JSON.parse(raw)
  vapidCache = { publicKey: k.publicKey, privateJwk: k.privateJwk, subject: "mailto:admin@empireelectricnv.com" }
  return vapidCache
}

type Msg = { title: string; body: string; url: string; tag?: string }
const clip = (s: unknown, n = 160) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t }

// Push to these people (if their settings allow it) on every device they turned on.
async function deliver(ids: string[], pref: string | null, msg: Msg) {
  const uniq = [...new Set(ids.filter(Boolean))]
  if (!uniq.length) return { people: 0, sent: 0 }
  const { data: emps } = await db.from("employees").select("id,notify_prefs").in("id", uniq).eq("active", true)
  const who = (emps || []).filter((e: any) => !pref || wants(e, pref)).map((e: any) => e.id)
  if (!who.length) return { people: 0, sent: 0 }
  const { data: subs } = await db.from("push_subscriptions").select("*").in("employee_id", who)
  const v = await vapid()
  let sent = 0
  await Promise.all((subs || []).map(async (s: any) => {
    try {
      const r = await sendPush(s, msg, v, pref === "messages" ? "high" : "normal")
      if (r.status === 404 || r.status === 410) await db.from("push_subscriptions").delete().eq("id", s.id)   // device unsubscribed
      else if (r.status >= 200 && r.status < 300) { sent++; await db.from("push_subscriptions").update({ last_ok_at: new Date().toISOString() }).eq("id", s.id) }
      else console.error("push", r.status, r.text)
    } catch (e) { console.error("push failed", (e as Error).message) }
  }))
  return { people: who.length, sent }
}

const activeIds = async (filter: (q: any) => any = (q) => q) => ((await filter(db.from("employees").select("id").eq("active", true))).data || []).map((e: any) => e.id)
const day = (iso: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z"))
const time = (t: string) => { if (!t) return ""; const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` }
const range = (a: string, b: string) => (a === b || !b ? day(a) : `${day(a)} to ${day(b)}`)
const todayPT = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date())
const STATUS: Record<string, string> = { new: "New", planned: "Planned", in_progress: "In progress", done: "Done", declined: "Not planned" }

async function handle(ev: any) {
  const r = ev.row || {}
  switch (ev.event) {
    case "announcement": {
      const ids = (await activeIds()).filter((id: string) => id !== r.author_id)
      return deliver(ids, "announcements", { title: r.kind === "celebration" ? `🎉 ${clip(r.title, 80)}` : `📣 ${clip(r.title, 80)}`, body: clip(r.body) || `From ${r.author_name || "the office"}`, url: "/#/announcements", tag: `ann-${r.id}` })
    }
    case "message": {
      const { data: c } = await db.from("conversations").select("id,kind,name").eq("id", r.conversation_id).maybeSingle()
      if (!c) return { skipped: "no conversation" }
      const text = clip(r.body, 140) || ((r.photos || []).length ? "📷 Photo" : "New message")
      const author = String(r.author_name || "Someone").split(" ")[0]
      const msg = { title: c.kind === "dm" ? r.author_name || "New message" : c.kind === "group" ? `${author} · ${c.name}` : `${author} in #${c.name}`, body: text, url: `/#/messages/${c.id}`, tag: `conv-${c.id}` }
      if (c.kind === "channel") return deliver((await activeIds()).filter((id: string) => id !== r.author_id), "channels", msg)
      const { data: mem } = await db.from("conversation_members").select("employee_id").eq("conversation_id", c.id)
      return deliver((mem || []).map((m: any) => m.employee_id).filter((id: string) => id !== r.author_id), "messages", msg)
    }
    case "schedule": {
      const today = todayPT()
      const rows = (ev.rows || []).filter((x: any) => x.employee_id && x.work_date >= today)
      if (!rows.length) return { skipped: "nothing upcoming" }
      const jobIds = [...new Set(rows.map((x: any) => x.job_id).filter(Boolean))]
      const { data: jobs } = jobIds.length ? await db.from("jobs").select("id,name").in("id", jobIds) : { data: [] }
      const jobName = new Map((jobs || []).map((j: any) => [j.id, j.name]))
      const { data: emps } = await db.from("employees").select("id,name").in("id", [...new Set(rows.map((x: any) => x.employee_id))])
      const nameOf = new Map((emps || []).map((e: any) => [e.id, e.name]))
      const byEmp = new Map<string, any[]>()
      for (const x of rows) { if (x.created_by && x.created_by === nameOf.get(x.employee_id)) continue; (byEmp.get(x.employee_id) || byEmp.set(x.employee_id, []).get(x.employee_id)!).push(x) }
      const out: any[] = []
      for (const [emp, list] of byEmp) {
        list.sort((a, b) => (a.work_date + (a.start_time || "")).localeCompare(b.work_date + (b.start_time || "")))
        const f = list[0], days = new Set(list.map((x) => x.work_date)).size
        const what = jobName.get(f.job_id) || f.label || "Scheduled"
        out.push(await deliver([emp], "schedule", {
          title: ev.op === "update" ? "Your schedule changed" : "You're on the schedule",
          body: `${day(f.work_date)}: ${clip(what, 60)}${f.start_time ? ` at ${time(f.start_time)}` : ""}${days > 1 ? ` (+${days - 1} more day${days > 2 ? "s" : ""})` : ""}`,
          url: "/#/schedule", tag: `sched-${emp}`,
        }))
      }
      return out
    }
    case "timeoff_request": {
      const admins = (await activeIds((q) => q.eq("is_admin", true))).filter((id: string) => id !== r.employee_id)
      return deliver(admins, "timeoff", { title: "Time off request", body: `${r.employee_name}: ${range(r.start_date, r.end_date)}${r.kind ? ` (${r.kind})` : ""}`, url: "/#/timeoff", tag: `pto-${r.id}` })
    }
    case "timeoff_decision":
      return deliver([r.employee_id], "timeoff", { title: `Time off ${String(r.status).toLowerCase()}`, body: `${range(r.start_date, r.end_date)}${r.review_note ? ` · ${clip(r.review_note, 100)}` : ""}`, url: "/#/timeoff", tag: `pto-${r.id}` })
    case "suggestion_new": {
      const admins = (await activeIds((q) => q.eq("is_admin", true))).filter((id: string) => id !== r.author_id)
      return deliver(admins, "suggestions", { title: "💡 New suggestion", body: `${r.author_name}: ${clip(r.title, 120)}`, url: `/#/suggestions/${r.id}`, tag: `sug-${r.id}` })
    }
    case "suggestion_update":
      if (!r.author_id) return { skipped: "no author" }
      return deliver([r.author_id], "suggestions", { title: `💡 Your suggestion: ${STATUS[r.status] || r.status}`, body: r.response ? `${clip(r.title, 60)} · ${clip(r.response, 120)}` : clip(r.title, 140), url: `/#/suggestions/${r.id}`, tag: `sug-${r.id}` })
  }
  return { skipped: "unknown event" }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors })
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405)
  let b: any
  try { b = await req.json() } catch { return json({ error: "Bad request." }, 400) }

  if (b.action === "public_key") return json({ key: (await vapid()).publicKey })

  if (b.action === "test") {
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "")
    const { data } = jwt ? await db.auth.getUser(jwt) : { data: null }
    if (!data?.user) return json({ error: "Please sign in again." }, 401)
    const r = await deliver([data.user.id], null, { title: "Notifications are on", body: "This device will get Empire Hub alerts. Change what you get in My settings.", url: "/#/settings", tag: "test" })
    return json({ ok: true, ...r })
  }

  const key = req.headers.get("x-cron-key")
  if (!key || key !== await getSecret("cron_key")) return json({ error: "Unauthorized." }, 401)
  try { return json({ ok: true, result: await handle(b) }) }
  catch (e) { console.error("notify", (e as Error).message); return json({ error: (e as Error).message }, 500) }
})
