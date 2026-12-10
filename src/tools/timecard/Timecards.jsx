// ─── Timecards: two-week pay periods, three approvals ─────────────────────────
// 1. Employee signs after the period ends (hours are added up on the server from their shifts).
// 2. Manager approves (payroll_settings.manager_id; Jacob/Candace can cover).
// 3. Final approval by Jacob or Candace (payroll_settings.final_ids).
// Anyone approving can send a card back with a note; the employee signs again once it's fixed.
// Writes go only through timecard_sign / timecard_act (database rules check every step).
// Alerts: notify function, event timecard_stage (each step) and payroll_daily (reminders after the period ends).
import { useEffect, useMemo, useRef, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, PANEL, DANGER, WARN, SURFACE, INK_BG } from "../../theme.js"
import { fmtTime, durationHours } from "../../util.js"
import { Icon, Modal, SignaturePad, Avatar } from "../../ui.jsx"
import { SourceTag } from "./entrySource.jsx"

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const addD = (day, n) => { const d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return iso(d) }
const diffD = (a, b) => Math.round((new Date(a + "T12:00:00") - new Date(b + "T12:00:00")) / 864e5)
const today = () => iso(new Date())
const dayOf = (ts) => iso(new Date(ts))
const short = (day) => new Date(day + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" })
const wk = (day) => new Date(day + "T12:00:00").toLocaleDateString([], { weekday: "short", month: "numeric", day: "numeric" })
const perLabel = (start, end) => `${short(start)} to ${short(end)}`
const when = (ts) => (ts ? new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }) : "")
const h1 = (n) => `${Number(n || 0).toFixed(1)} hrs`

// Pay periods, newest first: [{ start, end, ended }]
function periods(set, count = 6) {
  const t = today(), n = Math.floor(diffD(t, set.period_anchor) / set.period_days)
  return Array.from({ length: count }, (_, i) => { const start = addD(set.period_anchor, (n - i) * set.period_days), end = addD(start, set.period_days - 1); return { start, end, ended: end < t } })
}

const STAGE = {
  manager: { label: "Waiting on manager", fg: WARN, bg: "#fdf3e3" },
  final: { label: "Waiting on final approval", fg: "#7c4dcc", bg: "#f1eafd" },
  approved: { label: "Approved", fg: GD, bg: GSOFT },
  returned: { label: "Sent back", fg: DANGER, bg: "#fdecea" },
}
const Badge = ({ stage }) => { const x = STAGE[stage] || STAGE.manager; return <span style={s.badge(x.fg, x.bg)}>{x.label}</span> }

// Three steps: signed → manager → final
function Steps({ c, compact }) {
  const steps = [
    { k: "Signed", done: !!c && c.stage !== "returned", who: c?.employee_name?.split(" ")[0], at: c?.submitted_at },
    { k: "Manager", done: !!c && (["final", "approved"].includes(c.stage)), who: c?.mgr_name?.split(" ")[0] || (c?.stage !== "manager" && c?.stage !== "returned" && !c?.mgr_name ? "skipped" : ""), at: c?.mgr_at },
    { k: "Final", done: c?.stage === "approved", who: c?.final_name?.split(" ")[0], at: c?.final_at },
  ]
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      {steps.map((x, i) => (
        <div key={x.k} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {i > 0 && <span style={{ width: compact ? 10 : 18, height: 2, background: x.done ? G : BORDER, borderRadius: 2 }} />}
          <span title={x.done ? `${x.k}${x.who ? ` · ${x.who}` : ""}${x.at ? ` · ${when(x.at)}` : ""}` : `${x.k}: waiting`} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 700, color: x.done ? GD : FAINT }}>
            <span style={{ width: 18, height: 18, borderRadius: 9, display: "inline-flex", alignItems: "center", justifyContent: "center", background: x.done ? G : "transparent", border: `2px solid ${x.done ? G : BORDER}`, color: "#fff", fontSize: 11 }}>{x.done ? "✓" : ""}</span>
            {!compact && <span>{x.k}{x.done && x.who ? <span style={{ color: MUTED, fontWeight: 600 }}> · {x.who}</span> : ""}</span>}
          </span>
        </div>
      ))}
    </div>
  )
}

export default function Timecards({ user }) {
  const [set, setSet] = useState(null); const [err, setErr] = useState("")
  const [tab, setTab] = useState(user.is_admin ? "approvals" : "mine")
  useEffect(() => { supabase.from("payroll_settings").select("*").eq("id", 1).maybeSingle().then(({ data, error }) => (error ? setErr(error.message) : setSet(data))) }, [])
  if (err) return <div style={s.alert("error")}>{err}</div>
  if (!set) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const approver = user.id === set.manager_id || (set.final_ids || []).includes(user.id)
  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Timecards</div><div style={s.pageSub}>Pay periods are two weeks, Sunday to Saturday. Sign yours once the period ends; then it goes to {approver ? "the manager and final approval" : "your manager, then final approval"}.</div></div>
        {user.is_admin && (
          <div style={{ display: "flex", background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 11, padding: 3 }}>
            {[["approvals", "Approvals"], ["mine", "My timecards"]].map(([k, l]) => <button key={k} onClick={() => setTab(k)} style={{ border: "none", borderRadius: 8, padding: "7px 14px", fontWeight: 700, fontSize: 13, background: tab === k ? INK_BG : "transparent", color: tab === k ? "#fff" : MUTED, cursor: "pointer" }}>{l}</button>)}
          </div>
        )}
      </div>
      {tab === "approvals" && user.is_admin ? <Approvals user={user} set={set} /> : <Mine user={user} set={set} />}
    </div>
  )
}

// ─── My timecards ──────────────────────────────────────────────────────────────
function Mine({ user, set }) {
  const list = useMemo(() => periods(set), [set])
  const [logs, setLogs] = useState(null); const [cards, setCards] = useState([]); const [sign, setSign] = useState(null); const [view, setView] = useState(null)
  const load = async () => {
    const from = list[list.length - 1].start
    const [{ data: l }, { data: c }] = await Promise.all([
      supabase.from("time_logs").select("id,job_name,clock_in,clock_out,entry_source,added_by_name,edited_by_name").eq("employee_id", user.id).gte("clock_in", addD(from, -1) + "T00:00:00").order("clock_in"),
      supabase.from("timecards").select("*").eq("employee_id", user.id).gte("week_start", from),
    ])
    setLogs(l || []); setCards(c || [])
  }
  useEffect(() => { load() }, [])
  if (!logs) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const rows = list.map((p) => {
    const mine = logs.filter((x) => { const d = dayOf(x.clock_in); return d >= p.start && d <= p.end })
    const done = mine.filter((x) => x.clock_out)
    return { ...p, entries: done, open: mine.some((x) => !x.clock_out), hours: done.reduce((a, x) => a + durationHours(x.clock_in, x.clock_out), 0), card: cards.find((c) => c.week_start === p.start) }
  }).filter((r, i) => i === 0 || r.entries.length || r.card)
  return (
    <div style={{ display: "grid", gap: 12 }}>
      {rows.map((r) => (
        <div key={r.start} style={{ ...s.card, marginBottom: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 16, color: INK }}>{perLabel(r.start, r.end)}{!r.ended && <span style={{ ...s.badge(MUTED, PANEL), marginLeft: 8 }}>Current</span>}</div>
              <div style={{ fontSize: 13, color: MUTED }}>{r.entries.length} shift{r.entries.length === 1 ? "" : "s"} · <span style={{ color: GD, fontWeight: 700 }}>{h1(r.card && r.card.stage !== "returned" ? r.card.total_hours : r.hours)}</span></div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {r.card && <Steps c={r.card} />}
              {r.card ? <button style={s.btnSecondary} onClick={() => setView(r.card)}>View</button>
                : !r.ended ? <span style={{ fontSize: 12.5, color: FAINT }}>Sign after {wk(r.end)}</span>
                : r.entries.length ? <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", display: "flex", alignItems: "center", gap: 6 }} onClick={() => setSign(r)}><Icon name="pen" size={14} color="#fff" /> Review &amp; sign</button> : <span style={{ fontSize: 12.5, color: FAINT }}>No hours</span>}
            </div>
          </div>
          {r.card?.stage === "returned" && (
            <div style={{ ...s.alert("error"), marginTop: 12, marginBottom: 0, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span><b>Sent back by {r.card.returned_by}:</b> {r.card.return_note}<br /><span style={{ fontSize: 12 }}>If a shift is wrong, ask the office to fix it in Time Logs, then sign again.</span></span>
              <button style={{ ...s.btnPrimary, width: "auto", padding: "8px 16px" }} onClick={() => setSign(r)}>Sign again</button>
            </div>
          )}
        </div>
      ))}
      {sign && <SignModal user={user} p={sign} onClose={() => setSign(null)} onSaved={() => { setSign(null); load() }} />}
      {view && <CardModal user={user} set={set} c={view} onClose={() => setView(null)} onDone={() => { setView(null); load() }} />}
    </div>
  )
}

function Entries({ entries }) {
  return (
    <div style={{ border: `1px solid ${BORDER}`, borderRadius: 10, overflow: "auto", maxHeight: 320, marginBottom: 14 }}>
      <table style={s.table}><thead><tr><th style={s.th}>Day</th><th style={s.th}>Job</th><th style={s.th}>In</th><th style={s.th}>Out</th><th style={{ ...s.th, textAlign: "right" }}>Hrs</th></tr></thead>
        <tbody>{entries.map((e, i) => { const a = e.clock_in || e.in, b = e.clock_out || e.out; return (
          <tr key={e.id || i}><td style={{ ...s.td, whiteSpace: "nowrap" }}>{wk(dayOf(a))}</td><td style={s.td}>{e.job_name || e.job}{(e.src || e.entry_source) && (e.src || e.entry_source) !== "clock" || e.edited || e.edited_by_name ? <div style={{ marginTop: 3 }}><SourceTag src={e.src || e.entry_source} by={e.by || e.added_by_name} edited={e.edited || e.edited_by_name} />{(e.by || e.added_by_name) && <span style={{ fontSize: 11, color: MUTED, marginLeft: 5 }}>by {e.by || e.added_by_name}</span>}</div> : null}</td><td style={{ ...s.td, fontSize: 12 }}>{fmtTime(a)}</td><td style={{ ...s.td, fontSize: 12 }}>{fmtTime(b)}</td><td style={{ ...s.td, textAlign: "right" }}>{Number(e.hrs ?? durationHours(a, b)).toFixed(2)}</td></tr>) })}</tbody>
      </table>
      {!entries.length && <div style={{ padding: 16, color: MUTED, fontSize: 13 }}>No shifts.</div>}
    </div>
  )
}

function SignModal({ user, p, onClose, onSaved }) {
  const ref = useRef(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState("")
  const submit = async () => {
    if (ref.current?.isEmpty()) return setErr("Please sign to certify your hours.")
    if (p.open) return setErr("You're still clocked in on a shift in this period. Clock out first.")
    setBusy(true); setErr("")
    const { error } = await supabase.rpc("timecard_sign", { p_start: p.start, p_signature: ref.current.toDataURL() })
    setBusy(false)
    if (error) return setErr(error.message)
    onSaved()
  }
  return (
    <Modal title={`Timecard · ${perLabel(p.start, p.end)}`} onClose={onClose} width={620}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <Entries entries={p.entries} />
      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 17, marginBottom: 14 }}><span>Total</span><span style={{ color: GD }}>{h1(p.hours)}</span></div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}><label style={s.label}>Your signature</label><button style={s.btnGhost} onClick={() => ref.current?.clear()}>Clear</button></div>
      <SignaturePad ref={ref} height={110} />
      <div style={{ fontSize: 12, color: MUTED, margin: "6px 0 16px" }}>By signing, you certify these hours are accurate. It then goes to your manager, then final approval.</div>
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={submit} disabled={busy}>{busy ? "Signing…" : "Sign timecard"}</button></div>
    </Modal>
  )
}

// One timecard: entries, signature, steps, and approve / send back when it's waiting on you.
function CardModal({ user, set, c, onClose, onDone }) {
  const [busy, setBusy] = useState(""); const [err, setErr] = useState(""); const [back, setBack] = useState(null)
  const mine = c.employee_id === user.id
  const canAct = !mine && ((c.stage === "manager" && (user.id === set.manager_id || (set.final_ids || []).includes(user.id))) || (c.stage === "final" && (set.final_ids || []).includes(user.id)))
  const covering = c.stage === "manager" && user.id !== set.manager_id
  const act = async (action, note = "") => {
    setBusy(action); setErr("")
    const { error } = await supabase.rpc("timecard_act", { p_id: c.id, p_action: action, p_note: note })
    setBusy("")
    if (error) return setErr(error.message)
    onDone()
  }
  return (
    <Modal title={`${mine ? "My timecard" : c.employee_name} · ${perLabel(c.week_start, c.period_end || addD(c.week_start, set.period_days - 1))}`} onClose={onClose} width={640}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}><Steps c={c} /><Badge stage={c.stage} /></div>
      {c.stage === "returned" && <div style={s.alert("error")}><b>Sent back by {c.returned_by}:</b> {c.return_note}</div>}
      <Entries entries={c.entries || []} />
      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 17, marginBottom: 12 }}><span>Total</span><span style={{ color: GD }}>{h1(c.total_hours)}</span></div>
      <div style={{ display: "flex", gap: 14, alignItems: "center", fontSize: 12.5, color: MUTED, marginBottom: 14, flexWrap: "wrap" }}>
        {c.signature && <img src={c.signature} alt="Signature" style={{ height: 44, background: "#fff", border: `1px solid ${BORDER}`, borderRadius: 8, padding: 2 }} />}
        <span>Signed {when(c.submitted_at)}{c.mgr_name ? ` · Manager: ${c.mgr_name} ${when(c.mgr_at)}` : ""}{c.final_name ? ` · Final: ${c.final_name} ${when(c.final_at)}` : ""}</span>
      </div>
      {canAct && back === null && (
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <button style={{ ...s.btnSecondary, color: DANGER }} onClick={() => setBack("")} disabled={!!busy}>Send back</button>
          <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={() => act("approve")} disabled={!!busy}>{busy === "approve" ? "Approving…" : c.stage === "manager" ? (covering ? "Approve for manager" : "Approve") : "Final approve"}</button>
        </div>
      )}
      {canAct && back !== null && (
        <div>
          <label style={s.label}>What needs fixing?</label>
          <textarea style={{ ...s.input, minHeight: 70 }} value={back} onChange={(e) => setBack(e.target.value)} placeholder="e.g. Tuesday is missing, or Friday's clock-out is wrong" />
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 10 }}>
            <button style={s.btnSecondary} onClick={() => setBack(null)}>Cancel</button>
            <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px", background: DANGER }} onClick={() => act("return", back)} disabled={!!busy || !back.trim()}>{busy ? "Sending…" : "Send back"}</button>
          </div>
        </div>
      )}
      {!canAct && <div style={{ display: "flex", justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={onClose}>Close</button></div>}
    </Modal>
  )
}

// ─── Approvals (admins) ────────────────────────────────────────────────────────
function Approvals({ user, set }) {
  const list = useMemo(() => periods(set, 8).filter((p) => p.ended), [set])
  const approver = user.id === set.manager_id || (set.final_ids || []).includes(user.id)
  const [who, setWho] = useState(""); const [per, setPer] = useState(list[0]?.start || ""); const [show, setShow] = useState(approver ? "mine" : "all")
  const [emps, setEmps] = useState([]); const [cards, setCards] = useState(null); const [logs, setLogs] = useState([]); const [view, setView] = useState(null)
  const load = async () => {
    const [{ data: e }, { data: c }] = await Promise.all([
      supabase.from("employees").select("id,name,role,photo_url,is_owner,active").eq("active", true).eq("is_owner", false).order("name"),
      supabase.from("timecards").select("*").order("week_start", { ascending: false }).limit(500),
    ])
    setEmps(e || []); setCards(c || [])
  }
  useEffect(() => { load() }, [])
  // Who has hours in the chosen period but hasn't signed
  useEffect(() => { if (!per) return; const end = addD(per, set.period_days - 1)
    supabase.from("time_logs").select("employee_id,clock_in,clock_out").gte("clock_in", addD(per, -1) + "T00:00:00").lte("clock_in", addD(end, 1) + "T23:59:59").not("clock_out", "is", null).then(({ data }) => setLogs((data || []).filter((l) => { const d = dayOf(l.clock_in); return d >= per && d <= end })))
  }, [per])
  if (!cards) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const waitingOnMe = (c) => c.employee_id !== user.id && ((c.stage === "manager" && (user.id === set.manager_id || (set.final_ids || []).includes(user.id))) || (c.stage === "final" && (set.final_ids || []).includes(user.id)))
  const mineCount = cards.filter(waitingOnMe).length
  const rows = cards.filter((c) => (!who || c.employee_id === who) && (show === "mine" ? waitingOnMe(c) : !per || c.week_start === per))
  const unsigned = show === "mine" ? [] : emps.filter((e) => (!who || e.id === who) && logs.some((l) => l.employee_id === e.id) && !cards.some((c) => c.employee_id === e.id && c.week_start === per && c.stage !== "returned"))
  const hoursFor = (id) => logs.filter((l) => l.employee_id === id).reduce((a, l) => a + durationHours(l.clock_in, l.clock_out), 0)
  const empOf = (id) => emps.find((e) => e.id === id)
  const sel = { ...s.input, width: "auto", padding: "8px 10px", fontSize: 13.5 }
  return (
    <div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        {approver && <div style={{ display: "flex", background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 11, padding: 3 }}>
          {[["mine", `Waiting on me${mineCount ? ` (${mineCount})` : ""}`], ["all", "By pay period"]].map(([k, l]) => <button key={k} onClick={() => setShow(k)} style={{ border: "none", borderRadius: 8, padding: "7px 12px", fontWeight: 700, fontSize: 13, background: show === k ? GSOFT : "transparent", color: show === k ? GD : MUTED, cursor: "pointer" }}>{l}</button>)}
        </div>}
        {show === "all" && <select style={sel} value={per} onChange={(e) => setPer(e.target.value)}>{list.map((p) => <option key={p.start} value={p.start}>{perLabel(p.start, p.end)}</option>)}</select>}
        <select style={sel} value={who} onChange={(e) => setWho(e.target.value)}><option value="">Everyone</option>{emps.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
      </div>
      <div style={{ ...s.card, padding: 0, overflow: "auto" }}>
        {rows.map((c) => { const e = empOf(c.employee_id); return (
          <div key={c.id} onClick={() => setView(c)} style={{ display: "flex", gap: 12, alignItems: "center", padding: "11px 14px", borderBottom: `1px solid ${BORDER}`, cursor: "pointer", flexWrap: "wrap", background: waitingOnMe(c) ? "#FFFBF3" : undefined }}>
            <Avatar name={c.employee_name} src={e?.photo_url} size={32} />
            <div style={{ minWidth: 150, flex: 1 }}><div style={{ fontWeight: 700, color: INK }}>{c.employee_name}</div><div style={{ fontSize: 12, color: MUTED }}>{perLabel(c.week_start, c.period_end || addD(c.week_start, set.period_days - 1))}</div></div>
            <b style={{ color: GD, width: 80, textAlign: "right" }}>{h1(c.total_hours)}</b>
            <Steps c={c} compact />
            <Badge stage={c.stage} />
            {waitingOnMe(c) && <span style={{ ...s.btnPrimary, width: "auto", padding: "6px 12px", fontSize: 12.5 }}>Review</span>}
          </div>) })}
        {unsigned.map((e) => (
          <div key={e.id} style={{ display: "flex", gap: 12, alignItems: "center", padding: "11px 14px", borderBottom: `1px solid ${BORDER}`, flexWrap: "wrap", opacity: 0.8 }}>
            <Avatar name={e.name} src={e.photo_url} size={32} />
            <div style={{ minWidth: 150, flex: 1 }}><div style={{ fontWeight: 700, color: INK }}>{e.name}</div><div style={{ fontSize: 12, color: MUTED }}>{perLabel(per, addD(per, set.period_days - 1))}</div></div>
            <b style={{ color: MUTED, width: 80, textAlign: "right" }}>{h1(hoursFor(e.id))}</b>
            <span style={s.badge(MUTED, PANEL)}>Not signed yet</span>
          </div>
        ))}
        {!rows.length && !unsigned.length && <div style={{ padding: 30, textAlign: "center", color: MUTED }}>{show === "mine" ? "Nothing waiting on you." : "No timecards for this pay period yet."}</div>}
      </div>
      {view && <CardModal user={user} set={set} c={view} onClose={() => setView(null)} onDone={() => { setView(null); load() }} />}
    </div>
  )
}
