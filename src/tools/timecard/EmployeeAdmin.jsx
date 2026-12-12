// ─── Admin-only employee info: pay, review schedule, private notes, record log ──
// Tables employee_private and employee_records (supabase/employee-private.sql): admins only, the employee
// can't read them. Pay changes add a "Pay change" record by themselves (database trigger).
import { useEffect, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, PANEL, DANGER, WARN } from "../../theme.js"
import { Icon } from "../../ui.jsx"

export const RECORD_KINDS = {
  note: { label: "Note", fg: MUTED, bg: "#eef0f2" },
  coaching: { label: "Coaching", fg: "#1d4ed8", bg: "#e8effd" },
  praise: { label: "Praise", fg: GD, bg: GSOFT },
  verbal_warning: { label: "Verbal warning", fg: WARN, bg: "#fdf3e3" },
  written_warning: { label: "Written warning", fg: DANGER, bg: "#fdecea" },
  review: { label: "Review", fg: "#7c4dcc", bg: "#f1eafd" },
  pay_change: { label: "Pay change", fg: GD, bg: GSOFT },
  other: { label: "Other", fg: MUTED, bg: "#eef0f2" },
}
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const addMonths = (iso, n) => { if (!iso || !n) return ""; const d = new Date(iso + "T12:00:00"); d.setMonth(d.getMonth() + Number(n)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const nice = (iso) => (iso ? new Date(iso + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "")
export const reviewDue = (p) => { if (!p?.next_review) return null; const days = Math.round((new Date(p.next_review + "T12:00:00") - new Date(todayIso() + "T12:00:00")) / 864e5); return days <= 14 ? days : null }

export default function EmployeeAdmin({ emp, me }) {
  const [p, setP] = useState(null); const [recs, setRecs] = useState([]); const [msg, setMsg] = useState(null); const [busy, setBusy] = useState(false)
  const [add, setAdd] = useState(null); const [filter, setFilter] = useState("")
  const load = async () => {
    const [{ data: pr }, { data: rs }] = await Promise.all([
      supabase.from("employee_private").select("*").eq("employee_id", emp.id).maybeSingle(),
      supabase.from("employee_records").select("*").eq("employee_id", emp.id).order("happened_on", { ascending: false }).order("created_at", { ascending: false }),
    ])
    setP(pr || { employee_id: emp.id, pay_rate: "", pay_type: "hourly", pay_effective: "", review_every_months: "", last_review: "", next_review: "", notes: "" })
    setRecs(rs || [])
  }
  useEffect(() => { load() }, [emp.id])
  if (!p) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const set = (k, v) => setP((x) => ({ ...x, [k]: v }))
  const save = async () => {
    setBusy(true); setMsg(null)
    const row = { employee_id: emp.id, pay_rate: p.pay_rate === "" || p.pay_rate == null ? null : Number(p.pay_rate), pay_type: p.pay_type || "hourly", pay_effective: p.pay_effective || null,
      review_every_months: p.review_every_months ? Number(p.review_every_months) : null, last_review: p.last_review || null,
      next_review: p.next_review || (p.last_review && p.review_every_months ? addMonths(p.last_review, p.review_every_months) : null), notes: p.notes || "" }
    const { error } = await supabase.from("employee_private").upsert(row)
    setBusy(false)
    if (error) return setMsg({ type: "error", text: error.message })
    setMsg({ type: "success", text: "Saved." }); load()
  }
  const addRecord = async () => {
    if (!add.title.trim() && !add.body.trim()) return setMsg({ type: "error", text: "Add a title or some details." })
    setBusy(true); setMsg(null)
    const { error } = await supabase.from("employee_records").insert({ employee_id: emp.id, kind: add.kind, happened_on: add.happened_on || todayIso(), title: add.title.trim(), body: add.body.trim(), follow_up: add.follow_up || null, created_by: me.id, created_by_name: me.name })
    // Logging a review moves the review schedule forward.
    if (!error && add.kind === "review") {
      const next = p.review_every_months ? addMonths(add.happened_on || todayIso(), p.review_every_months) : null
      await supabase.from("employee_private").upsert({ employee_id: emp.id, pay_type: p.pay_type || "hourly", notes: p.notes || "", pay_rate: p.pay_rate === "" ? null : p.pay_rate, review_every_months: p.review_every_months || null, last_review: add.happened_on || todayIso(), next_review: next })
    }
    setBusy(false)
    if (error) return setMsg({ type: "error", text: error.message })
    setAdd(null); load()
  }
  const del = async (r) => { if (!window.confirm(`Delete this ${RECORD_KINDS[r.kind]?.label.toLowerCase() || "record"}? This can't be undone.`)) return; await supabase.from("employee_records").delete().eq("id", r.id); load() }
  const L = ({ children }) => <label style={s.label}>{children}</label>
  const due = reviewDue(p)
  const shown = recs.filter((r) => !filter || r.kind === filter)
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, background: "#f1eafd", color: "#5b3aa8", borderRadius: 10, padding: "8px 12px", fontSize: 12.5, fontWeight: 700, marginBottom: 14 }}><Icon name="lock" size={14} color="#5b3aa8" /> Only admins can see this tab. {emp.name.split(" ")[0]} can't see any of it.</div>
      {msg && <div style={s.alert(msg.type)}>{msg.text}</div>}

      <div style={{ fontWeight: 800, color: INK, marginBottom: 8 }}>Pay</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 12, marginBottom: 16 }}>
        <div><L>{p.pay_type === "salary" ? "Salary ($/yr)" : "Rate ($/hr)"}</L><input type="number" step="0.01" style={s.input} value={p.pay_rate ?? ""} onChange={(e) => set("pay_rate", e.target.value)} placeholder="0.00" /></div>
        <div><L>Type</L><select style={s.input} value={p.pay_type || "hourly"} onChange={(e) => set("pay_type", e.target.value)}><option value="hourly">Hourly</option><option value="salary">Salary</option></select></div>
        <div><L>Effective</L><input type="date" style={s.input} value={p.pay_effective || ""} onChange={(e) => set("pay_effective", e.target.value)} /></div>
      </div>

      <div style={{ fontWeight: 800, color: INK, marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>Reviews {due !== null && <span style={s.badge(due < 0 ? DANGER : WARN, due < 0 ? "#fdecea" : "#fdf3e3")}>{due < 0 ? `Overdue ${-due} day${due === -1 ? "" : "s"}` : due === 0 ? "Due today" : `Due in ${due} day${due === 1 ? "" : "s"}`}</span>}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 12, marginBottom: 6 }}>
        <div><L>Every</L><select style={s.input} value={p.review_every_months || ""} onChange={(e) => { set("review_every_months", e.target.value); if (p.last_review && e.target.value) set("next_review", addMonths(p.last_review, e.target.value)) }}>
          <option value="">Not scheduled</option>{[1, 3, 6, 12].map((m) => <option key={m} value={m}>{m === 12 ? "Year" : `${m} month${m > 1 ? "s" : ""}`}</option>)}</select></div>
        <div><L>Last review</L><input type="date" style={s.input} value={p.last_review || ""} onChange={(e) => { set("last_review", e.target.value); if (p.review_every_months) set("next_review", addMonths(e.target.value, p.review_every_months)) }} /></div>
        <div><L>Next review</L><input type="date" style={s.input} value={p.next_review || ""} onChange={(e) => set("next_review", e.target.value)} /></div>
      </div>
      <div style={{ fontSize: 12, color: FAINT, marginBottom: 16 }}>Logging a Review below moves the schedule forward automatically.</div>

      <div style={{ ...s.field }}><L>Private notes</L><textarea style={{ ...s.textarea, minHeight: 80 }} value={p.notes || ""} onChange={(e) => set("notes", e.target.value)} placeholder="Anything the office should know: strengths, goals, things to watch…" /></div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 20 }}><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={save} disabled={busy}>{busy ? "Saving…" : "Save pay, reviews and notes"}</button></div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8, paddingTop: 14, borderTop: `1px solid ${BORDER}` }}>
        <div style={{ fontWeight: 800, color: INK }}>Record log <span style={{ color: FAINT, fontWeight: 600, fontSize: 13 }}>{recs.length}</span></div>
        <div style={{ display: "flex", gap: 8 }}>
          <select style={{ ...s.input, width: "auto", padding: "6px 8px", fontSize: 13 }} value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All kinds</option>{Object.entries(RECORD_KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          {!add && <button style={{ ...s.btnSecondary, display: "flex", gap: 6, alignItems: "center" }} onClick={() => setAdd({ kind: "coaching", happened_on: todayIso(), title: "", body: "", follow_up: "" })}><Icon name="plus" size={14} /> Add</button>}
        </div>
      </div>
      {add && (
        <div style={{ background: PANEL, borderRadius: 12, padding: 12, marginBottom: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 10, marginBottom: 10 }}>
            <div><L>Kind</L><select style={s.input} value={add.kind} onChange={(e) => setAdd({ ...add, kind: e.target.value })}>{Object.entries(RECORD_KINDS).filter(([k]) => k !== "pay_change").map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
            <div><L>Date</L><input type="date" style={s.input} value={add.happened_on} onChange={(e) => setAdd({ ...add, happened_on: e.target.value })} /></div>
            <div><L>Follow up (optional)</L><input type="date" style={s.input} value={add.follow_up} onChange={(e) => setAdd({ ...add, follow_up: e.target.value })} /></div>
          </div>
          <div style={{ marginBottom: 10 }}><L>Title</L><input style={s.input} value={add.title} onChange={(e) => setAdd({ ...add, title: e.target.value })} placeholder="e.g. Late to site twice this week" /></div>
          <div style={{ marginBottom: 10 }}><L>Details</L><textarea style={{ ...s.textarea, minHeight: 70 }} value={add.body} onChange={(e) => setAdd({ ...add, body: e.target.value })} placeholder="What happened, what was said, what was agreed" /></div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={() => setAdd(null)}>Cancel</button><button style={{ ...s.btnPrimary, width: "auto", padding: "8px 18px" }} onClick={addRecord} disabled={busy}>Add to log</button></div>
        </div>
      )}
      {shown.map((r) => { const k = RECORD_KINDS[r.kind] || RECORD_KINDS.other; return (
        <div key={r.id} style={{ display: "flex", gap: 10, padding: "10px 0", borderTop: `1px solid ${BORDER}` }}>
          <div style={{ width: 92, flexShrink: 0, fontSize: 12.5, color: MUTED }}>{nice(r.happened_on)}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span style={s.badge(k.fg, k.bg)}>{k.label}</span><b style={{ color: INK, fontSize: 14 }}>{r.title}</b></div>
            {r.body && <div style={{ fontSize: 13.5, color: TEXT, marginTop: 4, whiteSpace: "pre-wrap" }}>{r.body}</div>}
            <div style={{ fontSize: 11.5, color: FAINT, marginTop: 3 }}>{r.created_by_name}{r.follow_up ? ` · Follow up ${nice(r.follow_up)}` : ""}</div>
          </div>
          {(me.is_super || r.created_by === me.id) && <button style={{ ...s.btnGhost, padding: 4, color: DANGER, alignSelf: "flex-start" }} title="Delete" onClick={() => del(r)}><Icon name="trash" size={14} /></button>}
        </div>) })}
      {!shown.length && !add && <div style={{ color: MUTED, fontSize: 13.5, padding: "8px 0" }}>Nothing logged yet. Coachings, warnings, praise and reviews go here with a date, so there's a record.</div>}
    </div>
  )
}
