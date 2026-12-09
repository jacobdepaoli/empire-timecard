// ─── Hours log: every clocked shift as a running total, with milestones and an export ─────────
// #/training/hours            my hours (admins: everyone's totals, then pick a person)
// #/training/hours/<emp id>   one person (admins)
// Field hours come from time_logs (completed shifts). "What they did" pulls the shift's notes, T&M
// sheets that person wrote that day on that job, and job updates they posted that day on that job.
// hours_credits holds hours from before the hub (other employers, classroom), added by admins.
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, PANEL, DANGER, WARN, WSOFT, SURFACE } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"
import { go } from "../../router.js"
import { COMPANY } from "../../brand.js"
import QboImport from "./QboImport.jsx"

const GOAL = 8000                       // field hours shown as the long-run target
const MILESTONES = [100, 250, 500, 1000, 2000, 4000, 6000, 8000]
const LONG = 16                          // shifts longer than this get flagged for a check
const hrs = (a, b) => Math.max(0, (new Date(b) - new Date(a)) / 36e5)
const n1 = (x) => (Math.round(x * 10) / 10).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const n0 = (x) => Math.floor(x).toLocaleString()
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const dayLabel = (d) => new Date(d + "T12:00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" })
const tm = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
const tmx = (x, k) => (x.imported ? "" : tm(x[k]))   // imported days have hours but no clock times
const esc = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

// QuickBooks service names: keep the useful last part ("Labor Rate:Apprentice Labor Hours" -> "Apprentice Labor Hours")
// and drop generic ones that say nothing about the work.
const cleanService = (v) => { const t = String(v || "").split(":").pop().trim(); return /^(hours?|labor|labor rate|apprentice labor hours|journeyman labor hours|labor hours)$/i.test(t) ? "" : t }

// Supabase returns at most 1000 rows per request, so page through.
async function all(build) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) return out
  }
}

async function loadPerson(emp) {
  const [logs, sheets, updates, credits, imports] = await Promise.all([
    all(() => supabase.from("time_logs").select("id,job_id,job_name,customer_name,site_address,clock_in,clock_out,notes,is_service").eq("employee_id", emp.id).order("clock_in")),
    all(() => supabase.from("tm_sheets").select("id,job_id,job_name,work_date,description,work_performed,tm_number").eq("employee_id", emp.id)).catch(() => []),
    all(() => supabase.from("job_updates").select("id,job_id,body,created_at").eq("author_id", emp.id)).catch(() => []),
    supabase.from("hours_credits").select("*").eq("employee_id", emp.id).order("date_from").then((r) => r.data || []),
    all(() => supabase.from("hours_imports").select("*").eq("employee_id", emp.id).order("work_date")).catch(() => []),
  ])
  // Attach what they did to each shift: same job, same local day.
  const key = (job, day) => `${job || ""}|${day}`
  const work = {}
  const add = (k, t) => { t = String(t || "").replace(/\s+/g, " ").trim(); if (t && !(work[k] ||= []).includes(t)) work[k].push(t) }
  for (const t of sheets) add(key(t.job_id, t.work_date), [t.work_performed, t.description].filter(Boolean).join(". "))
  for (const u of updates) add(key(u.job_id, localDay(u.created_at)), u.body)
  const shifts = logs.filter((l) => l.clock_out).map((l) => {
    const day = localDay(l.clock_in), h = hrs(l.clock_in, l.clock_out)
    return { ...l, day, hours: h, long: h > LONG, did: [l.notes, ...(work[key(l.job_id, day)] || [])].map((x) => String(x || "").trim()).filter(Boolean) }
  })
  // QuickBooks history: one row per day entry, shown in the log like a shift without clock times.
  const imported = imports.map((x) => ({ id: x.id, imported: true, batch_id: x.batch_id, file_name: x.file_name, day: x.work_date, clock_in: `${x.work_date}T12:00:00`, clock_out: `${x.work_date}T12:00:00`, hours: Number(x.hours), long: false, job_name: x.job_name || x.customer_name || "Imported", customer_name: x.job_name ? x.customer_name : "", site_address: "", is_service: false, did: [cleanService(x.service), x.memo].map((t) => String(t || "").trim()).filter(Boolean) }))
  const all2 = [...shifts, ...imported].sort((a, b) => (a.day === b.day ? (a.clock_in < b.clock_in ? -1 : 1) : a.day < b.day ? -1 : 1)).reverse()
  const open = logs.find((l) => !l.clock_out) || null
  const batches = Object.values(imports.reduce((a, x) => { const b = (a[x.batch_id] ||= { id: x.batch_id, file: x.file_name, hours: 0, n: 0, from: x.work_date, to: x.work_date, at: x.created_at }); b.hours += Number(x.hours); b.n++; if (x.work_date < b.from) b.from = x.work_date; if (x.work_date > b.to) b.to = x.work_date; return a }, {}))
  return { shifts: all2, open, credits, batches }
}

function summarize({ shifts, credits }) {
  const clocked = shifts.filter((x) => !x.imported).reduce((a, x) => a + x.hours, 0)
  const imported = shifts.filter((x) => x.imported).reduce((a, x) => a + x.hours, 0)
  const prior = credits.filter((c) => c.kind === "field").reduce((a, c) => a + Number(c.hours), 0)
  const classroom = credits.filter((c) => c.kind === "classroom").reduce((a, c) => a + Number(c.hours), 0)
  const now = new Date(), y = String(now.getFullYear()), d30 = Date.now() - 30 * 864e5
  const byJob = {}
  for (const x of shifts) { const j = (byJob[x.job_name || "Unassigned"] ||= { job: x.job_name || "Unassigned", customer: x.customer_name || "", hours: 0, days: new Set(), first: x.day, last: x.day, service: x.is_service }); j.hours += x.hours; j.days.add(x.day); if (x.day < j.first) j.first = x.day; if (x.day > j.last) j.last = x.day }
  return {
    clocked, imported, prior, classroom, field: clocked + imported + prior,
    year: shifts.filter((x) => x.day.startsWith(y)).reduce((a, x) => a + x.hours, 0),
    last30: shifts.filter((x) => new Date(x.clock_in) >= d30).reduce((a, x) => a + x.hours, 0),
    days: new Set(shifts.map((x) => x.day)).size,
    jobs: Object.values(byJob).sort((a, b) => b.hours - a.hours),
    first: shifts.length ? shifts[shifts.length - 1].day : null,
    long: shifts.filter((x) => x.long),
  }
}

export default function Hours({ user, empId }) {
  if (user.is_admin && !empId) return <Everyone user={user} />
  return <Person user={user} empId={user.is_admin ? empId : user.id} />
}

// ─── Admins: everyone's running totals ─────────────────────────────────────────
function Everyone({ user }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState(""); const [imp, setImp] = useState(false); const [emps, setEmps] = useState([]); const [tick, setTick] = useState(0)
  useEffect(() => { (async () => {
    try {
      const [{ data: emps }, logs, { data: credits }] = await Promise.all([
        supabase.from("employees").select("id,name,role,photo_url,is_admin").eq("active", true).order("name"),
        all(() => supabase.from("time_logs").select("employee_id,clock_in,clock_out").not("clock_out", "is", null)),
        supabase.from("hours_credits").select("employee_id,kind,hours"),
      ])
      const imps = await all(() => supabase.from("hours_imports").select("employee_id,work_date,hours")).catch(() => [])
      setEmps(emps || [])
      const d30 = Date.now() - 30 * 864e5
      setRows((emps || []).map((e) => {
        const mine = logs.filter((l) => l.employee_id === e.id)
        const clocked = mine.reduce((a, l) => a + hrs(l.clock_in, l.clock_out), 0)
        const prior = (credits || []).filter((c) => c.employee_id === e.id && c.kind === "field").reduce((a, c) => a + Number(c.hours), 0)
        const im = imps.filter((x) => x.employee_id === e.id)
        const imported = im.reduce((a, x) => a + Number(x.hours), 0)
        return { e, field: clocked + imported + prior, last30: mine.filter((l) => new Date(l.clock_in) >= d30).reduce((a, l) => a + hrs(l.clock_in, l.clock_out), 0) + im.filter((x) => new Date(x.work_date + "T12:00:00") >= d30).reduce((a, x) => a + Number(x.hours), 0), long: mine.filter((l) => hrs(l.clock_in, l.clock_out) > LONG).length }
      }).sort((a, b) => b.field - a.field))
    } catch (x) { setErr(x.message) }
  })() }, [tick])
  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Hours log</div><div style={s.pageSub}>Running field hours for everyone, from every clocked shift plus hours imported from QuickBooks and any prior hours you've added. Click a person for their log and export.</div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={{ ...s.btnSecondary, display: "flex", gap: 6, alignItems: "center" }} onClick={() => setImp(true)}><Icon name="upload" size={14} /> Import from QuickBooks</button>
          <button style={s.btnSecondary} onClick={() => go(`training/hours/${user.id}`)}>My hours</button>
        </div>
      </div>
      {imp && <QboImport user={user} emps={emps} onClose={() => setImp(false)} onDone={() => { setImp(false); setRows(null); setTick((t) => t + 1) }} />}
      {err && <div style={s.alert("error")}>{err}</div>}
      {!rows ? <div style={{ color: MUTED }}>Adding up hours…</div> : (
        <div style={{ ...s.card, padding: 0, overflow: "auto" }}>
          {rows.map(({ e, field, last30, long }) => (
            <div key={e.id} onClick={() => go(`training/hours/${e.id}`)} style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 14px", borderBottom: `1px solid ${BORDER}`, cursor: "pointer" }}>
              <Avatar name={e.name} src={e.photo_url} size={34} />
              <div style={{ width: 190, minWidth: 0 }}><div style={{ fontWeight: 700, color: INK, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.name}</div><div style={{ fontSize: 11.5, color: FAINT, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.role}</div></div>
              <div style={{ flex: 1, minWidth: 80 }}><div style={{ height: 8, background: PANEL, borderRadius: 99, overflow: "hidden" }}><div style={{ width: `${Math.min(100, (100 * field) / GOAL)}%`, height: "100%", background: G }} /></div></div>
              <div style={{ textAlign: "right", width: 120 }}><div style={{ fontWeight: 800, color: INK }}>{n1(field)} hrs</div><div style={{ fontSize: 11.5, color: MUTED }}>{n1(last30)} last 30 days</div></div>
              {long > 0 && <span title={`${long} shift(s) over ${LONG} hours, likely a missed clock-out`} style={{ ...s.badge(WARN, WSOFT) }}>{long} to check</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── One person ────────────────────────────────────────────────────────────────
function Person({ user, empId }) {
  const [emp, setEmp] = useState(null); const [d, setD] = useState(null); const [err, setErr] = useState(""); const [credit, setCredit] = useState(null); const [show, setShow] = useState(60); const [imp, setImp] = useState(false)
  const load = async () => {
    try {
      const { data: e } = await supabase.from("employees").select("id,name,role,photo_url").eq("id", empId).maybeSingle()
      if (!e) return setErr("Couldn't find that person.")
      setEmp(e); setD(await loadPerson(e))
    } catch (x) { setErr(x.message) }
  }
  useEffect(() => { setD(null); load() }, [empId])
  const sum = useMemo(() => (d ? summarize(d) : null), [d])
  if (err) return <div style={s.alert("error")}>{err}</div>
  if (!d || !emp) return <div style={{ color: MUTED, padding: 20 }}>Adding up hours…</div>
  const me = emp.id === user.id
  const reached = MILESTONES.filter((m) => sum.field >= m), nextM = MILESTONES.find((m) => sum.field < m)
  const prevM = reached[reached.length - 1] || 0
  const delCredit = async (c) => { if (!window.confirm(`Remove ${n1(Number(c.hours))} hrs "${c.label}"?`)) return; await supabase.from("hours_credits").delete().eq("id", c.id); load() }
  return (
    <div>
      <div style={{ display: "flex", gap: 6, fontSize: 13, color: MUTED, marginBottom: 10 }}>
        <button style={{ ...s.btnGhost, padding: 0, fontSize: 13, color: GD, fontWeight: 700 }} onClick={() => go("training")}>Training</button><span style={{ color: FAINT }}>/</span>
        {user.is_admin ? <><button style={{ ...s.btnGhost, padding: 0, fontSize: 13, color: GD, fontWeight: 700 }} onClick={() => go("training/hours")}>Hours log</button><span style={{ color: FAINT }}>/</span><span>{emp.name}</span></> : <span>My hours</span>}
      </div>
      <div style={s.pageHeader}>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}><Avatar name={emp.name} src={emp.photo_url} size={48} /><div><div style={s.pageTitle}>{me ? "My hours" : emp.name}</div><div style={s.pageSub}>{emp.role}{sum.first ? ` · logging since ${dayLabel(sum.first)}` : ""}</div></div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {user.is_admin && <button style={{ ...s.btnSecondary, display: "flex", gap: 6, alignItems: "center" }} onClick={() => setImp(true)}><Icon name="upload" size={14} /> Import from QuickBooks</button>}
          {user.is_admin && <button style={s.btnSecondary} onClick={() => setCredit({})}>+ Prior hours</button>}
          <button style={s.btnSecondary} onClick={() => exportCsv(emp, d, sum)}><Icon name="download" size={14} /> CSV</button>
          <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 16px", display: "flex", gap: 6, alignItems: "center" }} onClick={() => printLog(emp, d, sum)}><Icon name="printer" size={15} color="#fff" /> Hours report</button>
        </div>
      </div>

      {/* The achievement card */}
      <div style={{ ...s.card, background: "linear-gradient(135deg, #1C1B17 0%, #2A2A2A 100%)", color: "#fff", border: "none", padding: 22 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div>
            <div style={{ fontSize: 12, letterSpacing: 1.5, textTransform: "uppercase", color: "#8E8F89", fontWeight: 700 }}>Total field hours</div>
            <div style={{ fontSize: "clamp(44px, 8vw, 64px)", fontWeight: 900, lineHeight: 1, color: "#6CC36C", fontVariantNumeric: "tabular-nums" }}>{n0(sum.field)}</div>
            <div style={{ fontSize: 13, color: "#D9DAD5", marginTop: 6 }}>{n1(sum.clocked)} clocked in the hub{sum.imported ? ` + ${n1(sum.imported)} from QuickBooks` : ""}{sum.prior ? ` + ${n1(sum.prior)} prior` : ""}{sum.classroom ? ` · ${n1(sum.classroom)} classroom` : ""}</div>
          </div>
          <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
            {[["This year", n1(sum.year)], ["Last 30 days", n1(sum.last30)], ["Days worked", sum.days.toLocaleString()], ["Jobs", sum.jobs.length]].map(([k, v]) => <div key={k}><div style={{ fontSize: 22, fontWeight: 800 }}>{v}</div><div style={{ fontSize: 11.5, color: "#8E8F89" }}>{k}</div></div>)}
          </div>
        </div>
        <div style={{ marginTop: 18 }}>
          <div style={{ height: 10, background: "rgba(255,255,255,.1)", borderRadius: 99, overflow: "hidden" }}><div style={{ width: `${Math.min(100, (100 * sum.field) / GOAL)}%`, height: "100%", background: "linear-gradient(90deg,#4AA04A,#6CC36C)", borderRadius: 99 }} /></div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#8E8F89", marginTop: 6 }}>
            <span>{nextM ? `${n0(nextM - sum.field)} hrs to the ${nextM.toLocaleString()}-hour mark` : "8,000+ hours. Journeyman territory."}</span><span>{Math.min(100, Math.round((100 * sum.field) / GOAL))}% of {GOAL.toLocaleString()}</span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
          {MILESTONES.map((m) => { const got = sum.field >= m, isNext = m === nextM; return (
            <div key={m} title={got ? "Reached" : isNext ? `${n0(m - sum.field)} hrs to go` : ""} style={{ padding: "6px 11px", borderRadius: 99, fontSize: 12.5, fontWeight: 800, border: `1px solid ${got ? "#4AA04A" : "rgba(255,255,255,.15)"}`, background: got ? "rgba(74,160,74,.22)" : "transparent", color: got ? "#9BE09B" : isNext ? "#D9DAD5" : "#6b6c66", position: "relative", overflow: "hidden" }}>
              {isNext && <span style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${(100 * (sum.field - prevM)) / (m - prevM)}%`, background: "rgba(74,160,74,.18)" }} />}
              <span style={{ position: "relative" }}>{got ? "★ " : ""}{m.toLocaleString()}</span>
            </div>) })}
        </div>
      </div>

      {d.open && <div style={s.alert("success")}>On the clock now at {d.open.job_name} since {tm(d.open.clock_in)}. It's added once they clock out.</div>}
      {user.is_admin && sum.long.length > 0 && <div style={s.alert("warning")}>{sum.long.length} shift{sum.long.length > 1 ? "s are" : " is"} over {LONG} hours ({sum.long.slice(0, 3).map((x) => `${dayLabel(x.day)} ${n1(x.hours)} hrs`).join(", ")}{sum.long.length > 3 ? "…" : ""}). Probably a missed clock-out; fix it in TimeCard so the log holds up.</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 14 }}>
        <div style={s.card}>
          <div style={{ fontWeight: 800, color: INK, marginBottom: 8 }}>By job</div>
          {!sum.jobs.length && <div style={{ color: MUTED, fontSize: 14 }}>No completed shifts yet.</div>}
          {sum.jobs.slice(0, 12).map((j) => <div key={j.job} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", borderTop: `1px solid ${BORDER}`, fontSize: 14 }}><span style={{ minWidth: 0 }}><b style={{ color: INK }}>{j.job}</b>{j.customer && <span style={{ color: FAINT }}> · {j.customer}</span>}<div style={{ fontSize: 12, color: MUTED }}>{j.days.size} days · {dayLabel(j.first)}{j.first !== j.last ? ` to ${dayLabel(j.last)}` : ""}</div></span><b style={{ color: GD, whiteSpace: "nowrap" }}>{n1(j.hours)}</b></div>)}
          {sum.jobs.length > 12 && <div style={{ fontSize: 12, color: FAINT, paddingTop: 6 }}>+{sum.jobs.length - 12} more in the report</div>}
        </div>
        <div style={s.card}>
          <div style={{ fontWeight: 800, color: INK, marginBottom: 8 }}>Prior and classroom hours</div>
          {!d.credits.length && <div style={{ color: MUTED, fontSize: 14 }}>{user.is_admin ? "Hours from before the hub (other contractors, ATW, school) can be added here so the total is complete." : "None added. If you have hours from a previous employer or school, ask an admin to add them."}</div>}
          {d.credits.map((c) => <div key={c.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", borderTop: `1px solid ${BORDER}`, fontSize: 14 }}>
            <span><b style={{ color: INK }}>{c.label || (c.kind === "classroom" ? "Classroom" : "Prior field hours")}</b> <span style={s.badge(c.kind === "classroom" ? MUTED : GD, c.kind === "classroom" ? undefined : GSOFT)}>{c.kind}</span><div style={{ fontSize: 12, color: MUTED }}>{[c.date_from && dayLabel(c.date_from), c.date_to && dayLabel(c.date_to)].filter(Boolean).join(" to ")}{c.note ? ` · ${c.note}` : ""}</div></span>
            <span style={{ display: "flex", gap: 4, alignItems: "flex-start" }}><b style={{ color: GD }}>{n1(Number(c.hours))}</b>{user.is_admin && <><button style={{ ...s.btnGhost, padding: 2 }} onClick={() => setCredit(c)}><Icon name="edit" size={13} /></button><button style={{ ...s.btnGhost, padding: 2, color: DANGER }} onClick={() => delCredit(c)}><Icon name="trash" size={13} /></button></>}</span>
          </div>)}
        </div>
      </div>

      <div style={s.card}>
        <div style={{ fontWeight: 800, color: INK, marginBottom: 4 }}>Shift log</div>
        <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 8 }}>Every clocked shift and imported QuickBooks day, newest first. "What was done" comes from shift notes, T&M sheets and job updates posted that day, or the QuickBooks memo.</div>
        {d.shifts.slice(0, show).map((x) => (
          <div key={x.id} style={{ display: "flex", gap: 12, padding: "9px 0", borderTop: `1px solid ${BORDER}` }}>
            <div style={{ width: 118, flexShrink: 0, fontSize: 13 }}><b style={{ color: INK }}>{dayLabel(x.day).replace(/, \d{4}$/, "")}</b><div style={{ color: FAINT, fontSize: 12 }}>{x.imported ? <span title={x.file_name}>From QuickBooks</span> : `${tm(x.clock_in)} to ${tm(x.clock_out)}`}</div></div>
            <div style={{ flex: 1, minWidth: 0, fontSize: 13.5 }}><b style={{ color: INK }}>{x.job_name}</b>{x.customer_name && <span style={{ color: FAINT }}> · {x.customer_name}</span>}
              {x.did.length > 0 ? <div style={{ color: TEXT, marginTop: 2, overflowWrap: "anywhere" }}>{x.did.join(" · ")}</div> : null}</div>
            <div style={{ fontWeight: 800, color: x.long ? WARN : GD, whiteSpace: "nowrap" }}>{n1(x.hours)}{x.long ? " ⚠" : ""}</div>
          </div>
        ))}
        {d.shifts.length > show && <button style={{ ...s.btnGhost, color: GD, fontWeight: 700 }} onClick={() => setShow(show + 200)}>Show more ({d.shifts.length - show} older)</button>}
        {!d.shifts.length && <div style={{ color: MUTED, fontSize: 14 }}>No completed shifts yet. Hours show up here automatically from TimeCard.</div>}
      </div>
      {user.is_admin && d.batches.length > 0 && <div style={s.card}>
        <div style={{ fontWeight: 800, color: INK, marginBottom: 6 }}>QuickBooks imports</div>
        {d.batches.map((b) => <div key={b.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "7px 0", borderTop: `1px solid ${BORDER}`, fontSize: 13.5, flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 180 }}><b style={{ color: INK }}>{b.file || "QuickBooks export"}</b><div style={{ fontSize: 12, color: MUTED }}>{b.n.toLocaleString()} days · {dayLabel(b.from)} to {dayLabel(b.to)}</div></span>
          <b style={{ color: GD }}>{n1(b.hours)} hrs</b>
          <button style={{ ...s.btnGhost, color: DANGER, fontSize: 12.5 }} onClick={async () => { if (!window.confirm(`Remove this import (${n1(b.hours)} hrs over ${b.n} days) from ${emp.name}'s log?`)) return; await supabase.from("hours_imports").delete().eq("employee_id", emp.id).eq("batch_id", b.id); load() }}>Remove import</button>
        </div>)}
      </div>}
      {imp && <QboImport user={user} emps={[emp]} onlyEmp={emp} onClose={() => setImp(false)} onDone={() => { setImp(false); load() }} />}
      {credit && <CreditEditor credit={credit} emp={emp} user={user} onClose={() => setCredit(null)} onSaved={() => { setCredit(null); load() }} />}
    </div>
  )
}

function CreditEditor({ credit, emp, user, onClose, onSaved }) {
  const [f, setF] = useState({ kind: "field", hours: "", label: "", date_from: "", date_to: "", note: "", ...credit })
  const [err, setErr] = useState(""); const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = async () => {
    const h = Number(f.hours)
    if (!(h > 0 && h <= 20000)) return setErr("Enter the number of hours (more than 0).")
    if (!f.label.trim()) return setErr("Say where the hours came from, e.g. \"All Things Wired 2023 to 2025\".")
    if (f.date_from && f.date_to && f.date_to < f.date_from) return setErr("The end date is before the start date.")
    const row = { employee_id: emp.id, kind: f.kind, hours: h, label: f.label.trim(), date_from: f.date_from || null, date_to: f.date_to || null, note: f.note || "" }
    const r = credit.id ? await supabase.from("hours_credits").update(row).eq("id", credit.id) : await supabase.from("hours_credits").insert({ ...row, created_by: user.id })
    if (r.error) return setErr(r.error.message)
    onSaved()
  }
  return (
    <Modal title={`${credit.id ? "Edit" : "Add"} prior hours: ${emp.name}`} onClose={onClose} width={520}>
      <div style={{ display: "flex", gap: 12 }}>
        <div style={{ ...s.field, flex: 1 }}><label style={s.label}>Type</label><select style={s.input} value={f.kind} onChange={set("kind")}><option value="field">Field (on-the-job)</option><option value="classroom">Classroom</option></select></div>
        <div style={{ ...s.field, flex: 1 }}><label style={s.label}>Hours</label><input type="number" min="0" step="0.5" style={s.input} value={f.hours} onChange={set("hours")} /></div>
      </div>
      <div style={s.field}><label style={s.label}>Where from</label><input style={s.input} value={f.label} onChange={set("label")} placeholder="e.g. All Things Wired, or NV apprenticeship year 1" /></div>
      <div style={{ display: "flex", gap: 12 }}>
        <div style={{ ...s.field, flex: 1 }}><label style={s.label}>From</label><input type="date" style={s.input} value={f.date_from || ""} onChange={set("date_from")} /></div>
        <div style={{ ...s.field, flex: 1 }}><label style={s.label}>To</label><input type="date" style={s.input} value={f.date_to || ""} onChange={set("date_to")} /></div>
      </div>
      <div style={s.field}><label style={s.label}>Note (e.g. how it's documented)</label><input style={s.input} value={f.note} onChange={set("note")} placeholder="Pay stubs on file, letter from previous employer…" /></div>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} onClick={save}>Save</button></div>
    </Modal>
  )
}

// ─── exports ───────────────────────────────────────────────────────────────────
const fileName = (emp, ext) => `${emp.name} hours ${localDay(new Date().toISOString())}.${ext}`.replace(/[^\w .\-]+/g, "")
function exportCsv(emp, d, sum) {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v }
  const rows = [["Date", "Clock in", "Clock out", "Hours", "Job", "Customer", "Address", "Service call", "What was done"]]
  for (const x of [...d.shifts].reverse()) rows.push([x.day, x.imported ? "QuickBooks" : tm(x.clock_in), tmx(x, "clock_out"), x.hours.toFixed(2), x.job_name, x.customer_name, x.site_address, x.is_service ? "Yes" : "", x.did.join(" | ") + (x.long ? " [check: long shift]" : "")])
  rows.push([], ["Prior / classroom hours"], ["Type", "From", "To", "Hours", "Where from", "Note"])
  for (const c of d.credits) rows.push([c.kind, c.date_from || "", c.date_to || "", Number(c.hours).toFixed(2), c.label, c.note])
  rows.push([], ["Totals"], ["Clocked field hours", sum.clocked.toFixed(2)], ["Imported from QuickBooks", sum.imported.toFixed(2)], ["Prior field hours", sum.prior.toFixed(2)], ["Total field hours", sum.field.toFixed(2)], ["Classroom hours", sum.classroom.toFixed(2)])
  const a = document.createElement("a")
  a.href = URL.createObjectURL(new Blob(["﻿" + rows.map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv" }))
  a.download = fileName(emp, "csv"); a.click()
}

// A printable report (Save as PDF from the print dialog) with signature lines.
function printLog(emp, d, sum) {
  const w = window.open("", "_blank")
  if (!w) return alert("Allow pop-ups for the hub to open the report.")
  const shifts = [...d.shifts].reverse()
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(fileName(emp, "pdf").replace(/\.pdf$/, ""))}</title><style>
  @page{size:letter;margin:.55in}body{font:11px/1.45 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1C1B17;margin:0}
  h1{font-size:22px;margin:0}h2{font-size:13px;margin:22px 0 6px;text-transform:uppercase;letter-spacing:1px;color:#2f7a2f;border-bottom:2px solid #4AA04A;padding-bottom:3px}
  .top{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #1C1B17;padding-bottom:10px}.co{text-align:right;font-size:10.5px;color:#555}
  .stats{display:flex;gap:0;margin-top:14px;border:1px solid #ddd;border-radius:8px;overflow:hidden}.stats div{flex:1;padding:10px 12px;border-right:1px solid #ddd}.stats div:last-child{border:0}.stats b{display:block;font-size:20px;color:#2f7a2f}.stats span{font-size:10px;color:#666;text-transform:uppercase;letter-spacing:.5px}
  table{width:100%;border-collapse:collapse}th{text-align:left;font-size:9.5px;text-transform:uppercase;letter-spacing:.5px;color:#666;border-bottom:1px solid #999;padding:4px 5px}td{padding:4px 5px;border-bottom:1px solid #e5e5e5;vertical-align:top}tr{break-inside:avoid}td.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}th.n{text-align:right}
  .flag{color:#b45309}.sig{display:flex;gap:40px;margin-top:40px;break-inside:avoid}.sig div{flex:1;border-top:1px solid #1C1B17;padding-top:4px;font-size:10px;color:#555}
  .foot{margin-top:14px;font-size:9.5px;color:#777}</style></head><body>
  <div class="top"><div><div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#2f7a2f;font-weight:700">Record of hours worked</div><h1>${esc(emp.name)}</h1><div style="color:#555">${esc(emp.role || "")}${sum.first ? ` · ${esc(dayLabel(sum.first))} to ${esc(dayLabel(shifts[shifts.length - 1].day))}` : ""}</div></div>
  <div class="co"><b style="font-size:13px;color:#1C1B17">${esc(COMPANY.name)}</b><br>${esc(COMPANY.addr || "")}<br>${esc([COMPANY.phone, COMPANY.email].filter(Boolean).join(" · "))}<br>Generated ${esc(new Date().toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" }))}</div></div>
  <div class="stats"><div><b>${n1(sum.field)}</b><span>Total field hours</span></div><div><b>${n1(sum.clocked)}</b><span>Clocked with ${esc(COMPANY.name)}</span></div>${sum.imported ? `<div><b>${n1(sum.imported)}</b><span>From QuickBooks records</span></div>` : ""}<div><b>${n1(sum.prior)}</b><span>Prior field hours</span></div><div><b>${n1(sum.classroom)}</b><span>Classroom hours</span></div><div><b>${sum.days}</b><span>Days worked</span></div></div>
  <h2>Hours by project</h2><table><tr><th>Project</th><th>Customer</th><th>Dates</th><th class="n">Days</th><th class="n">Hours</th></tr>
  ${sum.jobs.map((j) => `<tr><td>${esc(j.job)}${j.service ? " (service)" : ""}</td><td>${esc(j.customer)}</td><td>${esc(dayLabel(j.first))}${j.first !== j.last ? " to " + esc(dayLabel(j.last)) : ""}</td><td class="n">${j.days.size}</td><td class="n">${n1(j.hours)}</td></tr>`).join("")}</table>
  ${d.credits.length ? `<h2>Prior and classroom hours</h2><table><tr><th>Where from</th><th>Type</th><th>Dates</th><th>Note</th><th class="n">Hours</th></tr>${d.credits.map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.kind)}</td><td>${esc([c.date_from && dayLabel(c.date_from), c.date_to && dayLabel(c.date_to)].filter(Boolean).join(" to "))}</td><td>${esc(c.note)}</td><td class="n">${n1(Number(c.hours))}</td></tr>`).join("")}</table>` : ""}
  <h2>Daily log</h2><table><tr><th>Date</th><th>Time</th><th>Project</th><th>Work performed</th><th class="n">Hours</th></tr>
  ${shifts.map((x) => `<tr><td style="white-space:nowrap">${esc(dayLabel(x.day))}</td><td style="white-space:nowrap">${x.imported ? "QuickBooks record" : `${esc(tm(x.clock_in))} to ${esc(tm(x.clock_out))}`}</td><td>${esc(x.job_name)}${x.customer_name ? `<br><span style="color:#777">${esc(x.customer_name)}</span>` : ""}</td><td>${esc(x.did.join("; "))}</td><td class="n${x.long ? " flag" : ""}">${n1(x.hours)}${x.long ? " *" : ""}</td></tr>`).join("")}
  ${sum.imported ? `<tr><td colspan="4" style="text-align:right">Clocked in the hub</td><td class="n">${n1(sum.clocked)}</td></tr><tr><td colspan="4" style="text-align:right">From QuickBooks records</td><td class="n">${n1(sum.imported)}</td></tr>` : ""}<tr><td colspan="4" style="text-align:right;font-weight:700">Daily log total</td><td class="n" style="font-weight:700">${n1(sum.clocked + sum.imported)}</td></tr></table>
  ${sum.long.length ? `<div class="foot flag">* Shift over ${LONG} hours; verify against the timecard.</div>` : ""}
  <div class="sig"><div>Employee signature / date</div><div>Supervisor / C-2 qualifier signature / date</div></div>
  <div class="foot">Hours come from clock-in and clock-out records in the ${esc(COMPANY.name)} hub, plus prior hours entered by an administrator.</div>
  <script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`
  w.document.open(); w.document.write(html); w.document.close()
}
