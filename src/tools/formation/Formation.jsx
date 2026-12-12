// ─── Formation checklist: company setup tasks (licenses, numbers, accounts) ─────────
// Who: the people in formation_settings.users (Jacob, Candace, Oscar, Jodee, Vern) + super admin.
// Enforced in the database (can_formation()); this screen only shows what RLS returns.
// Passwords live in Supabase Vault (encrypted at rest) and are read one at a time on Reveal / Copy.
// Documents (license, confirmation, invoice…) upload to Resources → "Company Licenses & Filings",
// named YYYY_MM_DD_<name>, visible only to this same group.
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, INK_BG, TEXT, MUTED, FAINT, BORDER, SURFACE, PANEL, DANGER, DSOFT, WARN, WSOFT } from "../../theme.js"
import { Icon, Modal } from "../../ui.jsx"

const STATUS = {
  todo: { label: "To do", color: MUTED },
  waiting: { label: "Waiting", color: WARN },
  done: { label: "Done", color: GD },
}
const CATEGORIES = ["Licenses & permits", "State & tax", "Insurance & bonding", "Banking & accounting", "Accounts & logins", "Other"]
const DOC_TYPES = ["License", "Confirmation", "Certificate", "Invoice", "Receipt", "Other"]
export const DOC_FOLDER = "Company Licenses & Filings"

const short = (d) => new Date(d).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })
const dueLabel = (d) => {
  if (!d) return null
  const days = Math.round((new Date(d + "T00:00:00") - new Date(new Date().toDateString())) / 86400000)
  return { text: days < 0 ? `Overdue ${short(d + "T00:00:00")}` : days === 0 ? "Due today" : `Due ${short(d + "T00:00:00")}`, late: days < 0 }
}
const href = (url) => (/^https?:\/\//i.test(url) ? url : `https://${url}`)
const host = (url) => { try { return new URL(href(url)).hostname.replace(/^www\./, "") } catch { return url } }
const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
// YYYY_MM_DD_Name_Like_This (Jacob's naming scheme)
export const docBaseName = (dateStr, name) => `${dateStr.replaceAll("-", "_")}_${name.trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "_")}`

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true } catch { return false }
}

export default function Formation({ user }) {
  const [items, setItems] = useState(null); const [docs, setDocs] = useState([])
  const [tab, setTab] = useState("open"); const [q, setQ] = useState("")
  const [edit, setEdit] = useState(null); const [upload, setUpload] = useState(null); const [err, setErr] = useState("")
  const [team, setTeam] = useState([])

  const load = async () => {
    const [a, b] = await Promise.all([
      supabase.from("formation_items").select("*").order("sort_order").order("created_at"),
      supabase.from("resources").select("id,title,file_path,file_name,description,formation_item_id,created_at").not("formation_item_id", "is", null).order("created_at", { ascending: false }),
    ])
    if (a.error) setErr("Couldn't load the checklist.")
    setItems(a.data || []); setDocs(b.data || [])
  }
  // People who can be assigned: the formation team (formation_settings.users).
  const loadTeam = async () => {
    const { data: st } = await supabase.from("formation_settings").select("users").eq("id", 1).maybeSingle()
    const emails = (st?.users || []).map((x) => x.toLowerCase())
    const { data: emps } = await supabase.from("employees").select("id,name,email,is_super,active").eq("active", true).order("name")
    setTeam((emps || []).filter((e) => e.is_super || emails.includes((e.email || "").toLowerCase())))
  }
  useEffect(() => {
    load(); loadTeam()
    const ch = supabase.channel("formation").on("postgres_changes", { event: "*", schema: "public", table: "formation_items" }, load).subscribe()
    const onShow = () => { if (document.visibilityState === "visible") load() }
    document.addEventListener("visibilitychange", onShow); window.addEventListener("focus", onShow)
    return () => { supabase.removeChannel(ch); document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onShow) }
  }, [])

  const docsFor = (id) => docs.filter((d) => d.formation_item_id === id)
  const togglePriority = async (it) => {
    const priority = !it.priority
    setItems((l) => l.map((x) => (x.id === it.id ? { ...x, priority } : x)))
    const { error } = await supabase.from("formation_items").update({ priority }).eq("id", it.id)
    if (error) setErr("Couldn't update that item.")
    load()
  }
  const setStatus = async (it, status) => {
    setItems((l) => l.map((x) => (x.id === it.id ? { ...x, status } : x)))
    const { error } = await supabase.from("formation_items").update({ status }).eq("id", it.id)
    if (error) { setErr("Couldn't update that item."); return load() }
    load()
    // Checked off: offer to file the license / confirmation right away.
    if (status === "done") setUpload({ item: it, justDone: true })
  }

  const all = items || []
  const counts = { todo: 0, waiting: 0, done: 0 }; all.forEach((x) => { counts[x.status]++ })
  const pct = all.length ? Math.round((counts.done / all.length) * 100) : 0
  const TABS = { priority: (x) => x.priority && x.status !== "done", mine: (x) => (x.assignees || []).includes(user.id) && x.status !== "done", open: (x) => x.status !== "done", todo: (x) => x.status === "todo", waiting: (x) => x.status === "waiting", done: (x) => x.status === "done", all: () => true }
  const term = q.trim().toLowerCase()
  const shown = all.filter(TABS[tab]).filter((x) => !term || [x.title, x.category, x.waiting_on, x.notes, x.website, x.username, ...(x.contacts || []).flatMap((c) => [c.name, c.company, c.email])].some((v) => (v || "").toLowerCase().includes(term)))
  const groups = useMemo(() => {
    const m = {}; shown.forEach((x) => (m[x.category || "Other"] ||= []).push(x))
    Object.values(m).forEach((l) => l.sort((a, b) => (b.priority === true) - (a.priority === true)))   // priority first, otherwise keep order
    const order = (c) => { const i = CATEGORIES.indexOf(c); return i < 0 ? 99 : i }
    return Object.entries(m).sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
  }, [shown])
  const categories = [...new Set([...CATEGORIES, ...all.map((x) => x.category)])]

  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Company formation</div><div style={s.pageSub}>Everything it takes to get Empire Electric licensed and set up. Check items off as they're done.</div></div>
        <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", display: "flex", alignItems: "center", gap: 6 }} onClick={() => setEdit({ status: "todo", category: CATEGORIES[0] })}><Icon name="plus" size={15} color="#fff" /> Add item</button>
      </div>
      {err && <div style={s.alert("error")}>{err}</div>}

      <div style={{ ...s.card, padding: "16px 20px" }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ fontWeight: 800, color: INK, fontSize: 16 }}>{counts.done} of {all.length} done</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span style={s.badge(MUTED)}>{counts.todo} to do</span><span style={s.badge(WARN)}>{counts.waiting} waiting</span><span style={s.badge(GD)}>{counts.done} done</span>
          </div>
        </div>
        <div style={{ height: 10, background: PANEL, border: `1px solid ${BORDER}`, borderRadius: 999, marginTop: 10, overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: G, borderRadius: 999, transition: "width .3s" }} />
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "4px 0 10px" }}>
        {[["open", "Open"], ["priority", "Priority"], ["mine", "Assigned to me"], ["todo", "To do"], ["waiting", "Waiting"], ["done", "Done"], ["all", "All"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} style={{ ...s.btnSecondary, padding: "7px 13px", fontSize: 13, background: tab === k ? INK_BG : SURFACE, color: tab === k ? "#fff" : TEXT, borderColor: tab === k ? INK_BG : BORDER }}>
            {l} <span style={{ opacity: .6 }}>{all.filter(TABS[k]).length}</span>
          </button>
        ))}
      </div>
      <div style={{ position: "relative", maxWidth: 380, marginBottom: 18 }}>
        <span style={{ position: "absolute", left: 12, top: 12 }}><Icon name="search" size={16} color={FAINT} /></span>
        <input style={{ ...s.input, paddingLeft: 36 }} placeholder="Search items, people, notes…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {!items ? <div style={{ color: MUTED, padding: 20 }}>Loading…</div> : !shown.length ? (
        <div style={{ ...s.card, textAlign: "center", padding: 40, color: MUTED }}>
          <Icon name="checklist" size={30} color={BORDER} />
          <div style={{ marginTop: 8 }}>{q ? "Nothing matches that search." : tab === "open" && all.length ? "Everything's checked off. Nice work." : "Nothing here yet. Tap Add item."}</div>
        </div>
      ) : groups.map(([cat, list]) => (
        <div key={cat} style={{ marginBottom: 20 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <span style={{ fontWeight: 800, color: INK, fontSize: 15 }}>{cat}</span><span style={{ fontSize: 12, color: FAINT }}>{list.filter((x) => x.status === "done").length}/{list.length}</span>
          </div>
          {list.map((it) => <Row key={it.id} it={it} me={user.id} assignees={(it.assignees || []).map((id) => team.find((p) => p.id === id)).filter(Boolean)} docs={docsFor(it.id)} onToggle={() => setStatus(it, it.status === "done" ? "todo" : "done")} onOpen={() => setEdit(it)} onUpload={() => setUpload({ item: it })} onPriority={() => togglePriority(it)} />)}
        </div>
      ))}

      {edit && <ItemModal it={edit} user={user} team={team} categories={categories} docs={edit.id ? docsFor(edit.id) : []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} onUpload={(it) => setUpload({ item: it })} onDoneChecked={(it) => setUpload({ item: it, justDone: true })} />}
      {upload && <UploadModal item={upload.item} justDone={upload.justDone} user={user} onClose={() => setUpload(null)} onSaved={() => { setUpload(null); load() }} />}
    </div>
  )
}

function Row({ it, me, assignees, docs, onToggle, onOpen, onUpload, onPriority }) {
  const done = it.status === "done", st = STATUS[it.status], due = !done && dueLabel(it.due_date)
  return (
    <div className="lift" style={{ ...s.card, display: "flex", gap: 14, alignItems: "flex-start", padding: "14px 16px", marginBottom: 8, cursor: "pointer", opacity: done ? 0.8 : 1, ...(it.priority && !done ? { borderLeft: `4px solid ${DANGER}` } : {}) }} onClick={onOpen}>
      <button title={done ? "Mark not done" : "Check off as done"} onClick={(e) => { e.stopPropagation(); onToggle() }}
        style={{ flexShrink: 0, width: 30, height: 30, marginTop: 1, borderRadius: 9, border: `2px solid ${done ? G : BORDER}`, background: done ? G : SURFACE, display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>
        {done && <Icon name="check" size={18} color="#fff" />}
      </button>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 800, color: INK, fontSize: 15.5, textDecoration: done ? "line-through" : "none", textDecorationColor: FAINT }}>{it.title}</span>
          {it.priority && !done && <span style={{ ...s.badge(DANGER), display: "inline-flex", alignItems: "center", gap: 4 }}><Icon name="flag" size={11} color={DANGER} />Priority</span>}
          <span style={s.badge(st.color)}>{st.label}</span>
          {due && <span style={s.badge(due.late ? DANGER : MUTED)}>{due.text}</span>}
        </div>
        {it.status === "waiting" && it.waiting_on && <div style={{ fontSize: 13.5, color: WARN, fontWeight: 650, marginTop: 4 }}>Waiting on: {it.waiting_on}</div>}
        {done && it.completed_by_name && <div style={{ fontSize: 12.5, color: MUTED, marginTop: 4 }}>Checked off by {it.completed_by_name.split(" ")[0]} · {short(it.completed_at)}</div>}
        {it.notes && <div style={{ fontSize: 13, color: TEXT, marginTop: 4, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", whiteSpace: "pre-wrap" }}>{it.notes}</div>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, alignItems: "center" }} onClick={(e) => e.stopPropagation()}>
          {assignees.length > 0 && <span title="Assigned to" style={{ ...chipStyle, background: GSOFT, borderColor: G, color: GD }}><Icon name="users" size={13} color={GD} />{assignees.map((p) => (p.id === me ? "You" : p.name.split(" ")[0])).join(", ")}</span>}
          {(it.contacts || []).map((c, i) => (
            <span key={i} style={{ display: "contents" }}>
              {(c.name || c.company) && <Chip icon="contact">{[c.name, c.company].filter(Boolean).join(", ")}</Chip>}
              {c.phone && <a href={`tel:${c.phone}`} style={{ textDecoration: "none" }}><Chip icon="phone">{c.phone}</Chip></a>}
              {c.email && <a href={`mailto:${c.email}`} style={{ textDecoration: "none" }}><Chip icon="mail">{c.email}</Chip></a>}
            </span>
          ))}
          {it.website && <a href={href(it.website)} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}><Chip icon="external">{host(it.website)}</Chip></a>}
          {it.username && <CopyChip label="Username" value={it.username} />}
          {it.has_password && <PasswordChip id={it.id} />}
          {docs.length > 0 && <Chip icon="file">{docs.length} document{docs.length > 1 ? "s" : ""}</Chip>}
          {done && !docs.length && <button style={{ ...s.btnGhost, padding: "4px 8px", fontSize: 12.5, color: GD, display: "flex", alignItems: "center", gap: 5 }} onClick={onUpload}><Icon name="upload" size={13} /> Upload license / confirmation</button>}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
        <button title={it.priority ? "Remove priority" : "Mark as priority"} onClick={(e) => { e.stopPropagation(); onPriority() }}
          style={{ border: `1.5px solid ${it.priority ? DANGER : "transparent"}`, background: it.priority ? DSOFT : "transparent", borderRadius: 9, padding: 6, display: "flex", cursor: "pointer" }}>
          <Icon name="flag" size={17} color={it.priority ? DANGER : FAINT} />
        </button>
        <Icon name="chevron" size={16} color={FAINT} />
      </div>
    </div>
  )
}

const chipStyle = { display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 10px", borderRadius: 999, background: PANEL, border: `1px solid ${BORDER}`, fontSize: 12.5, color: TEXT, fontWeight: 600, maxWidth: "100%" }
function Chip({ icon, children }) {
  return <span style={chipStyle}><Icon name={icon} size={13} color={MUTED} /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{children}</span></span>
}
function CopyChip({ label, value }) {
  const [ok, setOk] = useState(false)
  return (
    <button title={`Copy ${label.toLowerCase()}`} style={{ ...chipStyle, cursor: "pointer" }} onClick={async () => { if (await copyText(value)) { setOk(true); setTimeout(() => setOk(false), 1500) } }}>
      <Icon name={ok ? "check" : "user"} size={13} color={ok ? GD : MUTED} /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ok ? "Copied" : value}</span><Icon name="copy" size={12} color={FAINT} />
    </button>
  )
}

// Masked password: Reveal fetches it from the Vault for 20 seconds; Copy fetches and copies without showing it.
function PasswordChip({ id }) {
  const [pw, setPw] = useState(null); const [msg, setMsg] = useState("")
  useEffect(() => { if (pw == null) return; const t = setTimeout(() => setPw(null), 20000); return () => clearTimeout(t) }, [pw])
  const fetchPw = async () => { const { data, error } = await supabase.rpc("formation_get_password", { p_item: id }); if (error) { setMsg("Couldn't load"); return null } return data || "" }
  const reveal = async () => { if (pw != null) return setPw(null); const p = await fetchPw(); if (p != null) setPw(p) }
  const copy = async () => { const p = pw ?? (await fetchPw()); if (p != null && (await copyText(p))) { setMsg("Copied"); setTimeout(() => setMsg(""), 1500) } }
  return (
    <span style={{ ...chipStyle, paddingRight: 4 }}>
      <Icon name="lock" size={13} color={MUTED} />
      <span style={{ fontFamily: pw != null ? "ui-monospace, monospace" : "inherit", letterSpacing: pw != null ? 0 : 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{msg || (pw != null ? pw : "••••••••")}</span>
      <button title={pw != null ? "Hide" : "Show password"} onClick={reveal} style={{ border: "none", background: "transparent", padding: "2px 4px", cursor: "pointer", display: "flex" }}><Icon name={pw != null ? "eyeoff" : "eye"} size={14} color={MUTED} /></button>
      <button title="Copy password" onClick={copy} style={{ border: "none", background: "transparent", padding: "2px 4px", cursor: "pointer", display: "flex" }}><Icon name="copy" size={13} color={MUTED} /></button>
    </span>
  )
}

function Section({ title, children }) {
  return (
    <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 14, marginTop: 4, marginBottom: 4 }}>
      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 10 }}>{title}</div>
      {children}
    </div>
  )
}
const two = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: "0 12px" }

function ItemModal({ it, user, team, categories, docs, onClose, onSaved, onUpload, onDoneChecked }) {
  const isNew = !it.id
  const [f, setF] = useState({
    title: it.title || "", category: it.category || CATEGORIES[0], status: it.status || "todo", waiting_on: it.waiting_on || "", due_date: it.due_date || "", notes: it.notes || "",
    website: it.website || "", username: it.username || "", priority: !!it.priority,
  })
  const [assignees, setAssignees] = useState(it.assignees || [])
  const blankContact = { name: "", company: "", phone: "", email: "", address: "" }
  const [contacts, setContacts] = useState((it.contacts || []).map((c) => ({ ...blankContact, ...c })))
  const toggleAssignee = (id) => setAssignees((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]))
  const setContact = (i, k, v) => setContacts((l) => l.map((c, j) => (j === i ? { ...c, [k]: v } : c)))
  const [pw, setPw] = useState(""); const [pwMode, setPwMode] = useState(it.has_password ? "keep" : "set"); const [showPw, setShowPw] = useState(false)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("")
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }))

  const openDoc = async (d) => {
    const w = window.open("", "_blank")
    const { data, error } = await supabase.storage.from("resources").createSignedUrl(d.file_path, 3600)
    if (error || !data) { w?.close(); return setErr("Couldn't open that file.") }
    if (w) w.location = data.signedUrl; else window.location.href = data.signedUrl
  }

  const save = async () => {
    setErr("")
    if (!f.title.trim()) return setErr("Give the item a name, e.g. Carson City Business License.")
    const cleanContacts = contacts.map((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, (v || "").trim()]).filter(([, v]) => v))).filter((c) => Object.keys(c).length)
    if (cleanContacts.some((c) => c.email && !/^\S+@\S+\.\S+$/.test(c.email))) return setErr("One of the contact emails doesn't look right.")
    setBusy(true)
    const row = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === "string" ? (v.trim() || null) : v]))
    row.title = f.title.trim(); row.category = f.category.trim() || "Other"
    if (row.status !== "waiting") row.waiting_on = null
    row.assignees = assignees.filter((id) => team.some((p) => p.id === id)); row.contacts = cleanContacts
    let id = it.id
    if (isNew) {
      const { data, error } = await supabase.from("formation_items").insert(row).select("id").single()
      if (error) { setBusy(false); return setErr("Couldn't save. Try again.") }
      id = data.id
    } else {
      const { error } = await supabase.from("formation_items").update(row).eq("id", id)
      if (error) { setBusy(false); return setErr("Couldn't save. Try again.") }
    }
    if ((pwMode === "set" && pw) || pwMode === "remove") {
      const { error } = await supabase.rpc("formation_set_password", { p_item: id, p_password: pwMode === "remove" ? null : pw })
      if (error) { setBusy(false); return setErr("Saved the item, but the password didn't save. Try again.") }
    }
    setBusy(false)
    const newlyDone = row.status === "done" && it.status !== "done"
    onSaved()
    if (newlyDone) onDoneChecked({ ...it, ...row, id })
  }
  const del = async () => {
    if (!window.confirm(`Delete "${it.title}" from the checklist? Its saved password is deleted too. Uploaded documents stay in Resources.`)) return
    const { error } = await supabase.from("formation_items").delete().eq("id", it.id)
    if (error) return setErr("Couldn't delete it.")
    onSaved()
  }

  return (
    <Modal title={isNew ? "Add checklist item" : "Checklist item"} onClose={onClose} width={620}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={s.field}><label style={s.label}>Item</label><input style={s.input} value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Carson City Business License" autoFocus={isNew} /></div>
      <div style={s.field}><label style={s.label}>Status</label>
        <div style={{ display: "flex", gap: 6 }}>
          {Object.entries(STATUS).map(([k, v]) => <button key={k} onClick={() => set("status", k)} style={{ ...s.btnSecondary, flex: 1, padding: "9px 10px", background: f.status === k ? (k === "waiting" ? WSOFT : k === "done" ? GSOFT : PANEL) : SURFACE, color: f.status === k ? v.color : TEXT, borderColor: f.status === k ? v.color : BORDER, fontWeight: f.status === k ? 800 : 600 }}>{k === "done" && "✓ "}{v.label}</button>)}
        </div>
      </div>
      <button onClick={() => set("priority", !f.priority)} style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 7, marginBottom: 15, background: f.priority ? DSOFT : SURFACE, color: f.priority ? DANGER : TEXT, borderColor: f.priority ? DANGER : BORDER, fontWeight: f.priority ? 800 : 600 }}>
        <Icon name="flag" size={15} color={f.priority ? DANGER : MUTED} />{f.priority ? "Priority" : "Mark as priority"}
      </button>
      {f.status === "waiting" && <div style={s.field}><label style={s.label}>Waiting on</label><input style={s.input} value={f.waiting_on} onChange={(e) => set("waiting_on", e.target.value)} placeholder="e.g. Contractor number from NSCB" /></div>}
      <div style={two}>
        <div style={s.field}><label style={s.label}>Group</label><input style={s.input} list="formation-cats" value={f.category} onChange={(e) => set("category", e.target.value)} /><datalist id="formation-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></div>
        <div style={s.field}><label style={s.label}>Due date (optional)</label><input type="date" style={s.input} value={f.due_date} onChange={(e) => set("due_date", e.target.value)} /></div>
      </div>
      <div style={s.field}><label style={s.label}>Notes</label><textarea style={s.textarea} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Account numbers, what's been submitted, next step…" /></div>

      <div style={s.field}><label style={s.label}>Assigned to (pick one or more)</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {team.map((p) => { const on = assignees.includes(p.id); return (
            <button key={p.id} onClick={() => toggleAssignee(p.id)} style={{ ...s.btnSecondary, padding: "6px 12px", fontSize: 13, display: "flex", alignItems: "center", gap: 5, background: on ? GSOFT : SURFACE, color: on ? GD : TEXT, borderColor: on ? G : BORDER }}>
              {on && <Icon name="check" size={13} color={GD} />}{p.id === user.id ? "Me" : p.name.split(" ")[0]}
            </button>) })}
        </div>
        {assignees.some((id) => id !== user.id && !(it.assignees || []).includes(id)) && <div style={{ fontSize: 12, color: MUTED, marginTop: 6 }}>Anyone you add gets a notification.</div>}
      </div>

      <Section title="Outside contacts (who's handling it)">
        {contacts.map((c, i) => (
          <div key={i} style={{ border: `1px solid ${BORDER}`, borderRadius: 12, padding: "12px 12px 0", marginBottom: 10, position: "relative" }}>
            <button title="Remove contact" onClick={() => setContacts((l) => l.filter((_, j) => j !== i))} style={{ position: "absolute", right: 6, top: 6, border: "none", background: "transparent", padding: 4, display: "flex" }}><Icon name="x" size={15} color={MUTED} /></button>
            <div style={two}>
              <div style={s.field}><label style={s.label}>Name</label><input style={s.input} value={c.name} onChange={(e) => setContact(i, "name", e.target.value)} placeholder="e.g. our accountant" /></div>
              <div style={s.field}><label style={s.label}>Company / role</label><input style={s.input} value={c.company} onChange={(e) => setContact(i, "company", e.target.value)} placeholder="e.g. CPA firm" /></div>
              <div style={s.field}><label style={s.label}>Phone</label><input style={s.input} type="tel" inputMode="tel" value={c.phone} onChange={(e) => setContact(i, "phone", e.target.value)} /></div>
              <div style={s.field}><label style={s.label}>Email</label><input style={s.input} type="email" inputMode="email" value={c.email} onChange={(e) => setContact(i, "email", e.target.value)} /></div>
            </div>
            <div style={s.field}><label style={s.label}>Address</label><input style={s.input} value={c.address} onChange={(e) => setContact(i, "address", e.target.value)} placeholder="Street, city, state ZIP" /></div>
          </div>
        ))}
        <button style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 6, marginBottom: 12 }} onClick={() => setContacts((l) => [...l, { ...blankContact }])}><Icon name="plus" size={14} /> {contacts.length ? "Add another contact" : "Add a contact"}</button>
      </Section>

      <Section title="Website & login">
        <div style={s.field}><label style={s.label}>Website</label><input style={s.input} inputMode="url" value={f.website} onChange={(e) => set("website", e.target.value)} placeholder="e.g. carson.org/business-license" /></div>
        <div style={two}>
          <div style={s.field}><label style={s.label}>Username</label><input style={s.input} value={f.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" /></div>
          <div style={s.field}><label style={s.label}>Password</label>
            {pwMode === "keep" ? (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <PasswordChip id={it.id} />
                <button style={{ ...s.btnGhost, padding: "6px 8px" }} onClick={() => setPwMode("set")}>Change</button>
                <button style={{ ...s.btnGhost, padding: "6px 8px", color: DANGER }} onClick={() => setPwMode("remove")}>Remove</button>
              </div>
            ) : pwMode === "remove" ? (
              <div style={{ fontSize: 13, color: DANGER, padding: "10px 0" }}>Password will be removed when you save. <button style={{ ...s.btnGhost, padding: "2px 6px" }} onClick={() => setPwMode("keep")}>Undo</button></div>
            ) : (
              <div style={{ position: "relative" }}>
                <input style={{ ...s.input, paddingRight: 40 }} type={showPw ? "text" : "password"} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" placeholder={it.has_password ? "New password" : ""} />
                <button title={showPw ? "Hide" : "Show"} onClick={() => setShowPw((v) => !v)} style={{ position: "absolute", right: 6, top: 6, border: "none", background: "transparent", padding: 6, display: "flex" }}><Icon name={showPw ? "eyeoff" : "eye"} size={16} color={MUTED} /></button>
              </div>
            )}
          </div>
        </div>
        <div style={{ fontSize: 12, color: MUTED, marginTop: -6, marginBottom: 10, display: "flex", gap: 6, alignItems: "center" }}><Icon name="lock" size={12} color={MUTED} /> Passwords are encrypted and only the formation team can see them.</div>
      </Section>

      {!isNew && (
        <Section title="Documents">
          {docs.length ? docs.map((d) => (
            <div key={d.id} onClick={() => openDoc(d)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", border: `1px solid ${BORDER}`, borderRadius: 10, marginBottom: 6, cursor: "pointer" }}>
              <Icon name="file" size={16} color={GD} /><div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 700, fontSize: 13.5, color: INK, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.file_name}</div><div style={{ fontSize: 12, color: MUTED }}>{d.description}</div></div><Icon name="external" size={14} color={FAINT} />
            </div>
          )) : <div style={{ fontSize: 13, color: MUTED, marginBottom: 8 }}>No documents yet. Upload the license, confirmation, or invoice once it's issued.</div>}
          <button style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }} onClick={() => onUpload(it)}><Icon name="upload" size={14} /> Upload document</button>
          <div style={{ fontSize: 12, color: MUTED, marginBottom: 6 }}>Uploads are filed in Resources → {DOC_FOLDER}.</div>
        </Section>
      )}

      {!isNew && <div style={{ fontSize: 12, color: FAINT, margin: "10px 0 4px" }}>{it.updated_by_name ? `Last updated by ${it.updated_by_name} · ${short(it.updated_at)}` : `Added ${short(it.created_at)}`}</div>}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
        <div>{!isNew && user.is_super && <button style={{ ...s.btnGhost, color: DANGER }} onClick={del}>Delete</button>}</div>
        <div style={{ display: "flex", gap: 10 }}>
          <button style={s.btnSecondary} onClick={onClose}>Cancel</button>
          <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy} onClick={save}>{busy ? "Saving…" : isNew ? "Add item" : "Save"}</button>
        </div>
      </div>
    </Modal>
  )
}

// Files a document in Resources as YYYY_MM_DD_<name>.<ext>, linked to the checklist item.
function UploadModal({ item, justDone, user, onClose, onSaved }) {
  const [type, setType] = useState("License"); const [name, setName] = useState(item.title); const [nameTouched, setNameTouched] = useState(false)
  const [date, setDate] = useState(todayLocal()); const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("")
  const pickType = (t) => { setType(t); if (!nameTouched) setName(t === "License" || t === "Other" ? item.title : `${item.title} ${t}`) }
  const extOf = (fn) => { const m = /\.([A-Za-z0-9]{1,6})$/.exec(fn || ""); return m ? `.${m[1].toLowerCase()}` : "" }
  const base = docBaseName(date || todayLocal(), name || item.title)
  const fileName = `${base}${extOf(file?.name)}`

  const save = async () => {
    setErr("")
    if (!file) return setErr("Choose the file to upload (PDF or a photo works).")
    if (!name.trim()) return setErr("Give the document a name.")
    if (file.size > 50 * 1048576) return setErr("Files must be under 50 MB.")
    setBusy(true)
    // Keep the exact name; if it's taken, add _2, _3…
    let path = "", finalName = fileName
    for (let n = 1; n <= 20; n++) {
      finalName = n === 1 ? fileName : `${base}_${n}${extOf(file.name)}`
      path = `formation/${finalName}`
      const { error } = await supabase.storage.from("resources").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false })
      if (!error) break
      if (!/exist|duplicate|409/i.test(`${error.message} ${error.statusCode || ""}`) || n === 20) { setBusy(false); return setErr("Upload failed. Check the file and try again.") }
    }
    const { error } = await supabase.from("resources").insert({
      kind: "file", category: DOC_FOLDER, title: finalName.replace(/\.[^.]+$/, ""), description: `${type} · ${item.title}`,
      file_path: path, file_name: finalName, file_size: file.size, restricted: true, formation_item_id: item.id,
      created_by: user.id, created_by_name: user.name,
    })
    setBusy(false)
    if (error) { await supabase.storage.from("resources").remove([path]); return setErr("Couldn't file it in Resources. Try again.") }
    onSaved()
  }

  return (
    <Modal title={justDone ? "Nice, it's checked off" : "Upload document"} onClose={onClose} width={520}>
      {justDone && <div style={{ fontSize: 14, color: TEXT, marginBottom: 14 }}>Upload the license, confirmation, or invoice for <b>{item.title}</b> now? It's filed in Resources automatically. You can also do it later from the item.</div>}
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={s.field}><label style={s.label}>What is it?</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{DOC_TYPES.map((t) => <button key={t} onClick={() => pickType(t)} style={{ ...s.btnSecondary, padding: "6px 12px", fontSize: 13, background: type === t ? GSOFT : SURFACE, color: type === t ? GD : TEXT, borderColor: type === t ? G : BORDER }}>{t}</button>)}</div>
      </div>
      <div style={two}>
        <div style={s.field}><label style={s.label}>Name</label><input style={s.input} value={name} onChange={(e) => { setName(e.target.value); setNameTouched(true) }} /></div>
        <div style={s.field}><label style={s.label}>Date</label><input type="date" style={s.input} value={date} onChange={(e) => setDate(e.target.value)} /></div>
      </div>
      <div style={s.field}><label style={s.label}>File</label>
        <label style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}><Icon name="upload" size={14} /> {file ? file.name : "Choose file or take a photo"}<input type="file" accept="application/pdf,image/*,.doc,.docx" style={{ display: "none" }} onChange={(e) => setFile(e.target.files?.[0] || null)} /></label>
      </div>
      <div style={{ background: PANEL, border: `1px solid ${BORDER}`, borderRadius: 10, padding: "10px 12px", fontSize: 13, color: TEXT, marginBottom: 16 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: MUTED, textTransform: "uppercase", letterSpacing: ".5px", marginBottom: 4 }}>Saves as</div>
        <div style={{ fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{DOC_FOLDER} / {fileName}{!file && ".pdf"}</div>
      </div>
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
        <button style={s.btnSecondary} onClick={onClose}>{justDone ? "Later" : "Cancel"}</button>
        <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy} onClick={save}>{busy ? "Uploading…" : "Upload & file"}</button>
      </div>
    </Modal>
  )
}
