// ─── Proposals: walkthrough + email-lead proposals with AI drafting and approvals ─────
// Who: Jacob (super), plus emails in proposal_settings.users (Oscar, Candace).
// Flow: New walkthrough → fill customer/site/notes → "Draft with AI" → edit lines or tell the estimator
// what to change → Submit (Oscar/Candace: Jacob approves) or Send (Jacob) → customer accepts online →
// job + job number created automatically.
// Routes: #/proposals · #/proposals/<id> · #/proposals/settings
import { useEffect, useMemo, useRef, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, MUTED, FAINT, BORDER, PANEL, WARN, WSOFT, DANGER, INK_BG, SURFACE } from "../../theme.js"
import { Icon, Modal } from "../../ui.jsx"
import { go } from "../../router.js"
import { renderProposalHTML, previewProposalHTML, paginateProposal, proposalAssets, computeProposal, lineAmount, lineHours, materialUnitPrice, money, DIFFICULTY, PREPARERS } from "./proposalTemplate.js"

export const canUseProposals = (user) => !!user && (user.is_super || user.can_propose)

export async function callProposals(body) {
  const { data, error } = await supabase.functions.invoke("proposals", { body })
  if (error) {
    try { const j = await error.context?.json?.(); if (j?.error) return { error: j.error } } catch { /* */ }
    return { error: "Couldn't reach the server. Try again." }
  }
  return data || {}
}

const STATUS = {
  draft: ["Draft", MUTED, "#eef0f2"], review: ["Needs approval", WARN, WSOFT], approved: ["Approved", GD, GSOFT],
  sent: ["Sent", "#1d4ed8", "#e8efff"], viewed: ["Opened", "#7c3aed", "#f1eafe"], accepted: ["Accepted", GD, GSOFT],
  declined: ["Declined", DANGER, "#fdecea"], void: ["Void", FAINT, "#f1f1ef"],
}
const Status = ({ p }) => {
  const [l, c, b] = STATUS[p.status] || STATUS.draft
  const label = p.status === "review" ? (p.stage === "first" ? "Needs Oscar's OK" : "Needs Jacob's OK") : l
  return <span style={s.badge(c, b)}>{label}</span>
}
const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "")
const prepKey = (user) => (String(user?.email || "").split("@")[0] || "jacob").toLowerCase()
// A proposal can override the default labor rate (proposals.labor_rate; blank uses Settings).
const withRate = (st, x) => (st && x && Number(x.labor_rate) > 0 ? { ...st, laborRate: Number(x.labor_rate) } : st)
const settingsFromRow = (r) => r && ({ laborRate: Number(r.labor_rate), depotMarkup: Number(r.depot_markup), costMarkup: Number(r.cost_markup), validDays: r.valid_days, paymentTerms: r.payment_terms, ...(r.payment_terms_commercial ? { paymentTermsCommercial: r.payment_terms_commercial } : {}), warranty: r.warranty })

function useSigs() {
  const [sigs, set] = useState({})
  useEffect(() => { supabase.from("offer_signatures").select("signer,data_url").then(({ data }) => set(Object.fromEntries((data || []).map((r) => [r.signer, r.data_url])))) }, [])
  return sigs
}

// An uploaded proposal PDF, read in place. Phones show only the first page inside a frame,
// so there's always an "Open full PDF" link too.
export function PdfView({ url, height = 1000 }) {
  if (!url) return <div style={{ ...s.card, textAlign: "center", color: MUTED, padding: 40 }}>No PDF yet.</div>
  return (
    <div style={{ borderRadius: 12, overflow: "hidden", background: "#d9dcd6" }}>
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "8px 10px", background: "#1c1b17" }}>
        <a href={url} target="_blank" rel="noreferrer" style={{ color: "#fff", fontSize: 13, fontWeight: 700, textDecoration: "none" }}>Open full PDF ↗</a>
      </div>
      <iframe title="Proposal PDF" src={url} style={{ width: "100%", height: `min(${height}px, 80vh)`, border: 0, display: "block", background: "#fff" }} />
    </div>
  )
}

export function DocPreview({ html, width = 816, pageH = 1056 }) {
  const box = useRef(null); const [w, setW] = useState(600)
  useEffect(() => { const ro = new ResizeObserver(([e]) => setW(e.contentRect.width)); if (box.current) ro.observe(box.current); return () => ro.disconnect() }, [])
  // The preview is sandboxed without scripts, so lay out the pages from here (same code the PDF runs).
  const [paged, setPaged] = useState(0)
  useEffect(() => setPaged(0), [html])
  const onLoad = (e) => {
    const doc = e.currentTarget.contentDocument
    if (doc) paginateProposal(doc).then(() => setPaged(doc.querySelectorAll(".page").length))
  }
  const pages = paged || Math.max(1, (html.match(/<section class="page/g) || []).length)
  const scale = Math.min(1, w / width), H = pages * pageH + (pages + 1) * 16 + 16
  return (
    <div ref={box} style={{ width: "100%", height: H * scale, overflow: "hidden", borderRadius: 12, background: "#d9dcd6" }}>
      <iframe title="Proposal preview" srcDoc={previewProposalHTML(html)} sandbox="allow-same-origin" onLoad={onLoad} style={{ width, height: H, border: 0, transform: `scale(${scale})`, transformOrigin: "0 0", display: "block" }} />
    </div>
  )
}

export default function Proposals({ user, route }) {
  if (!canUseProposals(user)) return <div style={s.alert("error")}>Proposals are limited to Jacob, Oscar, and Candace.</div>
  if (route[1] === "settings") return <Settings user={user} />
  if (route[1]) return <Editor user={user} id={route[1]} />
  return <List user={user} />
}

// ─── List ────────────────────────────────────────────────────────────────────
function List({ user }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState(""); const [st, setSt] = useState(null); const [filter, setFilter] = useState("open")
  useEffect(() => {
    supabase.from("proposals").select("id,number,status,stage,title,customer,total,source,created_at,sent_at,accepted_at,job_number,last_error,reply_flag").order("created_at", { ascending: false })
      .then(({ data, error }) => (error ? setErr("Couldn't load proposals.") : setRows(data)))
    callProposals({ action: "status" }).then(setSt)
  }, [])
  const create = async (source = "walkthrough") => {
    const { data, error } = await supabase.from("proposals").insert({ source, prepared_by: prepKey(user) }).select("id").single()
    if (error) return setErr("Couldn't start a proposal: " + error.message)
    go(`proposals/${data.id}`)
  }
  const shown = (rows || []).filter((r) => filter === "all" ? true : filter === "open" ? ["draft", "review", "approved", "sent", "viewed"].includes(r.status) : r.status === filter)
  const mine = (rows || []).filter((r) => r.status === "review" && ((r.stage === "first" && st?.me === st?.first_approver) || (r.stage === "final" && user.is_super))).length
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {[["open", "Open"], ["review", `Needs approval${mine ? ` (${mine})` : ""}`], ["accepted", "Accepted"], ["all", "All"], ["inbox", "Inbox"]].map(([k, l]) => (
            <button key={k} onClick={() => setFilter(k)} style={{ ...s.btnGhost, background: filter === k ? INK_BG : "transparent", color: filter === k ? "#fff" : INK, borderRadius: 20, padding: "6px 14px", fontSize: 13 }}>{l}</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={s.btnSecondary} onClick={() => go("proposals/settings")}>Settings</button>
          <button style={s.btnSecondary} onClick={() => create("upload")}>Upload a proposal PDF</button>
          <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px", fontSize: 13 }} onClick={() => create()}>+ New walkthrough proposal</button>
        </div>
      </div>
      {st && !st.has_ai_key && <div style={s.alert("warning")}>The AI estimator isn't connected yet. {user.is_super ? "Add the Anthropic API key in Settings." : "Ask Jacob to add the API key."} You can still build proposals by hand.</div>}
      {st && !st.gmail_connected && <div style={s.alert("warning")}>Email isn't connected, so proposals can't be sent yet (Offers → Email setup).</div>}
      {err && <div style={s.alert("error")}>{err}</div>}
      {filter === "inbox" ? <InboxList user={user} /> : !rows ? <div style={{ color: MUTED, padding: 20 }}>Loading…</div> : shown.length === 0 ? (
        <div style={{ ...s.card, textAlign: "center", color: MUTED, padding: 40 }}>Nothing here yet.</div>
      ) : (
        <div style={{ ...s.card, padding: 0, overflow: "hidden" }}>
          <table className="eh-rtable" style={s.table}><thead><tr><th style={s.th}>Proposal</th><th style={s.th}>Customer</th><th style={s.th}>Status</th><th style={s.th}>Total</th><th style={s.th}>Updated</th></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id} onClick={() => go(`proposals/${r.id}`)} style={{ cursor: "pointer" }}>
                <td style={s.td}><div style={{ fontWeight: 700, color: INK }}>{r.title || "Untitled"}</div><div style={{ fontSize: 12, color: MUTED }}>{r.number}{r.source === "email" ? " · from email" : r.source === "upload" ? " · uploaded PDF" : ""}{r.job_number ? ` · Job ${r.job_number}` : ""}</div></td>
                <td style={s.td}>{r.customer?.company || r.customer?.name || ""}</td>
                <td style={s.td}><Status p={r} />{r.reply_flag && <div style={{ fontSize: 11, color: GD, fontWeight: 700, marginTop: 3 }}>Reply looks like a yes</div>}{r.last_error && !["accepted"].includes(r.status) && <div style={{ fontSize: 11, color: DANGER, marginTop: 3 }}>Problem: open it</div>}</td>
                <td style={s.td}>{r.total != null ? money(r.total) : ""}</td>
                <td style={s.td}>{fmt(r.accepted_at || r.sent_at || r.created_at)}</td>
              </tr>))}</tbody></table>
        </div>
      )}
    </div>
  )
}


// ─── Inbox: what the info@ bot did with each email ───────────────────────────
const KIND = { lead: ["Lead", GD, GSOFT], acceptance: ["Looks like a yes", GD, GSOFT], reply: ["Reply", "var(--info)", null], other: ["Other", MUTED, "#eef0f2"], skipped: ["Skipped", FAINT, "#f1f1ef"], error: ["Problem", DANGER, "#fdecea"], pending: ["Working", WARN, WSOFT] }
// Shown wherever the lead inbox isn't connected yet. info@ can use its own Google app (made while signed
// in as info@) or share admin@'s. Then: add the redirect address to that app, and Connect (Jacob only).
function ConnectInbox({ st, user, onError, onChanged }) {
  const [busy, setBusy] = useState(""); const [copied, setCopied] = useState(false)
  const [edit, setEdit] = useState(!st.own_client); const [cid, setCid] = useState(""); const [csec, setCsec] = useState("")
  const connect = async () => { setBusy("connect"); const r = await callProposals({ action: "inbox_auth_url" }); setBusy(""); if (r.error) onError(r.error); else location.href = r.url }
  const saveClient = async (clear) => {
    setBusy("client"); const r = await callProposals({ action: "inbox_set_client", client_id: clear ? "" : cid.replace(/\s+/g, ""), client_secret: clear ? "" : csec.replace(/\s+/g, "") }); setBusy("")
    if (r.error) return onError(r.error)
    setEdit(false); setCid(""); setCsec(""); onChanged?.()
  }
  const copy = async () => { try { await navigator.clipboard.writeText(st.redirect_uri); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* */ } }
  if (!user.is_super) return <div style={{ ...s.card, color: MUTED, fontSize: 14 }}>The info@ lead inbox isn't connected yet. Jacob connects it.</div>
  return (
    <div style={{ ...s.card, borderLeft: `4px solid ${G}`, fontSize: 14, lineHeight: 1.6, color: INK }}>
      <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 8 }}>Connect info@ to start the inbox bot</div>
      <ol style={{ paddingLeft: 20, margin: "0 0 14px" }}>
        <li style={{ marginBottom: 10 }}><b>Google app.</b> {st.has_client
            ? <>Using {st.own_client ? "info@'s own app" : "admin@'s app"}, Client ID starting <code style={{ background: PANEL, padding: "1px 5px", borderRadius: 4 }}>{st.client_hint}</code>.</>
            : "None set yet."}{" "}
          {!edit && <button style={{ ...s.btnGhost, fontSize: 13, padding: "2px 4px", color: GD, fontWeight: 700 }} onClick={() => setEdit(true)}>{st.own_client ? "Change" : "Use info@'s own app"}</button>}
          {edit && (
            <div style={{ background: PANEL, borderRadius: 10, padding: 12, marginTop: 6 }}>
              <div style={{ fontSize: 13, color: INK, fontWeight: 700, marginBottom: 4 }}>Paste info@'s Google app here, then Save</div>
              <div style={{ fontSize: 13, color: MUTED, marginBottom: 8 }}>In Google Cloud → Credentials (signed in as info@), open the OAuth client and copy its Client ID and Client secret (use the copy button next to the secret).</div>
              <input style={{ ...s.input, marginBottom: 8 }} placeholder="Client ID (…apps.googleusercontent.com)" value={cid} onChange={(e) => setCid(e.target.value)} />
              <input style={{ ...s.input, marginBottom: 8 }} placeholder="Client secret" type="password" value={csec} onChange={(e) => setCsec(e.target.value)} />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button style={{ ...s.btnPrimary, width: "auto", padding: "8px 16px", fontSize: 13 }} disabled={!!busy} onClick={() => saveClient(false)}>{busy === "client" ? "Saving…" : "Save"}</button>
                {st.own_client && <button style={{ ...s.btnSecondary, fontSize: 13 }} onClick={() => setEdit(false)}>Cancel</button>}
                {st.own_client && <button style={{ ...s.btnGhost, fontSize: 13 }} disabled={!!busy} onClick={() => saveClient(true)}>Go back to admin@'s app</button>}
              </div>
            </div>
          )}</li>
        <li style={{ marginBottom: 10 }}>In <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Google Cloud → Credentials</a>, open <b>that same</b> OAuth client{st.client_hint ? <> (ID starts {st.client_hint})</> : ""}. Under <b>Authorized redirect URIs</b>, click Add URI, paste this, and Save:
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
            <code style={{ fontSize: 12, background: PANEL, padding: "6px 8px", borderRadius: 6, wordBreak: "break-all", flex: "1 1 260px" }}>{st.redirect_uri}</code>
            <button style={{ ...s.btnSecondary, fontSize: 12, padding: "6px 10px" }} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          </div>
          {st.own_client && <div style={{ fontSize: 12.5, color: MUTED, marginTop: 6 }}>In info@'s Google Cloud project, also make sure the <b>Gmail API</b> is enabled (APIs & Services → Library → Gmail API → Enable).</div>}</li>
        <li>Wait a few minutes, then click <b>Connect info@</b> and sign in as info@empireelectricnv.com.</li>
      </ol>
      {st.has_client && <button style={{ ...s.btnPrimary, width: "auto", padding: "11px 20px" }} disabled={!!busy} onClick={connect}>{busy === "connect" ? "Opening Google…" : "Connect info@"}</button>}
    </div>
  )
}

function InboxList({ user }) {
  const [rows, setRows] = useState(null); const [busy, setBusy] = useState(""); const [err, setErr] = useState(""); const [st, setSt] = useState(null); const [showSkipped, setShowSkipped] = useState(false)
  const load = () => supabase.from("inbox_messages").select("*").order("received_at", { ascending: false }).limit(100).then(({ data }) => setRows(data || []))
  useEffect(() => { load(); callProposals({ action: "inbox_status" }).then(setSt) }, [])
  const check = async () => { setBusy("check"); setErr(""); const r = await callProposals({ action: "inbox_check" }); setBusy(""); if (r.error) setErr(r.error); load(); callProposals({ action: "inbox_status" }).then(setSt) }
  const makeLead = async (im) => { setBusy(im.id); const r = await callProposals({ action: "make_lead", inbox_id: im.id }); setBusy(""); if (r.error) setErr(r.error); else go(`proposals/${r.id}`) }
  const shown = (rows || []).filter((r) => showSkipped || r.kind !== "skipped")
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
        <div style={{ fontSize: 13, color: MUTED }}>
          {st ? (st.error ? <span style={{ color: DANGER }}>{st.error}</span> : st.connected ? <>Watching <b style={{ color: INK }}>{st.email}</b>{st.last_check && ` · last checked ${new Date(st.last_check).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`}{!st.enabled && " · paused"}</> : "Not connected yet.") : "…"}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <label style={{ fontSize: 12, color: MUTED, display: "flex", gap: 5, alignItems: "center" }}><input type="checkbox" checked={showSkipped} onChange={(e) => setShowSkipped(e.target.checked)} /> Show skipped</label>
          {st?.connected && <button style={s.btnSecondary} disabled={!!busy} onClick={check}>{busy === "check" ? "Checking…" : "Check now"}</button>}
        </div>
      </div>
      {err && <div style={s.alert("error")}>{err}</div>}
      {st && !st.error && !st.connected && <ConnectInbox st={st} user={user} onError={setErr} onChanged={() => callProposals({ action: "inbox_status" }).then(setSt)} />}
      {st?.last_error && <div style={s.alert("warning")}>Last check had a problem: {st.last_error}</div>}
      {!rows ? <div style={{ color: MUTED, padding: 20 }}>Loading…</div> : shown.length === 0 ? <div style={{ ...s.card, textAlign: "center", color: MUTED, padding: 40 }}>No emails handled yet.</div> : (
        <div style={{ ...s.card, padding: 0, overflow: "hidden" }}>
          <table style={s.table}><thead><tr><th style={s.th}>From</th><th style={s.th}>Email</th><th style={s.th}>What the bot did</th><th style={s.th}></th></tr></thead>
            <tbody>{shown.map((r) => { const [l, c, b] = KIND[r.kind] || KIND.other; return (
              <tr key={r.id}>
                <td style={{ ...s.td, width: 180 }}><div style={{ fontWeight: 700, color: INK }}>{r.from_name || r.from_addr}</div><div style={{ fontSize: 11, color: MUTED }}>{r.from_addr}</div><div style={{ fontSize: 11, color: FAINT }}>{r.received_at && new Date(r.received_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</div></td>
                <td style={s.td}><div style={{ fontWeight: 600, color: INK }}>{r.subject}</div><div style={{ fontSize: 12, color: MUTED }}>{r.snippet}</div></td>
                <td style={{ ...s.td, width: 240 }}><span style={s.badge(c, b)}>{l}</span><div style={{ fontSize: 12, color: MUTED, marginTop: 4 }}>{r.error || r.summary}</div></td>
                <td style={{ ...s.td, width: 130, textAlign: "right" }}>
                  {r.proposal_id ? <button style={s.btnGhost} onClick={() => go(`proposals/${r.proposal_id}`)}>Open</button>
                    : ["other", "reply", "error"].includes(r.kind) && <button style={{ ...s.btnGhost, fontSize: 12 }} disabled={!!busy} onClick={() => makeLead(r)}>{busy === r.id ? "Working…" : "Make proposal"}</button>}
                </td>
              </tr>) })}</tbody></table>
        </div>
      )}
    </div>
  )
}

// ─── form bits ───────────────────────────────────────────────────────────────
const Field = ({ label, children, half, third, hint }) => (
  <div style={{ ...s.field, flex: third ? "1 1 110px" : half ? "1 1 160px" : "1 1 100%", minWidth: 0 }}>
    <label style={s.label}>{label}</label>{children}{hint && <div style={{ fontSize: 11, color: FAINT, marginTop: 4 }}>{hint}</div>}
  </div>
)
const Row = ({ children }) => <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>{children}</div>
const Section = ({ title, children, right }) => (
  <div style={{ ...s.card, padding: "16px 18px", marginBottom: 12 }}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: GD, textTransform: "uppercase", letterSpacing: ".6px" }}>{title}</div>{right}
    </div>{children}
  </div>
)
const In = ({ value, onChange, ...p }) => <input style={s.input} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...p} />
const ListArea = ({ value, onChange, rows = 4, placeholder, disabled }) => (
  <textarea style={{ ...s.textarea, minHeight: rows * 22 }} disabled={disabled} placeholder={placeholder} value={(value || []).join("\n")} onChange={(e) => onChange(e.target.value.split("\n"))} />
)
const clean = (arr) => (arr || []).map((x) => String(x).trim()).filter(Boolean)

// ─── Editor ──────────────────────────────────────────────────────────────────
function Editor({ user, id }) {
  const [p, setP] = useState(null); const [err, setErr] = useState(""); const [msg, setMsg] = useState(""); const [saving, setSaving] = useState(false)
  const [customers, setCustomers] = useState([]); const [settings, setSettings] = useState(null); const [st, setSt] = useState(null)
  const [busy, setBusy] = useState(""); const [ask, setAsk] = useState(""); const [returnNote, setReturnNote] = useState(null); const [confirmSend, setConfirmSend] = useState(false)
  const sigs = useSigs(); const timer = useRef(null); const poll = useRef(null)

  const load = async () => {
    const { data, error } = await supabase.from("proposals").select("*").eq("id", id).maybeSingle()
    if (error || !data) return setErr("Proposal not found.")
    setP(data); return data
  }
  useEffect(() => {
    load()
    supabase.from("customers").select("*").order("company").then(({ data }) => setCustomers(data || []))
    supabase.from("proposal_settings").select("*").eq("id", 1).single().then(({ data }) => setSettings(data))
    callProposals({ action: "status" }).then(setSt)
    return () => { clearTimeout(timer.current); clearInterval(poll.current) }
  }, [id])
  // While the estimator works, check every 3 seconds.
  useEffect(() => {
    clearInterval(poll.current)
    if (p?.ai_busy) poll.current = setInterval(async () => { const d = await load(); if (d && !d.ai_busy) clearInterval(poll.current) }, 3000)
  }, [p?.ai_busy])

  const editable = p && ["draft", "review"].includes(p.status) && !p.ai_busy
  const uploaded = !!p && (p.source === "upload" || !!p.upload_path)
  // Uploaded proposals carry a typed total; everything else is priced from its lines.
  const totalFor = (x) => (x.source === "upload" || x.upload_path) ? Math.round(Number(x.total) || 0) : computeProposal({ ...x, settings: withRate(settingsFromRow(settings), x) }).total
  const save = (patch) => setP((cur) => {
    const next = { ...cur, ...patch }
    clearTimeout(timer.current); setSaving(true)
    timer.current = setTimeout(async () => {
      const t = totalFor(next)
      const fields = ["title", "subtitle", "kind", "customer_id", "customer", "site", "gc", "prepared_by", "difficulty", "walk_notes", "overview", "scope", "groups", "notes", "exclusions", "assumptions", "questions", "discount", "permitted", "labor_rate"]
      const { error } = await supabase.from("proposals").update({ ...Object.fromEntries(fields.map((f) => [f, next[f]])), total: t }).eq("id", id)
      setSaving(false); if (error) setErr(error.message)
    }, 600)
    return next
  })

  const act = async (action, extra = {}, okMsg = "Done.") => {
    clearTimeout(timer.current); setBusy(action); setErr(""); setMsg("")
    const r = await callProposals({ action, id, ...extra })
    setBusy("")
    if (r.error) setErr(r.error); else { setMsg(okMsg); await load() }
    return r
  }
  const draftAI = async (instruction = "") => {
    // Save pending edits first so the estimator sees them.
    clearTimeout(timer.current)
    const t = totalFor(p)
    const fields = ["title", "subtitle", "kind", "customer_id", "customer", "site", "gc", "prepared_by", "difficulty", "walk_notes", "overview", "scope", "groups", "notes", "exclusions", "assumptions", "questions", "discount", "permitted", "labor_rate"]
    await supabase.from("proposals").update({ ...Object.fromEntries(fields.map((f) => [f, p[f]])), total: t }).eq("id", id)
    const r = await act("ai_draft", { instruction }, "")
    if (!r.error) { setAsk(""); setP((x) => ({ ...x, ai_busy: true })) }
  }
  const duplicate = async () => {
    const keep = ["kind", "title", "subtitle", "customer_id", "customer", "site", "gc", "difficulty", "walk_notes", "overview", "scope", "groups", "notes", "exclusions", "assumptions", "questions", "discount", "permitted", "labor_rate"]
    const { data, error } = await supabase.from("proposals").insert({ ...Object.fromEntries(keep.map((k) => [k, p[k]])), source: "walkthrough", prepared_by: prepKey(user) }).select("id").single()
    if (error) setErr("Couldn't duplicate."); else go(`proposals/${data.id}`)
  }
  const remove = async () => {
    if (!window.confirm("Delete this proposal for good?")) return
    const { error } = await supabase.from("proposals").delete().eq("id", id)
    if (error) setErr("Couldn't delete."); else go("proposals")
  }
  const [pdfUrl, setPdfUrl] = useState("")
  const viewPath = p && (p.signed_pdf_path && uploaded ? p.signed_pdf_path : p.upload_path)
  // A replaced PDF keeps the same path, so re-sign after every upload and add a version so the
  // browser doesn't keep showing the old copy.
  const uploadStamp = (p?.ai_log || []).filter((m) => String(m.text || "").startsWith("Uploaded")).length
  useEffect(() => {
    if (!viewPath) return setPdfUrl("")
    supabase.storage.from("proposals").createSignedUrl(viewPath, 3600)
      .then(({ data }) => setPdfUrl(data?.signedUrl ? `${data.signedUrl}&v=${uploadStamp}-${Date.now()}` : ""))
  }, [viewPath, uploadStamp])
  const uploadPdf = async (file) => {
    if (!file) return
    if (file.type && file.type !== "application/pdf") return setErr("Pick a PDF file.")
    if (file.size > 15 * 1024 * 1024) return setErr("That PDF is over 15 MB.")
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file) })
    const r = await act("upload_pdf", { filename: file.name, data }, "PDF uploaded.")
    if (!r.error && !p.title) save({ title: file.name.replace(/\.pdf$/i, "") })
  }
  // Attachments: plans, photos, spec sheets. Customer ones go out with the proposal email and show on the accept page.
  const [attaching, setAttaching] = useState("")
  const attachOpen = p && !["accepted", "void", "declined"].includes(p.status) && !p.ai_busy
  const addAttachments = async (files) => {
    const list = [...(files || [])]
    if (!list.length) return
    setErr(""); setMsg("")
    let added = 0; const placedIn = []
    for (const [i, file] of list.entries()) {
      if (file.size > 15 * 1024 * 1024) { setErr(`${file.name} is over 15 MB.`); continue }
      setAttaching(`Uploading ${list.length > 1 ? `${i + 1} of ${list.length}` : file.name}…`)
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file) })
      const r = await callProposals({ action: "add_attachment", id, filename: file.name, type: file.type, data })
      if (r.error) { setErr(r.error); break }
      added++; placedIn.push(r.attachment?.group || "General")
    }
    setAttaching("")
    if (added) { setMsg(`${added} file${added === 1 ? "" : "s"} attached, filed under ${[...new Set(placedIn)].join(", ")}. Change the section below if that's wrong.`); await load() }
  }
  // Signed links so attached photos show in the preview, under their section.
  const [attUrls, setAttUrls] = useState({})
  const attKey = (p?.attachments || []).map((a) => a.path).join("|")
  useEffect(() => {
    const paths = (p?.attachments || []).filter((a) => /^image\/(png|jpe?g|gif|webp)$/i.test(a.type || "")).map((a) => a.path)
    if (!paths.length) return setAttUrls({})
    supabase.storage.from("proposals").createSignedUrls(paths, 3600).then(({ data }) => setAttUrls(Object.fromEntries((data || []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]))))
  }, [attKey])
  const sizeText = (n) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
  // Export PDF: saves pending edits, then the server renders the same PDF the customer gets.
  // Phones (especially the home-screen app) block tabs opened after a wait, so when the PDF is
  // ready we show Open / Share buttons the user taps. Desktop also starts the download right away.
  const [pdfOut, setPdfOut] = useState(null) // { url, view, name, file }
  const exportPdf = async () => {
    clearTimeout(timer.current); setBusy("export_pdf"); setErr(""); setPdfOut(null)
    if (editable && !uploaded) {
      const fields = ["title", "subtitle", "kind", "customer_id", "customer", "site", "gc", "prepared_by", "difficulty", "walk_notes", "overview", "scope", "groups", "notes", "exclusions", "assumptions", "questions", "discount", "permitted", "labor_rate"]
      await supabase.from("proposals").update({ ...Object.fromEntries(fields.map((f) => [f, p[f]])), total: totalFor(p) }).eq("id", id)
      setSaving(false)
    }
    const r = await callProposals({ action: "export_pdf", id })
    if (r.error || !r.url) { setBusy(""); return setErr(r.error || "Couldn't make the PDF.") }
    let file = null
    try {
      if (navigator.canShare) {
        const blob = await (await fetch(r.view || r.url)).blob()
        const f = new File([blob], r.name, { type: "application/pdf" })
        if (navigator.canShare({ files: [f] })) file = f
      }
    } catch { /* sharing is optional */ }
    setBusy(""); setPdfOut({ url: r.url, view: r.view || r.url, name: r.name, file })
    if (!window.matchMedia("(pointer: coarse)").matches) {
      const link = document.createElement("a"); link.href = r.url; link.download = r.name; document.body.appendChild(link); link.click(); link.remove()
    }
  }
  const sharePdf = async () => {
    try { await navigator.share({ files: [pdfOut.file], title: pdfOut.name }) } catch (e) { if (e?.name !== "AbortError") window.open(pdfOut.view, "_blank") }
  }
  const openPdf = async (path) => {
    const { data } = await supabase.storage.from("proposals").createSignedUrl(path, 300)
    if (data?.signedUrl) window.open(data.signedUrl, "_blank"); else setErr("Couldn't open that file.")
  }

  const tplSettings = (p && p.settings) || withRate(settingsFromRow(settings), p)
  const totals = useMemo(() => (p ? computeProposal({ ...p, settings: tplSettings }) : null), [p, tplSettings])
  const shownTotal = p ? (uploaded ? Math.round(Number(p.total) || 0) : totals.total) : 0
  const html = useMemo(() => p && settings ? renderProposalHTML({
    number: p.number, kind: p.kind, title: p.title, subtitle: p.subtitle, customer: p.customer, site: p.site, gc: p.gc, permitted: p.permitted, preparedBy: p.prepared_by,
    difficulty: p.difficulty, overview: clean(p.overview), scope: clean(p.scope), groups: p.groups, notes: clean(p.notes), exclusions: clean(p.exclusions),
    discount: p.discount, settings: tplSettings, date: p.sent_date || undefined, sentDate: p.sent_date, validUntil: p.valid_until,
    attachments: (p.attachments || []).filter((a) => a.customer !== false).map((a) => ({ ...a, url: attUrls[a.path] || "" })), choice: p.accepted_choice || undefined,
  }, proposalAssets(location.origin, sigs)) : "", [p, settings, sigs, attUrls])

  if (err && !p) return <div style={s.alert("error")}>{err}</div>
  if (!p || !settings) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>

  const c = p.customer || {}, site = p.site || {}
  const sameSite = !site.separate
  const pickCustomer = (cid) => {
    const x = customers.find((k) => k.id === cid)
    if (!x) return save({ customer_id: null })
    save({ customer_id: x.id, customer: { name: x.name, company: x.company, contact_name: x.contact_name || "", email: x.email || "", phone: x.phone || "", address: x.address || "", city: x.city || "", state: x.state || "NV", zip: x.zip || "" }, kind: x.kind === "gc" ? "commercial" : p.kind })
  }
  const setC = (k) => (v) => save({ customer: { ...c, [k]: v } })
  const setS = (k) => (v) => save({ site: { ...site, [k]: v } })
  const saveCustomer = async () => {
    const row = { name: c.contact_name || c.name || c.company, company: c.company || "", contact_name: c.contact_name || "", email: c.email || "", phone: c.phone || "", address: c.address || "", city: c.city || "", state: c.state || "NV", zip: c.zip || "", kind: p.kind === "commercial" ? "gc" : "customer" }
    if (!row.name) return setErr("Enter a name or company first.")
    const q = p.customer_id ? supabase.from("customers").update(row).eq("id", p.customer_id).select().single() : supabase.from("customers").insert(row).select().single()
    const { data, error } = await q
    if (error) return setErr("Couldn't save the customer: " + error.message)
    setCustomers((cs) => [...cs.filter((x) => x.id !== data.id), data].sort((a, b) => (a.company || a.name).localeCompare(b.company || b.name)))
    save({ customer_id: data.id }); setMsg("Customer saved to the list.")
  }

  // Line-item editing
  const groups = p.groups || []
  const setGroups = (g) => save({ groups: g })
  const setLine = (gi, li, patch) => setGroups(groups.map((g, i) => i !== gi ? g : { ...g, lines: g.lines.map((l, j) => j !== li ? l : { ...l, ...patch }) }))
  const addLine = (gi, type) => setGroups(groups.map((g, i) => i !== gi ? g : { ...g, lines: [...g.lines, type === "labor" ? { type, desc: "", qty: 1, hoursEach: 1 } : type === "material" ? { type, desc: "", qty: 1, depot: 0 } : { type, desc: "", qty: 1, price: 0 }] }))
  const delLine = (gi, li) => setGroups(groups.map((g, i) => i !== gi ? g : { ...g, lines: g.lines.filter((_, j) => j !== li) }))

  const isApprover = p.status === "review" && ((p.stage === "first" && (st?.me === st?.first_approver || user.is_super)) || (p.stage === "final" && user.is_super))
  const margin = totals.material ? Math.round((1 - totals.materialCost / totals.material) * 100) : null

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button style={s.btnGhost} onClick={() => go("proposals")}><span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}><Icon name="back" size={15} /> All proposals</span></button>
          <div style={{ fontSize: 18, fontWeight: 800, color: INK }}>{p.title || "New proposal"}</div>
          <span style={{ fontSize: 12, color: MUTED }}>{p.number}</span>
          <Status p={p} />
          {editable && <span style={{ fontSize: 12, color: FAINT }}>{saving ? "Saving…" : "Saved"}</span>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {(uploaded ? !!p.upload_path : (p.groups || []).length > 0) && <button style={s.btnSecondary} disabled={!!busy || p.ai_busy} onClick={exportPdf} title="Download this proposal as a PDF">{busy === "export_pdf" ? "Making PDF…" : "Export PDF"}</button>}
          {p.sent_pdf_path && <button style={s.btnSecondary} onClick={() => openPdf(p.sent_pdf_path)}>Sent PDF</button>}
          {p.signed_pdf_path && <button style={s.btnSecondary} onClick={() => openPdf(p.signed_pdf_path)}>Accepted PDF</button>}
          {["sent", "viewed"].includes(p.status) && <button style={s.btnSecondary} disabled={!!busy} onClick={() => act("resend", {}, `Emailed again to ${c.email}.`)}>Resend</button>}
          {attachOpen && <label style={{ ...s.btnSecondary, cursor: attaching ? "wait" : "pointer" }} title="Attach plans, photos or spec sheets">{attaching ? "Uploading…" : `Attach files${(p.attachments || []).length ? ` (${p.attachments.length})` : ""}`}<input type="file" multiple hidden disabled={!!attaching} onChange={(e) => { addAttachments(e.target.files); e.target.value = "" }} /></label>}
          <button style={s.btnSecondary} onClick={duplicate}>Duplicate</button>
          {!["accepted", "void"].includes(p.status) && p.status !== "draft" && <button style={s.btnWarn} onClick={() => window.confirm("Void this proposal? The customer's link will stop working.") && act("void", {}, "Voided.")}>Void</button>}
          {user.is_super && <button style={s.btnDanger} onClick={remove}>Delete</button>}
          {p.status === "draft" && !user.is_super && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 18px" }} disabled={!!busy || p.ai_busy} onClick={() => act("submit", {}, "Submitted. Jacob has been notified.")}>{busy === "submit" ? "Submitting…" : "Submit for approval"}</button>}
          {isApprover && <button style={s.btnSecondary} onClick={() => setReturnNote("")}>Send back</button>}
          {isApprover && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 18px" }} disabled={!!busy || p.ai_busy}
            onClick={() => (p.stage === "final" ? setConfirmSend(true) : act("approve", {}, "Approved. Sent to Jacob for final approval."))}>{p.stage === "final" ? "Approve and send" : "Approve"}</button>}
          {user.is_super && ["draft", "approved"].includes(p.status) && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 18px" }} disabled={!!busy || p.ai_busy} onClick={() => setConfirmSend(true)}>Send to customer</button>}
        </div>
      </div>
      {err && <div style={s.alert("error")}>{err}</div>}
      {msg && <div style={s.alert("success")}>{msg}</div>}
      {pdfOut && <div style={{ ...s.alert("success"), display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ flex: "1 1 180px", minWidth: 0, overflowWrap: "anywhere" }}>PDF ready: {pdfOut.name}</span>
        <a href={pdfOut.view} target="_blank" rel="noreferrer" style={{ ...s.btnSecondary, textDecoration: "none" }}>Open PDF</a>
        {pdfOut.file && <button style={s.btnSecondary} onClick={sharePdf}>Share / Save</button>}
        <button style={s.btnGhost} onClick={() => setPdfOut(null)} aria-label="Close">✕</button>
      </div>}
      {p.last_error && <div style={s.alert("warning")}>Last problem: {p.last_error}</div>}
      {p.reply_flag && ["sent", "viewed"].includes(p.status) && (
        <div style={{ ...s.alert("success"), lineHeight: 1.5 }}>
          <b>{p.reply_flag.from_name || p.reply_flag.from} replied and it reads like a yes.</b> {p.reply_flag.summary}
          <div style={{ fontSize: 12, color: INK, background: SURFACE, borderRadius: 8, padding: "8px 10px", margin: "8px 0", whiteSpace: "pre-wrap", maxHeight: 140, overflow: "auto" }}>{p.reply_flag.excerpt}</div>
          <div style={{ display: "flex", gap: 8 }}>
            {user.is_super && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "8px 16px", fontSize: 13 }} disabled={!!busy} onClick={() => {
              const ch = totals.choices
              let choice = ""
              if (ch.length) { choice = window.prompt(`Which option did they accept? Type one of: ${ch.map((x) => x.label).join(", ")}`, ch[0].label) || ""; if (!choice) return }
              if (window.confirm(`Confirm this proposal is accepted${choice ? ` (${choice})` : ""}? This creates the job and job number.`)) act("confirm_accept", { choice }, "Accepted. The job was created.")
            }}>Confirm acceptance</button>}
            <button style={s.btnSecondary} disabled={!!busy} onClick={() => act("dismiss_flag", {}, "Flag cleared.")}>Not a yes</button>
          </div>
        </div>
      )}
      {p.status === "accepted" && <div style={s.alert("success")}>Accepted by {p.accepted_name} on {new Date(p.accepted_at).toLocaleString()}. Job {p.job_number} was created.</div>}

      <div style={{ display: "flex", gap: 18, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 420px", maxWidth: 560, minWidth: 0 }}>
          <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Section title="Customer or GC">
              <Field label="Pick from list">
                <select style={s.input} value={p.customer_id || ""} onChange={(e) => pickCustomer(e.target.value)}>
                  <option value="">New / not in list</option>
                  {customers.map((x) => <option key={x.id} value={x.id}>{x.company || x.name}{x.kind === "gc" ? " (GC)" : ""}</option>)}
                </select>
              </Field>
              <Row>
                <Field label="Company" half><In value={c.company} onChange={setC("company")} /></Field>
                <Field label="Contact name" half><In value={c.contact_name || c.name} onChange={(v) => save({ customer: { ...c, contact_name: v, name: v } })} /></Field>
              </Row>
              <Row>
                <Field label="Email (proposal goes here)" half><In type="email" value={c.email} onChange={(v) => setC("email")(v.trim())} /></Field>
                <Field label="Phone" half><In value={c.phone} onChange={setC("phone")} /></Field>
              </Row>
              <Field label="Billing address"><In value={c.address} onChange={setC("address")} /></Field>
              <Row>
                <Field label="City" half><In value={c.city} onChange={setC("city")} /></Field>
                <Field label="State" third><In value={c.state} onChange={setC("state")} /></Field>
                <Field label="ZIP" third><In value={c.zip} onChange={setC("zip")} /></Field>
              </Row>
              <button style={{ ...s.btnSecondary, fontSize: 12 }} onClick={saveCustomer}>{p.customer_id ? "Update customer in list" : "Save to customer list"}</button>
            </Section>

            <Section title="Job">
              <Row>
                <Field label="Proposal title" half><In value={p.title} onChange={(v) => save({ title: v })} placeholder="e.g. Kitchen lighting upgrade" /></Field>
                <Field label="Type" half><select style={s.input} value={p.kind} onChange={(e) => save({ kind: e.target.value })}><option value="residential">Residential</option><option value="commercial">Commercial</option></select></Field>
              </Row>
              <Field label="Subtitle (optional)"><In value={p.subtitle} onChange={(v) => save({ subtitle: v })} /></Field>
              <Field label="Job site">
                <select style={s.input} value={sameSite ? "same" : "other"} onChange={(e) => save({ site: e.target.value === "same" ? {} : { separate: true, address: "", city: c.city || "", state: c.state || "NV" } })}>
                  <option value="same">Same as billing address</option><option value="other">Different job site</option>
                </select>
              </Field>
              {!sameSite && <><Field label="Site address"><In value={site.address} onChange={setS("address")} /></Field>
                <Row><Field label="City" half><In value={site.city} onChange={setS("city")} /></Field><Field label="State" third><In value={site.state} onChange={setS("state")} /></Field><Field label="ZIP" third><In value={site.zip} onChange={setS("zip")} /></Field></Row></>}
              <Row>
                <Field label="General contractor (if any)" half>
                  <input style={s.input} list="gc-list" value={p.gc || ""} onChange={(e) => save({ gc: e.target.value })} />
                  <datalist id="gc-list">{customers.filter((x) => x.kind === "gc").map((x) => <option key={x.id} value={x.company || x.name} />)}</datalist>
                </Field>
                <Field label="Prepared by" half><select style={s.input} value={p.prepared_by} onChange={(e) => save({ prepared_by: e.target.value })}>{Object.entries(PREPARERS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></Field>
              </Row>
              {!uploaded && <label style={{ display: "flex", alignItems: "flex-start", gap: 8, margin: "4px 0 12px", fontSize: 14, cursor: "pointer" }}>
                <input type="checkbox" style={{ marginTop: 3, flex: "0 0 auto" }} checked={p.permitted !== false} onChange={(e) => save({ permitted: e.target.checked })} />
                <span style={{ minWidth: 0 }}><span style={{ fontWeight: 600 }}>Permit &amp; inspection included</span><span style={{ display: "block", color: MUTED, fontSize: 12 }}>Uncheck to drop "Permitted" from the price box.</span></span>
              </label>}
              {!uploaded && <><Row><Field label="Difficulty (multiplies labor hours)" half><select style={s.input} value={p.difficulty} onChange={(e) => save({ difficulty: Number(e.target.value) })}>{DIFFICULTY.map(([v, l]) => <option key={v} value={v}>{l} ×{v}</option>)}</select></Field>
              <Field label="Labor rate ($/hr)" half hint={`Blank uses the default $${settingsFromRow(settings)?.laborRate ?? ""}/hr`}><input style={s.input} type="number" inputMode="decimal" min="0" step="1" value={p.labor_rate ?? ""} placeholder={String(settingsFromRow(settings)?.laborRate ?? "")} onChange={(e) => save({ labor_rate: e.target.value === "" ? null : Number(e.target.value) })} /></Field></Row>
              <Field label="Walkthrough notes" hint="Everything you saw: rooms, counts, distances, panel info, access, customer wishes. The estimator writes the proposal from this.">
                <textarea style={{ ...s.textarea, minHeight: 150 }} value={p.walk_notes} onChange={(e) => save({ walk_notes: e.target.value })} placeholder={"e.g. Kitchen remodel. 8 new 6\" wafers on 2 dimmer zones, under-cabinet lights both runs. 2 new countertop circuits + DW/disposal + micro. Panel in garage, 200A Square D, 6 open spaces. Finished ceilings, attic access above."} />
              </Field>
              </>}
              {p.lead && <div style={{ fontSize: 12, color: MUTED, background: PANEL, padding: 10, borderRadius: 8, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}><b>From email:</b> {p.lead.from} · {p.lead.subject}{"\n\n"}{p.lead.body}</div>}
            </Section>
          </fieldset>

          {uploaded && (
            <Section title="Proposal PDF" right={<span style={{ fontSize: 13, fontWeight: 800, color: INK }}>{money(shownTotal)}</span>}>
              <div style={{ fontSize: 13, color: MUTED, marginBottom: 12, lineHeight: 1.5 }}>For a proposal built outside the hub. The customer gets this PDF exactly as uploaded, with the same accept-and-sign link. Their signature is added as a last page.</div>
              {p.upload_path
                ? <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                    <span style={s.badge(GD, GSOFT)}>PDF</span><span style={{ fontSize: 13, fontWeight: 600, color: INK, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{p.upload_name || "proposal.pdf"}</span>
                    {editable && <label style={{ ...s.btnSecondary, fontSize: 12, cursor: "pointer" }}>Replace<input type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { uploadPdf(e.target.files?.[0]); e.target.value = "" }} /></label>}
                    {editable && <button style={{ ...s.btnGhost, fontSize: 12, color: DANGER }} onClick={() => window.confirm("Remove the uploaded PDF?") && act("remove_upload", {}, "PDF removed.")}>Remove</button>}
                  </div>
                : editable && <label className="btn-primary" style={{ ...s.btnPrimary, display: "block", textAlign: "center", cursor: "pointer", marginBottom: 12 }}>{busy === "upload_pdf" ? "Uploading…" : "Choose PDF to upload"}<input type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { uploadPdf(e.target.files?.[0]); e.target.value = "" }} /></label>}
              <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                <Field label="Proposal total (what the customer accepts)" hint="Type the total exactly as it appears on the PDF. It shows on the accept page and the job.">
                  <input style={s.input} type="number" step="1" min="0" value={p.total ?? ""} onChange={(e) => save({ total: e.target.value === "" ? null : Number(e.target.value) })} />
                </Field>
                <Field label="Internal notes (not sent)"><textarea style={{ ...s.textarea, minHeight: 70 }} value={p.walk_notes} onChange={(e) => save({ walk_notes: e.target.value })} /></Field>
              </fieldset>
            </Section>
          )}

          <Section title="Attachments" right={<span style={{ fontSize: 12, color: MUTED }}>{(p.attachments || []).length || ""}</span>}>
            <div style={{ fontSize: 13, color: MUTED, marginBottom: 10, lineHeight: 1.5 }}>Plans, photos, spec sheets, cut sheets. Each file is filed under the price section it belongs to (picked automatically; change it here). Customer photos print in the proposal under that section, and customer files go with the email and the accept page. Unchecked files stay internal. The estimator reads them when drafting.</div>
            {(p.attachments || []).map((a) => (
              <div key={a.path} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "7px 0", borderTop: `1px solid ${BORDER}` }}>
                <span style={s.badge(GD, GSOFT)}>{(a.name.split(".").pop() || "file").slice(0, 4).toUpperCase()}</span>
                <button style={{ ...s.btnGhost, padding: 0, fontSize: 13, fontWeight: 600, color: INK, flex: 1, minWidth: 0, textAlign: "left", overflowWrap: "anywhere" }} title="Open" onClick={() => openPdf(a.path)}>{a.name}</button>
                <span style={{ fontSize: 11, color: FAINT }}>{sizeText(a.size)}</span>
                {!uploaded && <select style={{ ...s.input, width: "auto", maxWidth: 200, padding: "3px 6px", fontSize: 12 }} title="Section of the proposal this file belongs to" disabled={!attachOpen || !!busy} value={(p.groups || []).some((g) => g.name === a.group) ? a.group : ""}
                  onChange={(e) => act("set_attachment", { path: a.path, group: e.target.value }, e.target.value ? `Filed under ${e.target.value}.` : "Filed under General.")}>
                  <option value="">General</option>{(p.groups || []).map((g, gi) => <option key={gi} value={g.name}>{g.name}</option>)}
                </select>}
                <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: a.customer !== false ? GD : MUTED, cursor: attachOpen ? "pointer" : "default" }}>
                  <input type="checkbox" checked={a.customer !== false} disabled={!attachOpen || !!busy} style={{ accentColor: G }} onChange={(e) => act("set_attachment", { path: a.path, customer: e.target.checked }, e.target.checked ? "Will be sent to the customer." : "Kept internal.")} />Customer
                </label>
                {attachOpen && <button style={{ ...s.btnGhost, color: DANGER, padding: "2px 6px" }} title="Remove" onClick={() => window.confirm(`Remove ${a.name}?`) && act("remove_attachment", { path: a.path }, "Attachment removed.")}>✕</button>}
              </div>
            ))}
            {attachOpen && <label style={{ ...s.btnSecondary, display: "block", textAlign: "center", cursor: attaching ? "wait" : "pointer", marginTop: (p.attachments || []).length ? 10 : 0 }}>{attaching || "+ Add files"}<input type="file" multiple hidden disabled={!!attaching} accept=".pdf,.jpg,.jpeg,.png,.heic,.webp,.gif,.doc,.docx,.xls,.xlsx,.csv,.txt,.dwg,.dxf,.zip,application/pdf,image/*" onChange={(e) => { addAttachments(e.target.files); e.target.value = "" }} /></label>}
            {["sent", "viewed"].includes(p.status) && (p.attachments || []).length > 0 && <div style={{ fontSize: 11, color: FAINT, marginTop: 8 }}>Already sent: changes show on the customer's page right away, and Resend emails the current customer files.</div>}
          </Section>

          {!uploaded && <><Section title="Estimator" right={st?.has_ai_key === false && <span style={{ fontSize: 11, color: WARN }}>API key needed</span>}>
            {(p.ai_log || []).length === 0 && !p.ai_busy && <div style={{ fontSize: 13, color: MUTED, marginBottom: 10 }}>Fill in the customer and walkthrough notes, then let the estimator write the scope and pricing. You can edit anything after.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 280, overflow: "auto", marginBottom: 10 }}>
              {(p.ai_log || []).map((m, i) => (
                <div key={i} style={{ alignSelf: m.who === "Estimator" ? "flex-start" : "flex-end", maxWidth: "88%", background: m.who === "Estimator" ? GSOFT : PANEL, borderRadius: 10, padding: "8px 11px", fontSize: 13, lineHeight: 1.45 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: m.who === "Estimator" ? GD : MUTED, marginBottom: 2 }}>{m.who}</div>{m.text}
                </div>
              ))}
              {p.ai_busy && <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, color: GD }}><Icon name="spinner" size={16} color={G} spin /> The estimator is working. This usually takes under a minute.</div>}
            </div>
            {editable && <>
              {(p.groups || []).length === 0
                ? <button className="btn-primary" style={s.btnPrimary} disabled={!!busy || !p.walk_notes?.trim()} onClick={() => draftAI("")}>Draft proposal with AI</button>
                : <div style={{ display: "flex", gap: 8 }}>
                    <input style={{ ...s.input, flex: 1 }} value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Tell the estimator what to change…" onKeyDown={(e) => e.key === "Enter" && ask.trim() && draftAI(ask.trim())} />
                    <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px" }} disabled={!ask.trim() || !!busy} onClick={() => draftAI(ask.trim())}>Send</button>
                  </div>}
            </>}
          </Section>

          {(clean(p.questions).length > 0 || clean(p.assumptions).length > 0) && (
            <Section title="For the team (not on the proposal)">
              {clean(p.questions).length > 0 && <><div style={{ fontSize: 12, fontWeight: 700, color: WARN, marginBottom: 4 }}>Questions for the customer</div><ul style={{ margin: "0 0 10px 18px", fontSize: 13, lineHeight: 1.5 }}>{clean(p.questions).map((q, i) => <li key={i}>{q}</li>)}</ul></>}
              {clean(p.assumptions).length > 0 && <><div style={{ fontSize: 12, fontWeight: 700, color: MUTED, marginBottom: 4 }}>Assumptions to verify</div><ul style={{ margin: "0 0 0 18px", fontSize: 13, lineHeight: 1.5 }}>{clean(p.assumptions).map((q, i) => <li key={i}>{q}</li>)}</ul></>}
            </Section>
          )}

          <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Section title="Pricing" right={<span style={{ fontSize: 13, fontWeight: 800, color: INK }}>{money(totals.total)}</span>}>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12, color: MUTED, marginBottom: 12 }}>
                <span><b style={{ color: INK }}>{totals.hours}</b> labor hrs</span><span>Labor <b style={{ color: INK }}>{money(totals.labor)}</b></span>
                <span>Material <b style={{ color: INK }}>{money(totals.material)}</b>{margin != null && ` (${margin}% over cost)`}</span><span>Other <b style={{ color: INK }}>{money(totals.other)}</b></span>
                <span>@ ${tplSettings.laborRate}/hr</span>{totals.choices.length > 0 && <span style={{ color: "#1d4ed8" }}>Choose one: {totals.choices.map((x) => <b key={x.label}>{x.label} {money(x.total)} </b>)}</span>}{totals.options.length > 0 && <span style={{ color: WARN }}>Add-ons <b>+{money(totals.options.reduce((a, o) => a + o.total, 0))}</b> (not in total)</span>}
              </div>
              {groups.map((g, gi) => (
                <div key={gi} style={{ border: `1px solid ${BORDER}`, borderRadius: 10, padding: 10, marginBottom: 10 }}>
                  <div className="eh-grouphead" style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
                    <input style={{ ...s.input, fontWeight: 700, flex: 1 }} value={g.name} onChange={(e) => setGroups(groups.map((x, i) => i === gi ? { ...x, name: e.target.value } : x))} />
                    <select title="Included: in the price. Option 1/2/3: either/or choices, each with its own total; the customer picks one. Add-on: priced but not in any total." style={{ ...s.input, width: "auto", padding: "4px 6px", fontSize: 12, fontWeight: 700, color: totals.groups[gi]?.option ? WARN : totals.groups[gi]?.choice ? "#1d4ed8" : MUTED }}
                      value={totals.groups[gi]?.option ? "addon" : (g.choice || totals.groups[gi]?.choice || "")}
                      onChange={(e) => { const v = e.target.value; setGroups(groups.map((x, i) => i !== gi ? x : { ...x, role: v ? (v === "addon" ? "addon" : "choice") : "included", option: v === "addon", choice: v && v !== "addon" ? v : "", name: String(x.name || "").replace(/^\s*(option(al)?|alt(ernate)?|add[- ]?(on|alt(ernate)?))\s*#?\s*([0-9]{1,2}|[A-Z](?=\s*[:\-\u2013\u2014.)]))?\s*[:\-\u2013\u2014.)]\s*/i, "") })) }}>
                      <option value="">Included</option>{["Option 1", "Option 2", "Option 3", "Option 4"].map((o) => <option key={o} value={o}>{o} (choose one)</option>)}<option value="addon">Add-on (not in total)</option>
                    </select>
                    <span style={{ fontWeight: 800, minWidth: 70, textAlign: "right", color: totals.groups[gi]?.option ? WARN : INK }}>{totals.groups[gi]?.option ? "+" : ""}{money(totals.groups[gi]?.total)}</span>
                    {editable && <button style={{ ...s.btnGhost, color: DANGER, padding: "4px 6px" }} title="Remove group" onClick={() => window.confirm("Remove this group?") && setGroups(groups.filter((_, i) => i !== gi))}>✕</button>}
                  </div>
                  {g.lines.map((l, li) => (
                    <div key={li} className="eh-line" style={{ display: "grid", gridTemplateColumns: "62px 1fr 54px 70px 66px 22px", gap: 5, alignItems: "center", fontSize: 12, marginBottom: 4 }}>
                      <span style={{ ...s.badge(l.type === "labor" ? "#1d4ed8" : l.type === "material" ? GD : MUTED, l.type === "labor" ? "#e8efff" : l.type === "material" ? GSOFT : PANEL), fontSize: 10, textAlign: "center" }}>{l.type}</span>
                      <input style={{ ...s.input, padding: "6px 8px", fontSize: 12 }} value={l.desc} title={l.code || l.sku || ""} onChange={(e) => setLine(gi, li, { desc: e.target.value })} />
                      <input style={{ ...s.input, padding: "6px 6px", fontSize: 12 }} type="number" step="any" value={l.qty} title={l.unit || "qty"} onChange={(e) => setLine(gi, li, { qty: e.target.value === "" ? "" : Number(e.target.value) })} />
                      {l.type === "labor" ? <input style={{ ...s.input, padding: "6px 6px", fontSize: 12 }} type="number" step="any" value={l.hoursEach} title="hours each" onChange={(e) => setLine(gi, li, { hoursEach: Number(e.target.value) })} />
                        : l.type === "material" ? <input style={{ ...s.input, padding: "6px 6px", fontSize: 12, color: l.est ? WARN : INK }} type="number" step="any" value={l.depot || l.cost || ""} title={l.depot ? "Home Depot price (+markup)" : "our cost (+markup)"} onChange={(e) => setLine(gi, li, l.depot || !l.cost ? { depot: Number(e.target.value), est: false } : { cost: Number(e.target.value) })} />
                          : <input style={{ ...s.input, padding: "6px 6px", fontSize: 12 }} type="number" step="any" value={l.price} title="price each" onChange={(e) => setLine(gi, li, { price: Number(e.target.value) })} />}
                      <span style={{ textAlign: "right", fontWeight: 600 }} title={l.type === "labor" ? `${lineHours(l, p.difficulty)} hrs` : l.type === "material" ? `${money(materialUnitPrice(l, tplSettings))} each` : ""}>{money(lineAmount(l, tplSettings, p.difficulty))}</span>
                      {editable ? <button style={{ ...s.btnGhost, color: FAINT, padding: 0 }} onClick={() => delLine(gi, li)}>✕</button> : <span />}
                    </div>
                  ))}
                  {editable && <div style={{ display: "flex", gap: 6, marginTop: 6 }}>{["labor", "material", "other"].map((t) => <button key={t} style={{ ...s.btnGhost, fontSize: 11, padding: "3px 8px" }} onClick={() => addLine(gi, t)}>+ {t}</button>)}</div>}
                </div>
              ))}
              {editable && <button style={{ ...s.btnSecondary, fontSize: 12 }} onClick={() => setGroups([...groups, { name: "New group", lines: [] }])}>+ Add group</button>}
              <div style={{ fontSize: 11, color: FAINT, marginTop: 8, lineHeight: 1.5 }}>Labor: qty × hours each × difficulty × rate. Material: Home Depot price +{tplSettings.depotMarkup}%, or our cost +{tplSettings.costMarkup}%. Orange prices are the estimator's guesses; check them. Set a group to Option 1 / Option 2 for either/or prices (the customer picks one when signing; Included groups count in every option). Add-on groups are priced but never in a total.</div>
              <Row>
                <Field label="Discount label" half><In value={p.discount?.label} onChange={(v) => save({ discount: { ...(p.discount || {}), label: v } })} placeholder="e.g. Repeat customer discount" /></Field>
                <Field label="Discount $" half><In type="number" value={p.discount?.amount} onChange={(v) => save({ discount: { ...(p.discount || {}), amount: Number(v) || 0 } })} /></Field>
              </Row>
            </Section>

            <Section title="Proposal text">
              <Field label="Overview (one paragraph per line)"><ListArea value={p.overview} onChange={(v) => save({ overview: v })} rows={4} /></Field>
              <Field label="What's included (one per line)"><ListArea value={p.scope} onChange={(v) => save({ scope: v })} rows={6} /></Field>
              <Field label="Notes and allowances (one per line)"><ListArea value={p.notes} onChange={(v) => save({ notes: v })} rows={2} /></Field>
              <Field label="Not included (one per line)"><ListArea value={p.exclusions} onChange={(v) => save({ exclusions: v })} rows={3} /></Field>
            </Section>
          </fieldset></>}
          {uploaded && (p.ai_log || []).length > 0 && (
            <Section title="History">
              {(p.ai_log || []).map((m, i) => <div key={i} style={{ fontSize: 13, color: INK, marginBottom: 6 }}><b>{m.who}:</b> {m.text} <span style={{ color: FAINT, fontSize: 11 }}>{fmt(m.at)}</span></div>)}
            </Section>
          )}
        </div>
        <div style={{ flex: "1 1 420px", minWidth: 0, position: "sticky", top: 12 }}>{uploaded ? <PdfView url={pdfUrl} /> : <DocPreview html={html} />}</div>
      </div>

      {confirmSend && (
        <Modal title="Send to the customer?" onClose={() => setConfirmSend(false)} width={460}>
          <p style={{ fontSize: 14, lineHeight: 1.6 }}><b>{c.company || c.name}</b> ({c.email || "no email"}) gets the proposal for <b>{money(shownTotal)}</b> with a link to accept and sign online. After sending it's locked.</p>
          <p style={{ fontSize: 13, lineHeight: 1.5, color: MUTED }}>{(p.attachments || []).filter((a) => a.customer !== false).length ? `Attached: ${(p.attachments || []).filter((a) => a.customer !== false).map((a) => a.name).join(", ")}.` : "No attachments. Use Attach files at the top to add plans or photos first."}</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
            <button style={s.btnSecondary} onClick={() => setConfirmSend(false)}>Cancel</button>
            <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={!!busy}
              onClick={async () => { const r = await act(p.status === "review" ? "approve" : "send", {}, `Sent to ${c.email}.`); if (!r.error) setConfirmSend(false) }}>{busy ? "Sending…" : "Send"}</button>
          </div>
        </Modal>
      )}
      {returnNote !== null && (
        <Modal title="Send back for changes" onClose={() => setReturnNote(null)} width={460}>
          <textarea style={{ ...s.textarea, minHeight: 100 }} value={returnNote} onChange={(e) => setReturnNote(e.target.value)} placeholder="What needs to change?" />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
            <button style={s.btnSecondary} onClick={() => setReturnNote(null)}>Cancel</button>
            <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} onClick={async () => { await act("return", { note: returnNote }, "Sent back."); setReturnNote(null) }}>Send back</button>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ─── Settings: rates, terms, API key, labor units ────────────────────────────
const LABOR_PAGE_SIZE = 50
const LABOR_EXPORT_BATCH = 500
const LABOR_FIELDS = "id,code,category,description,unit,hours,source,active"

function laborFilter(term) {
  const escaped = term.replace(/[\\%_]/g, "\\$&")
  const pattern = JSON.stringify("%" + escaped + "%")
  return ["code", "category", "description"].map((field) => field + ".ilike." + pattern).join(",")
}

function parseLaborCsv(text) {
  const rows = []; let row = []; let field = ""; let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++ }
      else if (quoted || !field) quoted = !quoted
      else throw new Error("Unexpected quote in CSV.")
    } else if (!quoted && (c === "," || c === "\n" || c === "\r")) {
      row.push(field.trim()); field = ""
      if (c !== ",") {
        if (row.some(Boolean)) rows.push(row)
        row = []
        if (c === "\r" && text[i + 1] === "\n") i++
      }
    } else field += c
  }
  if (quoted) throw new Error("Unclosed quoted field in CSV.")
  row.push(field.trim())
  if (row.some(Boolean)) rows.push(row)
  if (/^code$/i.test(rows[0]?.[0] || "")) rows.shift()
  if (!rows.length) throw new Error("No labor units found in the CSV.")
  const codes = new Set()
  return rows.map(([rawCode, category, description, unit, rawHours, source], index) => {
    const code = rawCode?.toUpperCase(), hours = Number(rawHours)
    if (!code || !description || !rawHours || !Number.isFinite(hours) || hours < 0) throw new Error("Invalid labor unit in data row " + (index + 1) + ".")
    if (codes.has(code)) throw new Error("Duplicate labor unit code: " + code)
    codes.add(code)
    return { code, category: category || "General", description, unit: unit || "ea", hours, source: source || "imported", active: true }
  })
}

function LeadInbox({ user, row, setRow, setErr, setMsg }) {
  const [st, setSt] = useState(null); const [busy, setBusy] = useState("")
  const sup = user.is_super
  const load = () => callProposals({ action: "inbox_status" }).then(setSt)
  useEffect(() => {
    load()
    const q = new URLSearchParams(location.hash.split("?")[1] || ""), r = q.get("inbox")
    if (r) {
      if (r === "connected") setMsg("Lead inbox connected. New emails will be checked every 5 minutes.")
      else setErr(r === "denied" ? "Google sign-in was cancelled." : r === "expired" ? "That sign-in took too long. Try Connect again." : "Google turned down the connection. The usual cause is a wrong client secret: in Google Cloud click + Add secret, copy the new one, paste it here with the Client ID, Save, and Connect again.")
      history.replaceState(null, "", "#/proposals/settings")
    }
  }, [])
  const toggle = async (k, v) => {
    const { error } = await supabase.from("proposal_settings").update({ [k]: v }).eq("id", 1)
    if (error) setErr(error.message); else { setRow({ ...row, [k]: v }); load() }
  }
  const run = async (label, body, ok) => { setBusy(label); setErr(""); const r = await callProposals(body); setBusy(""); if (r.error) setErr(r.error); else ok?.(r); load() }
  return (
    <Section title="Lead inbox (info@)" right={st && <span style={s.badge(st.connected ? GD : WARN, st.connected ? GSOFT : WSOFT)}>{st.connected ? "Connected" : "Not connected"}</span>}>
      {!st ? <div style={{ color: MUTED }}>Checking…</div> : st.error ? <div style={s.alert("error")}>Couldn't check the lead inbox: {st.error} <button style={{ ...s.btnGhost, fontSize: 13 }} onClick={load}>Try again</button></div> : !st.connected ? <ConnectInbox st={st} user={user} onError={setErr} onChanged={load} /> : (
        <div style={{ fontSize: 13, lineHeight: 1.6, color: INK }}>
          {st.connected ? (
            <p style={{ marginBottom: 10 }}>Watching <b>{st.email}</b> every 5 minutes. Leads get a drafted proposal and go to Oscar, then you. Replies that read like a yes are flagged for you to confirm. Everything the bot handled gets the <b>EmpireHub</b> label in Gmail and shows in the Inbox tab.{st.last_check && <> Last checked {new Date(st.last_check).toLocaleString()}.</>}</p>
          ) : (
            <ol style={{ paddingLeft: 18, marginBottom: 10 }}>
              <li>In <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Google Cloud → Credentials</a>, open the Empire Hub web client and add this to Authorized redirect URIs, then Save:<br /><code style={{ fontSize: 12, background: PANEL, padding: "2px 6px", borderRadius: 6, wordBreak: "break-all" }}>{st.redirect_uri}</code></li>
              <li>Click <b>Connect info@</b> and sign in as info@empireelectricnv.com. If info@ is a group or alias rather than its own mailbox, sign in as the account that receives its mail.</li>
            </ol>
          )}
          {st.last_error && <div style={s.alert("warning")}>Last check had a problem: {st.last_error}</div>}
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "6px 0 12px" }}>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" disabled={!sup} checked={!!row.inbox_enabled} onChange={(e) => toggle("inbox_enabled", e.target.checked)} /> Check the inbox</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" disabled={!sup} checked={!!row.inbox_auto_draft} onChange={(e) => toggle("inbox_auto_draft", e.target.checked)} /> Draft proposals for leads automatically</label>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {sup && st.has_client && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px", fontSize: 13 }} disabled={!!busy} onClick={() => run("connect", { action: "inbox_auth_url" }, (r) => { location.href = r.url })}>{st.connected ? "Reconnect" : "Connect info@"}</button>}
            {sup && !st.has_client && <span style={{ color: WARN }}>Set up the Google app in Offers → Email setup first.</span>}
            {st.connected && <button style={s.btnSecondary} disabled={!!busy} onClick={() => run("check", { action: "inbox_check" }, (r) => setMsg(r.skipped ? `Not checked: ${r.skipped}.` : `Checked. ${r.results?.length || 0} new email(s) handled.`))}>{busy === "check" ? "Checking…" : "Check now"}</button>}
            {sup && st.connected && <button style={s.btnGhost} onClick={() => window.confirm("Disconnect the lead inbox?") && run("dc", { action: "inbox_disconnect" }, () => setMsg("Lead inbox disconnected."))}>Disconnect</button>}
          </div>
        </div>
      )}
    </Section>
  )
}

function Settings({ user }) {
  const [row, setRow] = useState(null); const [units, setUnits] = useState([]); const [st, setSt] = useState(null)
  const [err, setErr] = useState(""); const [msg, setMsg] = useState(""); const [key, setKey] = useState(""); const [q, setQ] = useState("")
  const [catalog, setCatalog] = useState({ term: "", page: 0 })
  const [count, setCount] = useState(null); const [loadingUnits, setLoadingUnits] = useState(true)
  const [version, setVersion] = useState(0); const [transfer, setTransfer] = useState("")
  const sup = user.is_super
  const refreshUnits = () => setVersion((v) => v + 1)
  useEffect(() => {
    supabase.from("proposal_settings").select("*").eq("id", 1).single().then(({ data, error }) => {
      if (error) setErr(error.message)
      else setRow(data)
    })
    callProposals({ action: "status" }).then(setSt)
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => setCatalog({ term: q.trim(), page: 0 }), 250)
    return () => clearTimeout(timer)
  }, [q])
  const { term, page } = catalog
  useEffect(() => {
    let current = true
    const start = page * LABOR_PAGE_SIZE
    setLoadingUnits(true)
    setCount(null)
    setUnits([])
    let query = supabase.from("labor_units").select(LABOR_FIELDS, { count: "exact" }).order("category").order("code")
    if (term) query = query.or(laborFilter(term))
    query.range(start, start + LABOR_PAGE_SIZE - 1).then(({ data, count: total, error }) => {
      if (!current) return
      if (error) setErr(error.message)
      else {
        setCount(total)
        setUnits(data || [])
        const last = Math.max(0, Math.ceil(total / LABOR_PAGE_SIZE) - 1)
        if (page > last) setCatalog({ term, page: last })
      }
      setLoadingUnits(false)
    })
    return () => { current = false }
  }, [term, page, version])
  const saveRow = async () => {
    const { error } = await supabase.from("proposal_settings").update({ labor_rate: Number(row.labor_rate), depot_markup: Number(row.depot_markup), cost_markup: Number(row.cost_markup), valid_days: Number(row.valid_days), payment_terms: row.payment_terms, payment_terms_commercial: row.payment_terms_commercial, warranty: row.warranty, ai_model: row.ai_model, users: row.users, updated_at: new Date().toISOString() }).eq("id", 1)
    if (error) setErr(error.message); else setMsg("Settings saved. New proposals use them; sent proposals keep the rates they were sent with.")
  }
  const saveUnit = async (u) => {
    const { error } = await supabase.from("labor_units").update({ hours: Number(u.hours), description: u.description, unit: u.unit, category: u.category, active: u.active, source: u.source === "starter" ? "company" : u.source, updated_at: new Date().toISOString() }).eq("id", u.id)
    if (error) setErr(error.message)
  }
  const importCsv = async (file) => {
    setErr(""); setMsg(""); setTransfer("Importing…")
    let imported = 0
    try {
      const records = parseLaborCsv((await file.text()).replace(/^\uFEFF/, ""))
      for (let i = 0; i < records.length; i += LABOR_EXPORT_BATCH) {
        const batch = records.slice(i, i + LABOR_EXPORT_BATCH)
        const { error } = await supabase.from("labor_units").upsert(batch, { onConflict: "code" })
        if (error) throw error
        imported += batch.length
        setTransfer("Imported " + imported.toLocaleString() + " of " + records.length.toLocaleString() + "…")
      }
      setMsg("Imported " + imported.toLocaleString() + " labor units.")
    } catch (error) {
      setErr(imported ? "Saved " + imported.toLocaleString() + " rows before the import stopped. Retry the same file to finish. " + error.message : error.message)
    } finally {
      setTransfer("")
      if (imported) refreshUnits()
    }
  }
  const exportCsv = async () => {
    setErr(""); setTransfer("Exporting…")
    try {
      const lines = ["code,category,description,unit,hours,source"]
      let lastCode = null
      while (true) {
        let query = supabase.from("labor_units").select("code,category,description,unit,hours,source").order("code").limit(LABOR_EXPORT_BATCH)
        if (lastCode !== null) query = query.gt("code", lastCode)
        const { data, error } = await query
        if (error) throw error
        if (!data?.length) break
        for (const u of data) lines.push([u.code, u.category, u.description, u.unit, u.hours, u.source].map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(","))
        lastCode = data[data.length - 1].code
        if (data.length < LABOR_EXPORT_BATCH) break
      }
      const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }))
      const a = document.createElement("a"); a.href = url; a.download = "empire-labor-units.csv"; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) { setErr(error.message) }
    finally { setTransfer("") }
  }
  const addUnit = async () => {
    const code = window.prompt("Code for the new labor unit (e.g. LTG-PENDANT):"); if (!code) return
    const { error } = await supabase.from("labor_units").insert({ code: code.trim().toUpperCase(), category: "General", description: "New labor unit", unit: "ea", hours: 1 })
    if (error) setErr(error.message); else refreshUnits()
  }
  if (!row) return <div style={{ color: MUTED, padding: 20 }}>{err || "Loading…"}</div>
  const set = (k) => (v) => setRow({ ...row, [k]: v })
  const shown = q.trim() === term ? units : []
  const pages = Math.max(1, Math.ceil(count / LABOR_PAGE_SIZE))
  return (
    <div style={{ maxWidth: 900 }}>
      <button style={{ ...s.btnGhost, marginBottom: 8 }} onClick={() => go("proposals")}><span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}><Icon name="back" size={15} /> All proposals</span></button>
      {err && <div style={s.alert("error")}>{err}</div>}
      {msg && <div style={s.alert("success")}>{msg}</div>}
      <fieldset disabled={!sup} style={{ border: 0, padding: 0, margin: 0 }}>
        <Section title="Pricing and terms" right={!sup && <span style={{ fontSize: 11, color: MUTED }}>Only Jacob can change these</span>}>
          <Row>
            <Field label="Labor rate ($/hr)" third><In type="number" value={row.labor_rate} onChange={set("labor_rate")} /></Field>
            <Field label="Home Depot markup %" third><In type="number" value={row.depot_markup} onChange={set("depot_markup")} /></Field>
            <Field label="Cost markup % (no HD price)" third><In type="number" value={row.cost_markup} onChange={set("cost_markup")} /></Field>
            <Field label="Valid for (days)" third><In type="number" value={row.valid_days} onChange={set("valid_days")} /></Field>
          </Row>
          <Field label="Payment terms (residential)"><textarea style={s.textarea} value={row.payment_terms} onChange={(e) => set("payment_terms")(e.target.value)} /></Field>
          <Field label="Payment terms (commercial)"><textarea style={s.textarea} value={row.payment_terms_commercial || ""} onChange={(e) => set("payment_terms_commercial")(e.target.value)} /></Field>
          <Field label="Warranty"><textarea style={s.textarea} value={row.warranty} onChange={(e) => set("warranty")(e.target.value)} /></Field>
          <Row>
            <Field label="People who can use Proposals (emails, comma separated)" half><In value={(row.users || []).join(", ")} onChange={(v) => set("users")(v.split(",").map((x) => x.trim()).filter(Boolean))} /></Field>
            <Field label="AI model" half><select style={s.input} value={row.ai_model} onChange={(e) => set("ai_model")(e.target.value)}><option value="claude-opus-5-5">Claude Opus 5.5 (best)</option><option value="claude-sonnet-5-5">Claude Sonnet 5.5 (about half the cost)</option></select></Field>
          </Row>
          {sup && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 18px" }} onClick={saveRow}>Save settings</button>}
        </Section>
      </fieldset>

      <LeadInbox user={user} row={row} setRow={setRow} setErr={setErr} setMsg={setMsg} />

      {sup && (
        <Section title="AI estimator (Anthropic API key)" right={st && <span style={s.badge(st.has_ai_key ? GD : WARN, st.has_ai_key ? GSOFT : WSOFT)}>{st.has_ai_key ? "Connected" : "Not connected"}</span>}>
          <ol style={{ fontSize: 13, lineHeight: 1.65, paddingLeft: 18, color: INK }}>
            <li>Go to <a href="https://console.anthropic.com" target="_blank" rel="noreferrer">console.anthropic.com</a> and sign up with admin@empireelectricnv.com.</li>
            <li>Billing → add a card and buy credits ($25 is plenty to start). Set a monthly spend limit under Limits.</li>
            <li>API keys → Create key → name it "Empire Hub" → copy it and paste it below.</li>
          </ol>
          <Row>
            <Field label="API key"><In type="password" value={key} onChange={setKey} placeholder={st?.has_ai_key ? "Saved (paste to replace)" : "sk-ant-…"} /></Field>
          </Row>
          <button style={s.btnSecondary} disabled={!key} onClick={async () => { const r = await callProposals({ action: "save_ai_key", key }); if (r.error) setErr(r.error); else { setKey(""); setMsg("API key saved."); callProposals({ action: "status" }).then(setSt) } }}>Save key</button>
        </Section>
      )}

      <Section title={`Labor units (${count == null ? "" : count.toLocaleString()})`} right={<div style={{ display: "flex", gap: 6 }}>
        <button style={{ ...s.btnGhost, fontSize: 12 }} disabled={!!transfer} onClick={exportCsv}>Export CSV</button>
        {sup && <label style={{ ...s.btnGhost, fontSize: 12, cursor: "pointer" }}>Import CSV<input type="file" accept=".csv,text/csv" style={{ display: "none" }} disabled={!!transfer} onChange={(e) => { const file = e.target.files[0]; e.target.value = ""; if (file) importCsv(file) }} /></label>}
        {sup && <button style={{ ...s.btnGhost, fontSize: 12 }} disabled={!!transfer} onClick={addUnit}>+ Add</button>}
      </div>}>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 10, lineHeight: 1.5 }}>Hours per unit at standard difficulty. Rows marked <b>starter</b> are starting estimates; adjust them to your crew. Import columns: code, category, description, unit, hours (matching codes are updated).</div>
        <input style={{ ...s.input, marginBottom: 10 }} placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }} aria-live="polite">
          <button style={s.btnGhost} disabled={loadingUnits || page === 0 || q.trim() !== term} onClick={() => setCatalog({ term, page: page - 1 })}>Previous</button>
          <span>{transfer || (loadingUnits || q.trim() !== term ? "Loading labor units…" : count === 0 ? "No matching labor units" : "Page " + (page + 1) + " of " + pages)}</span>
          <button style={s.btnGhost} disabled={loadingUnits || count == null || page + 1 >= pages || q.trim() !== term} onClick={() => setCatalog({ term, page: page + 1 })}>Next</button>
        </div>
        <div style={{ maxHeight: 520, overflow: "auto" }}>
          <table style={s.table}><thead><tr><th style={s.th}>Code</th><th style={s.th}>Description</th><th style={s.th}>Unit</th><th style={s.th}>Hours</th><th style={s.th}></th></tr></thead>
            <tbody>{shown.map((u) => (
              <tr key={u.id} style={{ opacity: u.active ? 1 : 0.5 }}>
                <td style={{ ...s.td, fontSize: 12, fontWeight: 700 }}>{u.code}<div style={{ fontWeight: 400, color: FAINT }}>{u.category}</div></td>
                <td style={s.td}><input disabled={!sup} style={{ ...s.input, padding: "5px 8px", fontSize: 12 }} value={u.description} onChange={(e) => setUnits(units.map((x) => x.id === u.id ? { ...x, description: e.target.value } : x))} onBlur={() => saveUnit(units.find((x) => x.id === u.id))} /></td>
                <td style={{ ...s.td, width: 80 }}><input disabled={!sup} style={{ ...s.input, padding: "5px 8px", fontSize: 12 }} value={u.unit} onChange={(e) => setUnits(units.map((x) => x.id === u.id ? { ...x, unit: e.target.value } : x))} onBlur={() => saveUnit(units.find((x) => x.id === u.id))} /></td>
                <td style={{ ...s.td, width: 80 }}><input disabled={!sup} type="number" step="0.05" style={{ ...s.input, padding: "5px 8px", fontSize: 12 }} value={u.hours} onChange={(e) => setUnits(units.map((x) => x.id === u.id ? { ...x, hours: e.target.value } : x))} onBlur={() => saveUnit(units.find((x) => x.id === u.id))} /></td>
                <td style={{ ...s.td, width: 90, fontSize: 11 }}>{u.source === "starter" && <span style={s.badge(WARN, WSOFT)}>starter</span>}{sup && <button style={{ ...s.btnGhost, fontSize: 11, padding: "2px 6px" }} onClick={async () => { const nu = { ...u, active: !u.active }; await saveUnit(nu); refreshUnits() }}>{u.active ? "Hide" : "Use"}</button>}</td>
              </tr>))}</tbody></table>
        </div>
      </Section>
    </div>
  )
}
