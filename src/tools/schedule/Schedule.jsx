// ─── Schedule: who's on which job, by day. Admins assign; everyone views. ────
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, BG, PANEL, WARN, WSOFT, DANGER, SURFACE, INK_BG } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"
import { iso, parse, addDays, today, mondayOf, days, weekdayShort, md, rangeLabel, time12 } from "../../dates.js"

const useWide = () => { const [w, setW] = useState(window.innerWidth); useEffect(() => { const r = () => setW(window.innerWidth); window.addEventListener("resize", r); return () => window.removeEventListener("resize", r) }, []); return w >= 820 }
const OUT_BG = "repeating-linear-gradient(135deg, #f1f1ee, #f1f1ee 6px, #e8e8e4 6px, #e8e8e4 12px)"
// Journeyman / apprentice from the role text ("Apprentice / Outside Sales" counts as an apprentice).
const BLUE = "#3B82F6"
export const roleTag = (c) => /journey/i.test(c?.role || "") ? { k: "J", name: "Journeyman", color: G } : /apprent/i.test(c?.role || "") ? { k: "A", name: "Apprentice", color: BLUE } : null
// Leads (Jacob, Oscar) pick their role on site per assignment: PM, general foreman or journeyman.
export const SITE_ROLES = { PM: { k: "PM", name: "Project Manager", color: "#8B5CF6" }, GF: { k: "GF", name: "General Foreman", color: "#E8930C" }, J: { k: "J", name: "Journeyman", color: G } }
export const isLead = (c) => /director|manager|superintendent|foreman/i.test(c?.role || "")
const LEADS = ["PM", "GF", "J"]
const Tag = ({ t, size = 16 }) => t ? <span title={t.name} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: size, height: size, padding: t.k.length > 1 ? `0 ${size * 0.22}px` : 0, borderRadius: size / 2, background: t.color, color: "#fff", fontSize: size * (t.k.length > 1 ? 0.52 : 0.6), fontWeight: 800, flexShrink: 0, lineHeight: 1, letterSpacing: t.k.length > 1 ? ".2px" : 0 }}>{t.k}</span> : null
const RoleDot = ({ c, size = 16 }) => <Tag t={roleTag(c)} size={size} />
const first = (n) => String(n || "").split(" ")[0]
// Assignment cards are sized by their hours: a standard day (7:00–3:30, 8.5 hrs) is full height, a half day about half.
const STD_HRS = 8.5, FULL_H = 82, MIN_H = 40
const hoursOf = (e) => {
  if (!e.start_time || !e.end_time) return STD_HRS
  const m = (t) => { const [h, mi] = String(t).split(":").map(Number); return h * 60 + (mi || 0) }
  let d = m(e.end_time) - m(e.start_time); if (d <= 0) d += 24 * 60
  return d / 60
}
const hrsLabel = (h) => `${Math.round(h * 4) / 4}h`.replace(".25h", "¼h").replace(".5h", "½h").replace(".75h", "¾h").replace(/^0/, "")

export default function Schedule({ user }) {
  const wide = useWide()
  const [mode, setMode] = useState("week")
  const [anchor, setAnchor] = useState(today())                // any date in the visible period
  const [dayPick, setDayPick] = useState(today())              // phone day view
  const [crew, setCrew] = useState([]); const [jobs, setJobs] = useState([])
  const [entries, setEntries] = useState([]); const [pto, setPto] = useState([]); const [hols, setHols] = useState([])
  const [edit, setEdit] = useState(null); const [peek, setPeek] = useState(null)
  const [clip, setClip] = useState(null)   // copied assignments waiting to be pasted: [{ job_id, label, start_time, end_time, notes, site_role }]
  const [ask, setAsk] = useState(null)     // "already has a job that day" question: { text, resolve }
  const choose = (text) => new Promise((resolve) => setAsk({ text, resolve }))

  const week0 = mondayOf(anchor)
  const range = useMemo(() => {
    if (mode === "week") return { from: week0, to: addDays(week0, 6) }
    const d = parse(anchor), first = iso(new Date(d.getFullYear(), d.getMonth(), 1)), from = mondayOf(first)
    return { from, to: addDays(from, 41) }
  }, [mode, anchor])

  const load = async () => {
    const [{ data: c }, { data: j }, { data: e }, { data: p }, { data: h }] = await Promise.all([
      supabase.rpc("crew_directory"),
      supabase.from("jobs").select("id,name,color,address,status,client").order("name"),
      supabase.from("schedule_entries").select("*").gte("work_date", range.from).lte("work_date", range.to),
      supabase.rpc("time_off_between", { p_from: range.from, p_to: range.to }),
      supabase.from("holidays").select("*").gte("date", range.from).lte("date", range.to),
    ])
    const list = c || []
    const meFirst = [...list.filter((x) => x.id === user.id), ...list.filter((x) => x.id !== user.id)]
    setCrew(meFirst); setJobs(j || []); setEntries(e || []); setPto(p || []); setHols(h || [])
  }
  useEffect(() => { load() }, [range.from, range.to])
  useEffect(() => {
    const ch = supabase.channel("sched-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "schedule_entries" }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "pto_requests" }, load)
      .subscribe()
    return () => supabase.removeChannel(ch)
  }, [range.from, range.to])

  const jobById = Object.fromEntries(jobs.map((j) => [j.id, j]))
  const holiday = (d) => hols.find((h) => h.date === d)
  const cell = (empId, d) => entries.filter((e) => e.employee_id === empId && e.work_date === d).sort((a, b) => (a.start_time || "").localeCompare(b.start_time || ""))
  const outOn = (empId, d) => pto.find((p) => p.employee_id === empId && p.start_date <= d && p.end_date >= d)
  const crewById = Object.fromEntries(crew.map((c) => [c.id, c]))
  // Everyone else on the same job (or the same non-job task) that day.
  const sameWork = (a, b) => a.work_date === b.work_date && (a.job_id ? a.job_id === b.job_id : !b.job_id && (a.label || "").trim().toLowerCase() === (b.label || "").trim().toLowerCase())
  // This assignment's tag: the role on site if one was picked, otherwise the person's J/A from their profile.
  const tagFor = (e) => (e.site_role && SITE_ROLES[e.site_role]) || roleTag(crewById[e.employee_id])
  // Teammates as { c, e, t }: one per person, with their own assignment and tag.
  const teamOf = (e) => {
    const seen = new Set()
    return entries.filter((x) => x.employee_id !== e.employee_id && sameWork(x, e) && !seen.has(x.employee_id) && seen.add(x.employee_id))
      .map((x) => ({ c: crewById[x.employee_id], e: x, t: tagFor(x) })).filter((m) => m.c)
  }

  const item = (e) => ({ job_id: e.job_id || null, label: e.label || "", start_time: e.start_time, end_time: e.end_time, notes: e.notes || "", site_role: e.site_role || null })
  const nameOf = (x) => jobById[x.job_id]?.name || x.label || "Assignment"
  // Copy one assignment, several (a whole day), or add one more to what's already copied.
  const copy = (list) => { setClip((Array.isArray(list) ? list : [list]).map(item)); setEdit(null) }
  const addCopy = (e) => setClip((c) => (c || []).some((x) => sameWork({ ...x, work_date: 0 }, { ...e, work_date: 0 })) ? c : [...(c || []), item(e)])
  const clipName = clip ? clip.map(nameOf).join(" + ") : ""
  // Paste the copied assignment onto one person for one or more days. Days they're out all day, and holidays, are skipped.
  // Paste everything copied onto one person for one or more days. A day can hold several jobs: if they already
  // have other work that day, they choose to keep it (add alongside) or replace it. Days off and holidays are skipped,
  // and a job they already have that day isn't added twice.
  const paste = async (empId, dates) => {
    const who = crewById[empId]
    const ok = dates.filter((d) => !outOn(empId, d)?.all_day && !holiday(d))
    if (!ok.length) return alert(`${first(who?.name)} is off ${dates.length > 1 ? "those days" : "that day"}.`)
    const has = (d) => entries.filter((x) => x.employee_id === empId && x.work_date === d)
    const rows = ok.flatMap((d) => clip.filter((c) => !has(d).some((x) => sameWork(x, { ...c, work_date: d }))).map((c) => ({ ...c, work_date: d })))
    if (!rows.length) return
    const others = ok.flatMap((d) => has(d).filter((x) => !clip.some((c) => sameWork(x, { ...c, work_date: d }))))
    if (others.length) {
      const names = [...new Set(others.map(nameOf))].join(", ")
      const pick = await choose(`${first(who?.name)} already has ${names} ${ok.length > 1 ? "on some of those days" : "that day"}. Add ${clipName} too, or replace it?`)
      if (!pick) return
      if (pick === "replace") await supabase.from("schedule_entries").delete().in("id", others.map((x) => x.id))
    }
    const leadOk = isLead(who)   // a site role only means something for leads
    const { error } = await supabase.from("schedule_entries").insert(rows.map((r) => ({ ...r, site_role: leadOk ? r.site_role : null, employee_id: empId, created_by: user.name })))
    if (error) alert("Couldn't paste. Try again.")
    load()
  }
  const tapCell = (empId, d) => { if (!user.is_admin) return; clip ? paste(empId, [d]) : setEdit({ work_date: d, employee_id: empId }) }
  const tapName = (empId) => { if (!clip || !user.is_admin) return; if (window.confirm(`Paste ${clipName} onto ${first(crewById[empId]?.name)} Monday through Friday?`)) paste(empId, days(week0, 5)) }

  const shift = (n) => {
    if (mode === "week") { const a = addDays(anchor, n * 7); setAnchor(a); setDayPick(addDays(dayPick, n * 7)) }
    else { const d = parse(anchor); setAnchor(iso(new Date(d.getFullYear(), d.getMonth() + n, 1))) }
  }
  const goToday = () => { setAnchor(today()); setDayPick(today()) }

  const copyLastWeek = async () => {
    const prev0 = addDays(week0, -7)
    const { data: prev } = await supabase.from("schedule_entries").select("*").gte("work_date", prev0).lte("work_date", addDays(prev0, 6))
    if (!prev?.length) return alert("Last week has nothing scheduled to copy.")
    const taken = new Set(entries.map((e) => `${e.employee_id}|${e.work_date}`))
    const rows = prev.map((e) => ({ ...e, work_date: addDays(e.work_date, 7) }))
      .filter((e) => !taken.has(`${e.employee_id}|${e.work_date}`) && !(outOn(e.employee_id, e.work_date)?.all_day) && !holiday(e.work_date))
      .map(({ id, created_at, ...rest }) => ({ ...rest, created_by: user.name }))
    if (!rows.length) return alert("Everything from last week is already on this week (or those days are off).")
    if (!window.confirm(`Copy ${rows.length} assignment${rows.length === 1 ? "" : "s"} from last week? Days already scheduled, holidays, and approved time off are skipped.`)) return
    await supabase.from("schedule_entries").insert(rows); load()
  }

  const title = mode === "week" ? rangeLabel(week0, addDays(week0, 6)) : parse(anchor).toLocaleDateString([], { month: "long", year: "numeric" })
  const Chip = ({ e }) => {
    const j = jobById[e.job_id]
    const team = teamOf(e)
    const mt = tagFor(e), mine = mt?.k, tags = team.map((m) => m.t?.k)
    // Pair tag: the lead on the job (PM, GF or J; highest first) plus an apprentice.
    const all = [mine, ...tags]
    const lead = all.includes("A") ? ["J", "GF", "PM"].find((k) => all.includes(k)) || "" : ""   // hands-on lead first
    const pair = lead ? `${lead}+A` : ""
    const noJ = mine === "A" && !team.some((m) => m.t?.k !== "A")   // apprentice with nobody but apprentices
    const hrs = hoursOf(e), h = Math.max(MIN_H, Math.min(FULL_H * 1.4, Math.round(FULL_H * hrs / STD_HRS)))
    const compact = h < 66   // short jobs: teammates fold into the time line
    const avs = (n) => <div style={{ display: "flex" }}>{team.slice(0, n).map((m, i) => <span key={m.c.id} style={{ marginLeft: i ? -6 : 0, borderRadius: 20, boxShadow: `0 0 0 2px ${SURFACE}`, display: "inline-flex" }}><Avatar name={m.c.name} src={m.c.photo_url} size={compact ? 15 : 18} /></span>)}</div>
    const pill = pair && <span title={`${SITE_ROLES[lead]?.name} + apprentice`} style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: ".3px", color: "#fff", background: `linear-gradient(90deg, ${SITE_ROLES[lead]?.color || G} 50%, ${BLUE} 50%)`, borderRadius: 6, padding: "1px 5px", flexShrink: 0 }}>{pair}</span>
    return (
      <div className="schip" title={`${j?.name || e.label || "Assignment"} · ${hrsLabel(hrs)}${team.length ? ` · with ${team.map((m) => m.c.name).join(", ")}` : ""}`} onClick={(ev) => { if (clip) return; ev.stopPropagation(); user.is_admin ? setEdit(e) : setPeek(e) }} style={{ position: "relative", height: h, overflow: "hidden", boxSizing: "border-box", display: "flex", flexDirection: "column", background: SURFACE, border: `1px solid ${BORDER}`, borderLeft: `4px solid ${j?.color || "#9B9B97"}`, borderRadius: 8, padding: compact ? "4px 8px" : "5px 8px", fontSize: 12, marginBottom: 4, cursor: "pointer", textAlign: "left" }}>
        <div style={{ fontWeight: 700, color: INK, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", paddingRight: user.is_admin && wide ? 16 : 0 }}>{j?.name || e.label || "Assignment"}</div>
        {(e.start_time || e.end_time || e.site_role || compact) && <div style={{ color: MUTED, fontSize: 11, display: "flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}><span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{time12(e.start_time)}{e.end_time ? `–${time12(e.end_time)}` : ""}{compact ? "" : ` · ${hrsLabel(hrs)}`}</span>{e.site_role && <Tag t={SITE_ROLES[e.site_role]} size={14} />}
          {compact && <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>{noJ && <span title="No journeyman on this" style={{ color: WARN, fontWeight: 800 }}>!</span>}{pill || (team.length ? avs(1) : null)}</span>}</div>}
        {!compact && team.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 4, paddingTop: 4, borderTop: `1px dashed ${BORDER}` }} title={`With ${team.map((m) => m.c.name + (m.t ? ` (${m.t.name})` : "")).join(", ")}`}>
            {avs(3)}
            <span style={{ fontSize: 11, color: TEXT, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flex: 1, minWidth: 0 }}>w/ {team.map((m) => first(m.c.name)).join(", ")}</span>
            {pill}
          </div>
        )}
        {noJ && !compact && <div style={{ marginTop: 4, fontSize: 10.5, fontWeight: 700, color: WARN }}>No journeyman on this</div>}
        {user.is_admin && wide && <button className="scopy" title={clip ? "Add this to what you're pasting" : "Copy this assignment"} onClick={(ev) => { ev.stopPropagation(); clip ? addCopy(e) : copy(e) }} style={{ position: "absolute", top: 3, right: 3, border: "none", background: clip ? GSOFT : "transparent", borderRadius: 6, padding: 2, cursor: "pointer", display: "flex" }}><Icon name={clip ? "plus" : "copy"} size={13} color={clip ? GD : MUTED} /></button>}
      </div>
    )
  }
  const Out = ({ p }) => <div style={{ background: OUT_BG, borderRadius: 8, padding: "5px 8px", fontSize: 12, fontWeight: 700, color: MUTED, marginBottom: 4 }}>{p.all_day ? "Out" : `Out ${p.hours}h`}</div>

  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Schedule</div><div style={s.pageSub}>{user.is_admin ? "Tap a day to assign someone. Approved time off shows automatically." : "Where you're working this week."}</div></div>
        {user.is_admin && mode === "week" && <button style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 6 }} onClick={copyLastWeek}><Icon name="calendar" size={14} /> Copy last week</button>}
      </div>

      <style>{`.schip .scopy{opacity:0;transition:opacity .15s}.schip:hover .scopy{opacity:1}@media (hover:none){.schip .scopy{opacity:.6}}`}</style>
      {clip && (
        <div style={{ position: "sticky", top: 8, zIndex: 20, display: "flex", alignItems: "center", gap: 10, background: INK_BG, color: "#fff", borderRadius: 14, padding: "10px 14px", marginBottom: 12, boxShadow: "0 10px 24px -8px rgba(0,0,0,.45)", flexWrap: "wrap" }}>
          <Icon name="copy" size={16} color="#6CC36C" />
          <div style={{ flex: 1, minWidth: 180, fontSize: 13, lineHeight: 1.35 }}>
            <div style={{ fontWeight: 800 }}>Pasting {clipName}{clip.length === 1 && clip[0].start_time ? ` · ${time12(clip[0].start_time)}${clip[0].end_time ? `–${time12(clip[0].end_time)}` : ""}` : clip.length > 1 ? ` (${clip.length} jobs)` : ""}</div>
            <div style={{ opacity: .75, fontSize: 12 }}>{wide ? "Click any day to paste. Click a name to paste Mon–Fri. Use + on another job to paste it too." : "Pick a day, then tap a person to paste it to them."}</div>
          </div>
          <button onClick={() => setClip(null)} style={{ border: "none", background: "#6CC36C", color: "#1C1B17", fontWeight: 800, borderRadius: 9, padding: "7px 14px", cursor: "pointer" }}>Done</button>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
        <button style={{ ...s.btnSecondary, padding: "8px 10px" }} onClick={() => shift(-1)} title="Previous"><Icon name="back" size={16} /></button>
        <button style={s.btnSecondary} onClick={goToday}>Today</button>
        <button style={{ ...s.btnSecondary, padding: "8px 10px" }} onClick={() => shift(1)} title="Next"><Icon name="chevron" size={16} /></button>
        <div style={{ fontWeight: 800, color: INK, fontSize: 16, marginLeft: 6, flex: 1, minWidth: 160 }}>{title}</div>
        <div style={{ display: "flex", background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 11, padding: 3 }}>
          {["week", "month"].map((m) => <button key={m} onClick={() => setMode(m)} style={{ border: "none", borderRadius: 8, padding: "6px 14px", fontWeight: 700, fontSize: 13, background: mode === m ? INK_BG : "transparent", color: mode === m ? "#fff" : MUTED }}>{m === "week" ? "Week" : "Month"}</button>)}
        </div>
      </div>

      {mode === "month" && (
        <div style={{ ...s.card, padding: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 }}>
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} style={{ fontSize: 11, fontWeight: 800, color: MUTED, textAlign: "center", padding: 4, textTransform: "uppercase" }}>{d}</div>)}
            {days(range.from, 42).map((d) => {
              const inMonth = parse(d).getMonth() === parse(anchor).getMonth()
              const n = new Set(entries.filter((e) => e.work_date === d).map((e) => e.employee_id)).size
              const out = crew.filter((c) => outOn(c.id, d))
              const mine = entries.some((e) => e.work_date === d && e.employee_id === user.id)
              const h = holiday(d)
              return (
                <div key={d} onClick={() => { setAnchor(d); setDayPick(d); setMode("week") }} style={{ minHeight: wide ? 92 : 62, borderRadius: 8, padding: 6, cursor: "pointer", background: h ? WSOFT : d === today() ? GSOFT : inMonth ? "#fff" : PANEL, border: `1px solid ${d === today() ? "#cde6cd" : BORDER}`, opacity: inMonth ? 1 : 0.55 }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: d === today() ? GD : INK }}>{parse(d).getDate()}</div>
                  {h && <div style={{ fontSize: 10.5, fontWeight: 700, color: WARN, lineHeight: 1.2 }}>{h.name}</div>}
                  {wide && n > 0 && <div style={{ fontSize: 11, color: MUTED }}>{n} scheduled</div>}
                  {wide && out.length > 0 && <div style={{ fontSize: 11, color: MUTED }}>{out.length} out</div>}
                  {mine && <div style={{ width: 7, height: 7, borderRadius: 4, background: G, marginTop: 3 }} title="You're scheduled" />}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {mode === "week" && wide && (
        <div style={{ ...s.card, padding: 0, overflow: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 900, tableLayout: "fixed" }}>
            <thead><tr>
              <th style={{ ...s.th, width: 170, position: "sticky", left: 0, background: SURFACE }}>Crew</th>
              {days(week0, 7).map((d) => {
                const h = holiday(d)
                return <th key={d} style={{ ...s.th, textAlign: "center", background: d === today() ? GSOFT : h ? WSOFT : undefined, color: d === today() ? GD : MUTED }}>
                  {weekdayShort(d)} {parse(d).getDate()}{h && <div style={{ fontSize: 10, color: WARN, textTransform: "none", letterSpacing: 0, marginTop: 2 }}>{h.name}</div>}
                </th>
              })}
            </tr></thead>
            <tbody>
              {crew.map((c) => (
                <tr key={c.id} style={{ background: c.id === user.id ? "#FAFDF9" : undefined }}>
                  <td onClick={() => tapName(c.id)} title={clip ? "Paste Mon–Fri" : undefined} style={{ ...s.td, position: "sticky", left: 0, background: clip ? GSOFT : c.id === user.id ? "#FAFDF9" : SURFACE, borderRight: `1px solid ${BG}`, cursor: clip ? "copy" : "default" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={{ position: "relative", display: "inline-flex" }}><Avatar name={c.name} src={c.photo_url} size={28} />{roleTag(c) && <span style={{ position: "absolute", right: -4, bottom: -3, borderRadius: 10, boxShadow: `0 0 0 2px ${SURFACE}`, display: "inline-flex" }}><RoleDot c={c} size={14} /></span>}</span><div style={{ minWidth: 0 }}><div style={{ fontWeight: 700, color: INK, fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.id === user.id ? "You" : c.name}</div><div style={{ fontSize: 11, color: FAINT, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.role}</div></div></div>
                  </td>
                  {days(week0, 7).map((d) => {
                    const p = outOn(c.id, d), list = cell(c.id, d)
                    return (
                      <td key={d} onClick={() => tapCell(c.id, d)} style={{ ...s.td, verticalAlign: "top", padding: 6, cursor: user.is_admin ? (clip ? "copy" : "pointer") : "default", background: holiday(d) ? "#FFFBF3" : undefined, borderRight: `1px solid ${BG}` }}>
                        {p && <Out p={p} />}
                        {list.map((e) => <Chip key={e.id} e={e} />)}
                        {user.is_admin && !list.length && !p && <div style={{ color: clip ? G : BORDER, fontSize: clip ? 11 : 18, fontWeight: clip ? 700 : 400, textAlign: "center", lineHeight: "30px" }}>{clip ? "Paste" : "+"}</div>}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {crew.length === 0 && <div style={{ padding: 30, textAlign: "center", color: MUTED }}>No crew yet.</div>}
        </div>
      )}

      {mode === "week" && !wide && (
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginBottom: 12 }}>
            {days(week0, 7).map((d) => {
              const on = d === dayPick, mine = entries.some((e) => e.work_date === d && e.employee_id === user.id)
              return <button key={d} onClick={() => setDayPick(d)} style={{ border: `1px solid ${on ? INK : BORDER}`, background: on ? INK_BG : holiday(d) ? WSOFT : SURFACE, color: on ? "#fff" : INK, borderRadius: 10, padding: "6px 0", fontWeight: 700, fontSize: 12, position: "relative" }}>
                <div style={{ fontSize: 10, opacity: .7, textTransform: "uppercase" }}>{weekdayShort(d).slice(0, 3)}</div>{parse(d).getDate()}
                {mine && <span style={{ position: "absolute", top: 4, right: 6, width: 6, height: 6, borderRadius: 3, background: G }} />}
              </button>
            })}
          </div>
          {holiday(dayPick) && <div style={{ ...s.alert("warning") }}>{holiday(dayPick).name}</div>}
          <div style={{ display: "grid", gap: 8 }}>
            {crew.map((c) => {
              const p = outOn(c.id, dayPick), list = cell(c.id, dayPick)
              return (
                <div key={c.id} onClick={() => tapCell(c.id, dayPick)} style={{ ...s.card, marginBottom: 0, padding: "12px 14px", display: "flex", gap: 12, alignItems: "flex-start", cursor: user.is_admin ? "pointer" : "default", borderLeft: c.id === user.id ? `4px solid ${G}` : undefined, outline: clip ? `2px dashed ${G}` : undefined, outlineOffset: -2 }}>
                  <span style={{ position: "relative", display: "inline-flex" }}><Avatar name={c.name} src={c.photo_url} size={34} />{roleTag(c) && <span style={{ position: "absolute", right: -4, bottom: -3, borderRadius: 10, boxShadow: `0 0 0 2px ${SURFACE}`, display: "inline-flex" }}><RoleDot c={c} size={16} /></span>}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 800, color: INK, fontSize: 14, marginBottom: 6, display: "flex", alignItems: "center", gap: 8 }}>{c.id === user.id ? "You" : c.name}{clip && user.is_admin && <span style={{ marginLeft: "auto", fontSize: 11, fontWeight: 800, color: GD }}>Tap to paste</span>}</div>
                    {p && <Out p={p} />}
                    {list.map((e) => <Chip key={e.id} e={e} />)}
                    {!p && !list.length && <div style={{ fontSize: 12, color: FAINT }}>{user.is_admin ? (clip ? "Not scheduled" : "Not scheduled · tap to assign") : "Not scheduled"}</div>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {edit && <AssignModal e={edit} crew={crew} jobs={jobs.filter((j) => j.status !== "Closed" || j.id === edit.job_id)} user={user} outOn={outOn} team={edit.id ? teamOf(edit) : []} entries={entries} onCopy={copy} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
      {ask && (
        <Modal title="Already scheduled" onClose={() => { ask.resolve(null); setAsk(null) }} width={420}>
          <div style={{ fontSize: 14, color: TEXT, lineHeight: 1.5, marginBottom: 18 }}>{ask.text}</div>
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <button style={s.btnSecondary} onClick={() => { ask.resolve(null); setAsk(null) }}>Cancel</button>
            <button style={s.btnSecondary} onClick={() => { ask.resolve("replace"); setAsk(null) }}>Replace</button>
            <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} onClick={() => { ask.resolve("add"); setAsk(null) }}>Keep both</button>
          </div>
        </Modal>
      )}
      {peek && <PeekModal e={peek} job={jobById[peek.job_id]} onClose={() => setPeek(null)} />}
    </div>
  )
}

function AssignModal({ e, crew, jobs, user, outOn, team, entries, onCopy, onClose, onSaved }) {
  const isNew = !e.id
  const who = crew.find((c) => c.id === e.employee_id)
  const [f, setF] = useState({ job_id: e.job_id || (e.label ? "" : jobs.find((j) => j.status === "Active")?.id || ""), label: e.label || "", start_time: (e.start_time || "07:00").slice(0, 5), end_time: (e.end_time || "15:30").slice(0, 5), notes: e.notes || "", repeat: false, partner: "", site_role: e.id ? (e.site_role || "") : (e.site_role || [...entries].filter((x) => x.employee_id === e.employee_id && x.site_role).sort((a, b) => (b.work_date > a.work_date ? 1 : -1))[0]?.site_role || "") })
  const lead = isLead(who)
  const dayList = entries.filter((x) => x.employee_id === e.employee_id && x.work_date === e.work_date).sort((a, b) => (a.start_time || "").localeCompare(b.start_time || ""))
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("")
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }))
  const p = outOn(e.employee_id, e.work_date)
  const dow = parse(e.work_date).getDay()   // 1..5 = Mon..Fri
  const restOfWeek = dow >= 1 && dow <= 4 ? days(addDays(e.work_date, 1), 5 - dow) : []

  const save = async () => {
    if (!f.job_id && !f.label.trim()) return setErr("Pick a job or type what they're doing.")
    setBusy(true)
    const rec = { employee_id: e.employee_id, job_id: f.job_id || null, label: f.job_id ? "" : f.label.trim(), start_time: f.start_time || null, end_time: f.end_time || null, notes: f.notes.trim(), site_role: lead && f.site_role ? f.site_role : null }
    let error
    const dates = isNew ? [e.work_date, ...(f.repeat ? restOfWeek.filter((d) => !outOn(e.employee_id, d)?.all_day) : [])] : [e.work_date]
    if (isNew) ({ error } = await supabase.from("schedule_entries").insert(dates.map((d) => ({ ...rec, work_date: d, created_by: user.name }))))
    else ({ error } = await supabase.from("schedule_entries").update(rec).eq("id", e.id))
    // Crew partner: same assignment for them on the same days (skips days they're off or already on this job).
    if (!error && f.partner) {
      const have = new Set(entries.filter((x) => x.employee_id === f.partner && (rec.job_id ? x.job_id === rec.job_id : !x.job_id && x.label === rec.label)).map((x) => x.work_date))
      const pd = dates.filter((d) => !outOn(f.partner, d)?.all_day && !have.has(d))
      if (pd.length) ({ error } = await supabase.from("schedule_entries").insert(pd.map((d) => ({ ...rec, site_role: null, employee_id: f.partner, work_date: d, created_by: user.name }))))
    }
    setBusy(false)
    if (error) return setErr("Couldn't save. Try again.")
    onSaved()
  }
  const remove = async () => { await supabase.from("schedule_entries").delete().eq("id", e.id); onSaved() }

  return (
    <Modal title={`${who?.name || "Assign"} · ${weekdayShort(e.work_date)} ${md(e.work_date)}`} onClose={onClose} width={480}>
      {err && <div style={s.alert("error")}>{err}</div>}
      {p && <div style={s.alert("warning")}>{who?.name.split(" ")[0]} has approved time off this day{p.all_day ? "" : ` (${p.hours} hrs)`}.</div>}
      <div style={s.field}><label style={s.label}>Job</label>
        <select style={s.input} value={f.job_id} onChange={(ev) => set("job_id", ev.target.value)}>
          <option value="">Not a job (shop, training, supply run…)</option>
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{j.status !== "Active" ? ` (${j.status})` : ""}</option>)}
        </select>
      </div>
      {!f.job_id && <div style={s.field}><label style={s.label}>What they're doing</label><input style={s.input} value={f.label} onChange={(ev) => set("label", ev.target.value)} placeholder="e.g. Shop day, OSHA 10 class" /></div>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div style={s.field}><label style={s.label}>Start</label><input type="time" style={s.input} value={f.start_time} onChange={(ev) => set("start_time", ev.target.value)} /></div>
        <div style={s.field}><label style={s.label}>End</label><input type="time" style={s.input} value={f.end_time} onChange={(ev) => set("end_time", ev.target.value)} /></div>
      </div>
      {team.length > 0 && <div style={{ display: "flex", alignItems: "center", gap: 8, background: PANEL, borderRadius: 10, padding: "8px 12px", marginBottom: 14, fontSize: 13 }}>
        <span style={{ fontWeight: 700, color: MUTED }}>Working with</span>
        {team.map((m) => <span key={m.c.id} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 700, color: INK }}><Avatar name={m.c.name} src={m.c.photo_url} size={20} />{first(m.c.name)}<Tag t={m.t} size={14} /></span>)}
      </div>}
      {lead && <div style={s.field}><label style={s.label}>{first(who?.name)}'s role on site</label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
          {["", ...LEADS].map((k) => { const on = f.site_role === k, t = SITE_ROLES[k]; return (
            <button key={k || "none"} type="button" onClick={() => set("site_role", k)} style={{ border: `2px solid ${on ? (t?.color || INK) : BORDER}`, background: on ? (t ? `${t.color}1A` : PANEL) : SURFACE, borderRadius: 10, padding: "8px 4px", fontSize: 12.5, fontWeight: 700, color: on ? INK : MUTED, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, cursor: "pointer" }}>
              {t ? <Tag t={t} size={16} /> : null}{t ? (k === "J" ? "Journeyman" : k === "GF" ? "Foreman" : "PM") : "None"}
            </button>) })}
        </div>
      </div>}
      {(() => {
        // Suggest the other half of a J/A pair first.
        const mine = lead && f.site_role ? "J" : roleTag(who)?.k, want = mine === "A" ? "J" : mine === "J" ? "A" : ""
        const opts = crew.filter((c) => c.id !== e.employee_id && !team.some((t) => t.id === c.id)).sort((a, b) => (roleTag(b)?.k === want) - (roleTag(a)?.k === want) || (!!roleTag(b)) - (!!roleTag(a)))
        return <div style={s.field}><label style={s.label}>{isNew ? "Crew partner (optional)" : "Add a partner (optional)"}</label>
          <select style={s.input} value={f.partner} onChange={(ev) => set("partner", ev.target.value)}>
            <option value="">{want ? `No ${want === "A" ? "apprentice" : "journeyman"}` : "Nobody else"}</option>
            {opts.map((c) => <option key={c.id} value={c.id}>{c.name}{roleTag(c) ? ` · ${roleTag(c).name}` : ""}{outOn(c.id, e.work_date)?.all_day ? " (off this day)" : ""}</option>)}
          </select>
          {f.partner && <div style={{ fontSize: 12, color: MUTED, marginTop: 4 }}>{first(crew.find((c) => c.id === f.partner)?.name)} gets the same job and hours{f.repeat ? " on the same days" : ""}.</div>}
        </div>
      })()}
      <div style={s.field}><label style={s.label}>Notes (optional)</label><input style={s.input} value={f.notes} onChange={(ev) => set("notes", ev.target.value)} placeholder="e.g. Meet at the shop first, bring the trencher" /></div>
      {isNew && restOfWeek.length > 0 && <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, marginBottom: 16 }}><input type="checkbox" checked={f.repeat} onChange={(ev) => set("repeat", ev.target.checked)} /> Same thing through Friday ({restOfWeek.length} more day{restOfWeek.length === 1 ? "" : "s"})</label>}
      <div style={{ display: "flex", gap: 10, justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{!isNew && <button style={s.btnDanger} onClick={remove}><Icon name="trash" size={13} /> Remove</button>}{!isNew && <button style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 6 }} onClick={() => onCopy(e)} title="Copy, then tap someone else's day to paste"><Icon name="copy" size={13} /> Copy</button>}
          {!isNew && dayList.length > 1 && <button style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 6 }} onClick={() => onCopy(dayList)} title="Copy all of their jobs this day"><Icon name="copy" size={13} /> Copy all {dayList.length}</button>}</div>
        <div style={{ display: "flex", gap: 10 }}>
          <button style={s.btnSecondary} onClick={onClose}>Cancel</button>
          <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </Modal>
  )
}

function PeekModal({ e, job, onClose }) {
  return (
    <Modal title={job?.name || e.label || "Assignment"} onClose={onClose} width={420}>
      <div style={{ fontSize: 14, color: TEXT, lineHeight: 1.9 }}>
        <div><strong>{weekdayShort(e.work_date)} {md(e.work_date)}</strong>{(e.start_time || e.end_time) && <> · {time12(e.start_time)}{e.end_time ? `–${time12(e.end_time)}` : ""}</>}</div>
        {job?.client && <div>Client: {job.client}</div>}
        {job?.address && <a href={`https://maps.google.com/?q=${encodeURIComponent(job.address)}`} target="_blank" rel="noreferrer" style={{ color: GD, fontWeight: 700, display: "flex", alignItems: "center", gap: 4, textDecoration: "none" }}><Icon name="pin" size={14} color={GD} />{job.address}</a>}
        {e.notes && <div style={{ background: PANEL, borderRadius: 10, padding: "8px 12px", marginTop: 8 }}>{e.notes}</div>}
      </div>
      {job && <button style={{ ...s.btnPrimary, marginTop: 16 }} onClick={() => { location.hash = `/jobs/${job.id}` }}>Open job</button>}
    </Modal>
  )
}
