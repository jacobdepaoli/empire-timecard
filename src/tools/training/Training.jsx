// ─── Training: courses -> lessons, files on every page, quizzes, and progress for admins ──────
// #/training                 my courses + training library
// #/training/c/<id>          a course: lessons, files, who's done (admins)
// #/training/l/<id>          a lesson: reading, video, files, quiz, mark complete
// #/training/progress        admins: everyone x every course; click a person or a course for detail
// Database: supabase/training.sql. Quiz answers are graded on the server (submit_training_quiz);
// progress is only written by training_mark / submit_training_quiz.
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, PANEL, DANGER, DSOFT, WARN, WSOFT, SURFACE } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"
import { go } from "../../router.js"
import Hours from "./Hours.jsx"

const BUCKET = "training"
const MAX_MB = 2048   // the training bucket allows 2 GB per file (the project's storage setting has to allow it too)
const sizeLabel = (mb) => (mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`)
// Upload straight to Storage with XMLHttpRequest so big files (videos) show a progress bar.
async function uploadWithProgress(path, file, onPct) {
  const { data: { session } } = await supabase.auth.getSession()
  const url = `${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`
  return new Promise((resolve) => {
    const x = new XMLHttpRequest()
    x.open("POST", url)
    x.setRequestHeader("Authorization", `Bearer ${session?.access_token || ""}`)
    x.setRequestHeader("apikey", import.meta.env.VITE_SUPABASE_ANON_KEY)
    x.setRequestHeader("Content-Type", file.type || "application/octet-stream")
    x.setRequestHeader("x-upsert", "false")
    x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((100 * e.loaded) / e.total))
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) return resolve({ error: null })
      let msg = x.statusText || `Error ${x.status}`
      try { const j = JSON.parse(x.responseText); msg = j.message || j.error || msg } catch { /* */ }
      if (x.status === 413 || /maximum allowed size|too large|exceeded/i.test(msg)) msg = "The file is bigger than the storage limit allows. Raise the upload limit in Supabase (Storage → Settings) and try again."
      resolve({ error: { message: msg } })
    }
    x.onerror = () => resolve({ error: { message: "The connection dropped. Check your internet and try again." } })
    x.send(file)
  })
}
const AUDIENCE = { everyone: "Everyone", apprentices: "Apprentices", journeymen: "Journeymen", people: "Specific people" }
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`)
const fmtDate = (iso) => iso ? new Date(String(iso).length === 10 ? iso + "T12:00:00" : iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : ""
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const isQuiz = (l) => Array.isArray(l?.quiz) && l.quiz.length > 0
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0)

// Same rule as training_for_me() in the database.
export const assigned = (c, e) => !!e && e.active !== false && (c.audience === "everyone" || (c.audience === "apprentices" && /apprentice/i.test(e.role || "")) || (c.audience === "journeymen" && /journeym/i.test(e.role || "")) || (c.audience === "people" && (c.people || []).includes(e.id)))

// ─── tiny markdown: # headings, - / 1. lists, **bold**, *italic*, [text](url), bare links ─────
function Markdown({ text }) {
  const html = useMemo(() => {
    const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    const inline = (t) => esc(t)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
    const out = []; let list = null, para = []
    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join("<br>")}</p>`); para = [] } }
    const flushList = () => { if (list) { out.push(`<${list.t}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.t}>`); list = null } }
    for (const raw of String(text || "").split(/\r?\n/)) {
      const line = raw.trimEnd()
      let m
      if (!line.trim()) { flushPara(); flushList(); continue }
      if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) { flushPara(); flushList(); out.push(`<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`); continue }
      if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) { flushPara(); if (list?.t !== "ul") { flushList(); list = { t: "ul", items: [] } } list.items.push(m[1]); continue }
      if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) { flushPara(); if (list?.t !== "ol") { flushList(); list = { t: "ol", items: [] } } list.items.push(m[1]); continue }
      flushList(); para.push(line)
    }
    flushPara(); flushList()
    return out.join("")
  }, [text])
  return <div className="tr-md" style={{ fontSize: 15, lineHeight: 1.65, color: TEXT }} dangerouslySetInnerHTML={{ __html: html }} />
}
const MD_CSS = `.tr-md h3{font-size:20px;margin:18px 0 8px;color:var(--ink,${INK})}.tr-md h4{font-size:17px;margin:16px 0 6px}.tr-md h5{font-size:15px;margin:14px 0 6px}.tr-md p{margin:0 0 12px}.tr-md ul,.tr-md ol{margin:0 0 12px 22px;padding:0}.tr-md li{margin:3px 0}.tr-md a{color:${GD};font-weight:600}`

// Video: YouTube / Vimeo links embed, direct video files play, anything else is a link.
function Video({ url }) {
  const u = String(url || "").trim()
  if (!u) return null
  const yt = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/.exec(u)?.[1]
  const vm = /vimeo\.com\/(?:video\/)?(\d+)/.exec(u)?.[1]
  const src = yt ? `https://www.youtube-nocookie.com/embed/${yt}` : vm ? `https://player.vimeo.com/video/${vm}` : null
  if (src) return <div style={{ position: "relative", paddingTop: "56.25%", borderRadius: 12, overflow: "hidden", background: "#000", marginBottom: 16 }}><iframe title="Lesson video" src={src} allow="accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0 }} /></div>
  if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(u)) return <video src={u} controls style={{ width: "100%", borderRadius: 12, marginBottom: 16, background: "#000" }} />
  return <a href={u} target="_blank" rel="noopener" style={{ ...s.btnSecondary, display: "inline-flex", gap: 6, alignItems: "center", marginBottom: 16, textDecoration: "none" }}><Icon name="play" size={15} /> Watch the video</a>
}

const Bar = ({ value, color = G }) => (
  <div style={{ height: 8, background: PANEL, borderRadius: 99, overflow: "hidden" }}><div style={{ width: `${Math.min(100, value)}%`, height: "100%", background: value >= 100 ? G : color, borderRadius: 99, transition: "width .3s" }} /></div>
)
const Crumbs = ({ items }) => (
  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: MUTED, marginBottom: 10 }}>
    {items.map(([label, path], i) => <span key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>{i > 0 && <span style={{ color: FAINT }}>/</span>}{path != null ? <button style={{ ...s.btnGhost, padding: 0, fontSize: 13, color: GD, fontWeight: 700 }} onClick={() => go(path)}>{label}</button> : <span>{label}</span>}</span>)}
  </div>
)

export default function Training({ user, route }) {
  const [, kind, id] = route
  return <>
    <style>{MD_CSS}</style>
    {kind === "c" && id ? <CoursePage key={id} id={id} user={user} />
      : kind === "l" && id ? <LessonPage key={id} id={id} user={user} />
      : kind === "progress" && user.is_admin ? <ProgressPage user={user} sel={id} />
      : kind === "hours" ? <Hours user={user} empId={id} />
      : <Home user={user} />}
  </>
}

// ─── data ──────────────────────────────────────────────────────────────────────
async function loadAll() {
  const [c, l, p] = await Promise.all([
    supabase.from("training_courses").select("*").order("sort").order("created_at"),
    supabase.from("training_lessons").select("id,course_id,title,quiz,published,sort").order("sort").order("created_at"),
    supabase.from("training_progress").select("*"),
  ])
  return { courses: c.data || [], lessons: l.data || [], progress: p.data || [], error: c.error || l.error || p.error }
}
// Completion for one person across a course: counts published lessons only.
function courseStats(course, lessons, progress, empId) {
  const ls = lessons.filter((l) => l.course_id === course.id && l.published)
  const mine = progress.filter((p) => p.employee_id === empId && p.course_id === course.id)
  const done = ls.filter((l) => mine.some((p) => p.lesson_id === l.id && p.completed_at)).length
  const last = mine.reduce((a, p) => (p.updated_at > a ? p.updated_at : a), "")
  return { total: ls.length, done, pct: pct(done, ls.length), started: mine.length > 0, last, complete: ls.length > 0 && done === ls.length }
}

// ─── files on any page ─────────────────────────────────────────────────────────
function Files({ user, courseId = null, lessonId = null, title = "Files" }) {
  const [files, setFiles] = useState([]); const [busy, setBusy] = useState(""); const [err, setErr] = useState("")
  const load = async () => {
    let q = supabase.from("training_files").select("*").order("created_at")
    q = lessonId ? q.eq("lesson_id", lessonId) : courseId ? q.eq("course_id", courseId).is("lesson_id", null) : q.is("course_id", null).is("lesson_id", null)
    const { data } = await q; setFiles(data || [])
  }
  useEffect(() => { load() }, [courseId, lessonId])
  const upload = async (list) => {
    setErr("")
    const arr = [...(list || [])]
    for (const [i, f] of arr.entries()) {
      if (f.size > MAX_MB * 1048576) { setErr(`${f.name} is over ${sizeLabel(MAX_MB)}. For very long videos, upload to YouTube (unlisted) and paste the link into the lesson.`); continue }
      const label = arr.length > 1 ? `${i + 1} of ${arr.length}` : kb(f.size)
      setBusy(`Uploading ${label}…`)
      const path = `${lessonId ? "lessons/" + lessonId : courseId ? "courses/" + courseId : "library"}/${crypto.randomUUID()}-${f.name.replace(/[^\w.\-]+/g, "_")}`
      const up = await uploadWithProgress(path, f, (p) => setBusy(`Uploading ${label} · ${p}%`))
      if (up.error) { setErr(`Couldn't upload ${f.name}: ${up.error.message}`); continue }
      const { error } = await supabase.from("training_files").insert({ course_id: courseId, lesson_id: lessonId, title: f.name.replace(/\.[^.]+$/, ""), file_path: path, file_name: f.name, file_size: f.size, file_type: f.type || "", created_by: user.id })
      if (error) { await supabase.storage.from(BUCKET).remove([path]); setErr(`Couldn't save ${f.name}: ${error.message}`) }
    }
    setBusy(""); load()
  }
  const open = async (f) => {
    const w = window.open("", "_blank")
    const { data } = await supabase.storage.from(BUCKET).createSignedUrl(f.file_path, 3600)
    if (!data) { w?.close(); return alert("Couldn't open that file.") }
    if (w) w.location = data.signedUrl; else location.href = data.signedUrl
  }
  const rename = async (f) => { const t = window.prompt("File title", f.title || f.file_name); if (t == null) return; await supabase.from("training_files").update({ title: t.trim() || f.file_name }).eq("id", f.id); load() }
  const remove = async (f) => { if (!window.confirm(`Remove ${f.title || f.file_name}?`)) return; await supabase.storage.from(BUCKET).remove([f.file_path]); await supabase.from("training_files").delete().eq("id", f.id); load() }
  if (!files.length && !user.is_admin) return null
  return (
    <div style={s.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: files.length ? 10 : 0 }}>
        <div style={{ fontWeight: 800, color: INK }}>{title} {files.length > 0 && <span style={{ color: FAINT, fontWeight: 600, fontSize: 13 }}>{files.length}</span>}</div>
        {user.is_admin && <label style={{ ...s.btnSecondary, padding: "7px 12px", fontSize: 13, cursor: busy ? "wait" : "pointer", display: "inline-flex", gap: 6, alignItems: "center" }}><Icon name="upload" size={14} />{busy || "Upload"}<input type="file" multiple hidden disabled={!!busy} onChange={(e) => { upload(e.target.files); e.target.value = "" }} /></label>}
      </div>
      {err && <div style={s.alert("error")}>{err}</div>}
      {!files.length && user.is_admin && <div style={{ fontSize: 13, color: FAINT, marginTop: 6 }}>PDFs, code pages, photos, videos (up to {sizeLabel(MAX_MB)}), worksheets. Save PowerPoints as PDF so they open on phones.</div>}
      {files.map((f) => (
        <div key={f.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 0", borderTop: `1px solid ${BORDER}` }}>
          <span style={{ ...s.badge(GD, GSOFT), minWidth: 42, textAlign: "center" }}>{(f.file_name.split(".").pop() || "file").slice(0, 4).toUpperCase()}</span>
          <button onClick={() => open(f)} style={{ ...s.btnGhost, padding: 0, flex: 1, minWidth: 0, textAlign: "left", fontWeight: 700, color: INK, fontSize: 14, overflowWrap: "anywhere" }}>{f.title || f.file_name}</button>
          <span style={{ fontSize: 12, color: FAINT }}>{kb(f.file_size)}</span>
          {user.is_admin && <><button style={{ ...s.btnGhost, padding: 4 }} title="Rename" onClick={() => rename(f)}><Icon name="edit" size={14} /></button><button style={{ ...s.btnGhost, padding: 4, color: DANGER }} title="Remove" onClick={() => remove(f)}><Icon name="trash" size={14} /></button></>}
        </div>
      ))}
    </div>
  )
}

// ─── Home ──────────────────────────────────────────────────────────────────────
function Home({ user }) {
  const [d, setD] = useState(null); const [edit, setEdit] = useState(null)
  const load = async () => setD(await loadAll())
  useEffect(() => { load() }, [])
  if (!d) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const mineAll = d.courses.filter((c) => user.is_admin ? true : c.published)
  const forMe = mineAll.filter((c) => c.published && assigned(c, user))
  const others = user.is_admin ? mineAll.filter((c) => !forMe.includes(c)) : []
  const card = (c) => {
    const st = courseStats(c, d.lessons, d.progress, user.id)
    const overdue = c.due_date && c.due_date < todayISO() && !st.complete && assigned(c, user)
    return (
      <div key={c.id} className="lift" onClick={() => go(`training/c/${c.id}`)} style={{ ...s.card, marginBottom: 0, cursor: "pointer", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: GSOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name="book" size={20} color={GD} /></div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, color: INK, lineHeight: 1.3 }}>{c.title}</div>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 5 }}>
              {!c.published && <span style={s.badge(WARN, WSOFT)}>Draft</span>}
              {c.required && <span style={s.badge(DANGER, DSOFT)}>Required</span>}
              {user.is_admin && <span style={s.badge(MUTED)}>{c.audience === "people" ? `${(c.people || []).length} people` : AUDIENCE[c.audience]}</span>}
              {c.due_date && <span style={s.badge(overdue ? DANGER : MUTED, overdue ? DSOFT : undefined)}>{overdue ? "Overdue · " : "Due "}{fmtDate(c.due_date)}</span>}
            </div>
          </div>
        </div>
        {assigned(c, user) && c.published ? <>
          <Bar value={st.pct} />
          <div style={{ fontSize: 12.5, color: MUTED }}>{st.total ? (st.complete ? "Complete ✓" : `${st.done} of ${st.total} lessons done`) : "No lessons yet"}</div>
        </> : <div style={{ fontSize: 12.5, color: MUTED }}>{d.lessons.filter((l) => l.course_id === c.id).length} lessons</div>}
      </div>
    )
  }
  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Training</div><div style={s.pageSub}>Curriculum, lessons, and resources for apprentices and journeymen.</div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={{ ...s.btnSecondary, padding: "10px 14px", display: "flex", gap: 6, alignItems: "center" }} onClick={() => go("training/hours")}><Icon name="clock" size={15} /> {user.is_admin ? "Hours log" : "My hours"}</button>
          {user.is_admin && <button style={{ ...s.btnSecondary, padding: "10px 14px", display: "flex", gap: 6, alignItems: "center" }} onClick={() => go("training/progress")}><Icon name="users" size={15} /> Progress</button>}
          {user.is_admin && <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", display: "flex", alignItems: "center", gap: 6 }} onClick={() => setEdit({})}><Icon name="plus" size={15} color="#fff" /> New course</button>}
        </div>
      </div>
      {d.error && <div style={s.alert("error")}>{d.error.message}</div>}
      <div style={{ fontWeight: 800, color: INK, marginBottom: 10 }}>{user.is_admin ? "Courses you're in" : "My training"}</div>
      {!forMe.length && <div style={{ ...s.card, textAlign: "center", color: MUTED, padding: 30 }}>{user.is_admin ? "No published courses include you yet." : "Nothing assigned yet. New curriculum shows up here when it's posted."}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))", gap: 12, marginBottom: 22 }}>{forMe.map(card)}</div>
      {others.length > 0 && <>
        <div style={{ fontWeight: 800, color: INK, marginBottom: 10 }}>All courses <span style={{ fontWeight: 600, color: FAINT, fontSize: 13 }}>(drafts and courses for others)</span></div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))", gap: 12, marginBottom: 22 }}>{others.map(card)}</div>
      </>}
      <Files user={user} title="Training library" />
      {edit && <CourseEditor course={edit} user={user} onClose={() => setEdit(null)} onSaved={(id) => { setEdit(null); id ? go(`training/c/${id}`) : load() }} />}
    </div>
  )
}

// ─── Course editor (admins) ────────────────────────────────────────────────────
function CourseEditor({ course, user, onClose, onSaved }) {
  const [f, setF] = useState({ title: "", description: "", audience: "apprentices", people: [], required: false, due_date: "", published: false, ...course, due_date: course.due_date || "" })
  const [emps, setEmps] = useState([]); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false)
  useEffect(() => { supabase.from("employees").select("id,name,role,active").eq("active", true).order("name").then(({ data }) => setEmps(data || [])) }, [])
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  const save = async () => {
    if (!f.title.trim()) return setErr("Give the course a title.")
    if (f.audience === "people" && !f.people.length) return setErr("Pick at least one person, or choose a group.")
    setBusy(true)
    const row = { title: f.title.trim(), description: f.description, audience: f.audience, people: f.audience === "people" ? f.people : [], required: f.required, due_date: f.due_date || null, published: f.published, updated_at: new Date().toISOString() }
    const r = course.id ? await supabase.from("training_courses").update(row).eq("id", course.id).select("id").single() : await supabase.from("training_courses").insert({ ...row, created_by: user.id }).select("id").single()
    setBusy(false)
    if (r.error) return setErr(r.error.message)
    onSaved(course.id ? null : r.data.id)
  }
  const reach = emps.filter((e) => assigned({ ...f }, e))
  return (
    <Modal title={course.id ? "Edit course" : "New course"} onClose={onClose} width={620}>
      <div style={s.field}><label style={s.label}>Title</label><input style={s.input} value={f.title} onChange={(e) => set("title")(e.target.value)} placeholder="e.g. Year 1: Electrical Theory & Safety" autoFocus /></div>
      <div style={s.field}><label style={s.label}>Description (shown at the top of the course)</label><textarea style={{ ...s.textarea, minHeight: 90 }} value={f.description} onChange={(e) => set("description")(e.target.value)} placeholder="What this covers and what's expected. Supports **bold**, - bullets, # headings, and links." /></div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div style={{ ...s.field, flex: "1 1 200px" }}><label style={s.label}>Who it's for</label>
          <select style={s.input} value={f.audience} onChange={(e) => set("audience")(e.target.value)}>{Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div style={{ ...s.field, flex: "1 1 160px" }}><label style={s.label}>Due date (optional)</label><input type="date" style={s.input} value={f.due_date} onChange={(e) => set("due_date")(e.target.value)} /></div>
      </div>
      {f.audience === "people" && <div style={{ ...s.field, maxHeight: 200, overflow: "auto", border: `1px solid ${BORDER}`, borderRadius: 10, padding: 8 }}>
        {emps.map((e) => <label key={e.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 2px", fontSize: 14, cursor: "pointer" }}><input type="checkbox" checked={f.people.includes(e.id)} onChange={(ev) => set("people")(ev.target.checked ? [...f.people, e.id] : f.people.filter((x) => x !== e.id))} />{e.name} <span style={{ color: FAINT, fontSize: 12 }}>{e.role}</span></label>)}
      </div>}
      <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 12 }}>Goes to {reach.length} {reach.length === 1 ? "person" : "people"}{reach.length ? `: ${reach.map((e) => e.name.split(" ")[0]).join(", ")}` : ""}. Matches the role on each person's profile ("Apprentice", "Journeyman").</div>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, marginBottom: 8, cursor: "pointer" }}><input type="checkbox" checked={f.required} onChange={(e) => set("required")(e.target.checked)} /> Required</label>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, marginBottom: 14, cursor: "pointer" }}><input type="checkbox" checked={f.published} onChange={(e) => set("published")(e.target.checked)} /> Published (people can see it). Leave off while you build it.</label>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <button style={s.btnSecondary} onClick={onClose}>Cancel</button>
        <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </Modal>
  )
}

// ─── Course page ───────────────────────────────────────────────────────────────
function CoursePage({ id, user }) {
  const [d, setD] = useState(null); const [edit, setEdit] = useState(false); const [lessonEdit, setLessonEdit] = useState(null); const [emps, setEmps] = useState([])
  const load = async () => setD(await loadAll())
  useEffect(() => { load(); if (user.is_admin) supabase.from("employees").select("id,name,role,active,photo_url").eq("active", true).order("name").then(({ data }) => setEmps(data || [])) }, [id])
  if (!d) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const c = d.courses.find((x) => x.id === id)
  if (!c) return <div style={s.card}><Crumbs items={[["Training", "training"]]} />This course isn't available. It may be unpublished or not assigned to you.</div>
  const lessons = d.lessons.filter((l) => l.course_id === id && (user.is_admin || l.published))
  const st = courseStats(c, d.lessons, d.progress, user.id)
  const doneSet = new Set(d.progress.filter((p) => p.employee_id === user.id && p.completed_at).map((p) => p.lesson_id))
  const nextUp = lessons.find((l) => l.published && !doneSet.has(l.id))
  const move = async (l, dir) => {
    const i = lessons.indexOf(l), j = i + dir; if (j < 0 || j >= lessons.length) return
    const order = [...lessons]; [order[i], order[j]] = [order[j], order[i]]
    await Promise.all(order.map((x, k) => supabase.from("training_lessons").update({ sort: k }).eq("id", x.id))); load()
  }
  const del = async () => {
    if (!window.confirm(`Delete "${c.title}", its ${lessons.length} lessons, files and everyone's progress? This can't be undone.`)) return
    const { data: fs } = await supabase.from("training_files").select("file_path").or(`course_id.eq.${id},lesson_id.in.(${lessons.map((l) => l.id).join(",") || "00000000-0000-0000-0000-000000000000"})`)
    if (fs?.length) await supabase.storage.from(BUCKET).remove(fs.map((x) => x.file_path))
    await supabase.from("training_courses").delete().eq("id", id); go("training")
  }
  const people = emps.filter((e) => assigned(c, e))
  return (
    <div>
      <Crumbs items={[["Training", "training"], [c.title]]} />
      <div style={s.pageHeader}>
        <div style={{ minWidth: 0 }}>
          <div style={s.pageTitle}>{c.title}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
            {!c.published && <span style={s.badge(WARN, WSOFT)}>Draft: only admins see it</span>}
            {c.required && <span style={s.badge(DANGER, DSOFT)}>Required</span>}
            {user.is_admin && <span style={s.badge(MUTED)}>For: {c.audience === "people" ? `${(c.people || []).length} people` : AUDIENCE[c.audience]}</span>}
            {c.due_date && <span style={s.badge(MUTED)}>Due {fmtDate(c.due_date)}</span>}
          </div>
        </div>
        {user.is_admin && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={s.btnSecondary} onClick={() => setEdit(true)}>Edit course</button>
          {!c.published && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px" }} onClick={async () => { await supabase.from("training_courses").update({ published: true }).eq("id", id); load() }}>Publish</button>}
          <button style={s.btnDanger} onClick={del}>Delete</button>
        </div>}
      </div>
      {c.description && <div style={s.card}><Markdown text={c.description} /></div>}
      {assigned(c, user) && c.published && st.total > 0 && <div style={{ ...s.card, display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 220px" }}><Bar value={st.pct} /><div style={{ fontSize: 13, color: MUTED, marginTop: 6 }}>{st.complete ? "You've completed this course ✓" : `${st.done} of ${st.total} lessons done`}</div></div>
        {nextUp && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px" }} onClick={() => go(`training/l/${nextUp.id}`)}>{st.started ? "Continue" : "Start"}: {nextUp.title}</button>}
      </div>}
      <div style={s.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div style={{ fontWeight: 800, color: INK }}>Lessons</div>
          {user.is_admin && <button style={{ ...s.btnSecondary, padding: "7px 12px", fontSize: 13 }} onClick={() => setLessonEdit({ course_id: id, sort: lessons.length })}>+ Add lesson</button>}
        </div>
        {!lessons.length && <div style={{ color: MUTED, fontSize: 14 }}>{user.is_admin ? "No lessons yet. Add the first one." : "Lessons are coming soon."}</div>}
        {lessons.map((l, i) => {
          const done = doneSet.has(l.id), prog = d.progress.find((p) => p.employee_id === user.id && p.lesson_id === l.id)
          return (
            <div key={l.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "10px 0", borderTop: `1px solid ${BORDER}` }}>
              <span style={{ width: 26, height: 26, borderRadius: 99, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, background: done ? G : PANEL, color: done ? "#fff" : MUTED, fontSize: 12, fontWeight: 800 }}>{done ? "✓" : i + 1}</span>
              <button onClick={() => go(`training/l/${l.id}`)} style={{ ...s.btnGhost, padding: 0, flex: 1, minWidth: 0, textAlign: "left", fontSize: 15, fontWeight: 700, color: INK }}>{l.title}</button>
              {isQuiz(l) && <span style={s.badge(GD, GSOFT)}>Quiz{prog?.best_score != null ? ` · ${prog.best_score}%` : ""}</span>}
              {!l.published && <span style={s.badge(WARN, WSOFT)}>Draft</span>}
              {user.is_admin && <span style={{ display: "flex" }}><button style={{ ...s.btnGhost, padding: 4 }} disabled={i === 0} onClick={() => move(l, -1)} title="Move up">▲</button><button style={{ ...s.btnGhost, padding: 4 }} disabled={i === lessons.length - 1} onClick={() => move(l, 1)} title="Move down">▼</button></span>}
            </div>
          )
        })}
      </div>
      <Files user={user} courseId={id} title="Course files" />
      {user.is_admin && <div style={s.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div style={{ fontWeight: 800, color: INK }}>Progress <span style={{ color: FAINT, fontWeight: 600, fontSize: 13 }}>{people.length} {people.length === 1 ? "person" : "people"}</span></div>
          <button style={{ ...s.btnGhost, fontSize: 13, color: GD, fontWeight: 700 }} onClick={() => go(`training/progress/c:${id}`)}>Full detail →</button>
        </div>
        {!c.published && <div style={{ fontSize: 13, color: WARN, marginBottom: 6 }}>Not published yet, so nobody can start it.</div>}
        {people.map((e) => { const x = courseStats(c, d.lessons, d.progress, e.id); return (
          <div key={e.id} onClick={() => go(`training/progress/p:${e.id}`)} style={{ display: "flex", gap: 10, alignItems: "center", padding: "7px 0", borderTop: `1px solid ${BORDER}`, cursor: "pointer" }}>
            <Avatar name={e.name} src={e.photo_url} size={30} /><span style={{ fontWeight: 700, color: INK, width: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.name}</span>
            <div style={{ flex: 1 }}><Bar value={x.pct} /></div><span style={{ fontSize: 12, color: MUTED, width: 110, textAlign: "right" }}>{x.complete ? "Complete" : x.started ? `${x.done}/${x.total}` : "Not started"}</span>
          </div>) })}
      </div>}
      {edit && <CourseEditor course={c} user={user} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load() }} />}
      {lessonEdit && <LessonEditor lesson={lessonEdit} onClose={() => setLessonEdit(null)} onSaved={(lid) => { setLessonEdit(null); lid ? go(`training/l/${lid}`) : load() }} />}
    </div>
  )
}

// ─── Lesson editor (admins) ────────────────────────────────────────────────────
function LessonEditor({ lesson, onClose, onSaved }) {
  const [f, setF] = useState({ title: "", body: "", video_url: "", pass_pct: 80, published: true, ...lesson })
  const [quiz, setQuiz] = useState((lesson.quiz || []).map((q) => ({ q: q.q, options: [...q.options], answer: 0 })))
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false)
  useEffect(() => { if (lesson.id) supabase.from("training_quiz_keys").select("answers").eq("lesson_id", lesson.id).maybeSingle().then(({ data }) => data && setQuiz((qs) => qs.map((q, i) => ({ ...q, answer: data.answers?.[i] ?? 0 })))) }, [lesson.id])
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  const setQ = (i, patch) => setQuiz((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)))
  const save = async () => {
    if (!f.title.trim()) return setErr("Give the lesson a title.")
    const qs = quiz.map((q) => ({ ...q, q: q.q.trim(), options: q.options.map((o) => o.trim()) }))
    for (const [i, q] of qs.entries()) {
      if (!q.q) return setErr(`Question ${i + 1} is empty.`)
      if (q.options.filter(Boolean).length < 2) return setErr(`Question ${i + 1} needs at least two answers.`)
      if (!q.options[q.answer]) return setErr(`Pick the right answer for question ${i + 1}.`)
    }
    // Drop blank options, keeping the right answer's position.
    const clean = qs.map((q) => { const keep = q.options.map((o, k) => [o, k]).filter(([o]) => o); return { q: q.q, options: keep.map(([o]) => o), answer: keep.findIndex(([, k]) => k === q.answer) } })
    setBusy(true)
    const row = { course_id: f.course_id, title: f.title.trim(), body: f.body, video_url: f.video_url.trim(), pass_pct: Math.max(0, Math.min(100, Number(f.pass_pct) || 0)), published: f.published, quiz: clean.map(({ q, options }) => ({ q, options })), updated_at: new Date().toISOString() }
    const r = lesson.id ? await supabase.from("training_lessons").update(row).eq("id", lesson.id).select("id").single() : await supabase.from("training_lessons").insert({ ...row, sort: f.sort ?? 0 }).select("id").single()
    if (r.error) { setBusy(false); return setErr(r.error.message) }
    const k = await supabase.from("training_quiz_keys").upsert({ lesson_id: r.data.id, answers: clean.map((q) => q.answer) })
    setBusy(false)
    if (k.error) return setErr("Saved the lesson, but not the quiz answers: " + k.error.message)
    onSaved(lesson.id ? null : r.data.id)
  }
  return (
    <Modal title={lesson.id ? "Edit lesson" : "New lesson"} onClose={onClose} width={760}>
      <div style={s.field}><label style={s.label}>Title</label><input style={s.input} value={f.title} onChange={(e) => set("title")(e.target.value)} placeholder="e.g. Ohm's Law and Power" autoFocus /></div>
      <div style={s.field}><label style={s.label}>Lesson</label><textarea style={{ ...s.textarea, minHeight: 220, fontFamily: "inherit" }} value={f.body} onChange={(e) => set("body")(e.target.value)} placeholder={"Write or paste the lesson.\n\n# Heading\n- bullet point\n1. numbered step\n**bold**, *italic*, and links like [NEC 210.8](https://...)"} /></div>
      <div style={s.field}><label style={s.label}>Video link (optional)</label><input style={s.input} value={f.video_url} onChange={(e) => set("video_url")(e.target.value)} placeholder="YouTube or Vimeo link. Upload a video file under Lesson files instead if you prefer." /></div>
      <div style={{ ...s.card, background: PANEL, marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: quiz.length ? 10 : 0 }}>
          <div><div style={{ fontWeight: 800, color: INK }}>Quiz {quiz.length > 0 && <span style={{ color: FAINT, fontWeight: 600 }}>{quiz.length} questions</span>}</div><div style={{ fontSize: 12, color: MUTED }}>{quiz.length ? "The lesson is complete when they pass. Answers are checked on the server; they never see the key." : "Optional. Without a quiz, they mark the lesson complete themselves."}</div></div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {quiz.length > 0 && <label style={{ fontSize: 13, color: MUTED, display: "flex", gap: 6, alignItems: "center" }}>Pass at <input type="number" min="0" max="100" style={{ ...s.input, width: 70, padding: "5px 8px" }} value={f.pass_pct} onChange={(e) => set("pass_pct")(e.target.value)} />%</label>}
            <button style={{ ...s.btnSecondary, padding: "6px 12px", fontSize: 13 }} onClick={() => setQuiz([...quiz, { q: "", options: ["", "", "", ""], answer: 0 }])}>+ Question</button>
          </div>
        </div>
        {quiz.map((q, i) => (
          <div key={i} style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 10, marginBottom: 8 }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
              <b style={{ color: GD }}>{i + 1}.</b>
              <input style={{ ...s.input, flex: 1 }} value={q.q} onChange={(e) => setQ(i, { q: e.target.value })} placeholder="Question" />
              <button style={{ ...s.btnGhost, color: DANGER }} onClick={() => setQuiz(quiz.filter((_, j) => j !== i))} title="Remove question"><Icon name="trash" size={14} /></button>
            </div>
            {q.options.map((o, k) => (
              <label key={k} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4, paddingLeft: 20 }}>
                <input type="radio" name={`ans${i}`} checked={q.answer === k} onChange={() => setQ(i, { answer: k })} title="Right answer" style={{ accentColor: G }} />
                <input style={{ ...s.input, flex: 1, padding: "6px 9px", fontSize: 14, borderColor: q.answer === k ? G : undefined }} value={o} onChange={(e) => setQ(i, { options: q.options.map((x, j) => (j === k ? e.target.value : x)) })} placeholder={`Answer ${String.fromCharCode(65 + k)}${k > 1 ? " (optional)" : ""}`} />
              </label>
            ))}
            <div style={{ display: "flex", justifyContent: "space-between", paddingLeft: 20, fontSize: 12, color: FAINT }}>
              <span>Select the dot next to the right answer.</span>
              {q.options.length < 6 && <button style={{ ...s.btnGhost, fontSize: 12, padding: 0 }} onClick={() => setQ(i, { options: [...q.options, ""] })}>+ answer</button>}
            </div>
          </div>
        ))}
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, marginBottom: 14, cursor: "pointer" }}><input type="checkbox" checked={f.published} onChange={(e) => set("published")(e.target.checked)} /> Visible in the course (turn off to keep it as a draft)</label>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <button style={s.btnSecondary} onClick={onClose}>Cancel</button>
        <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save lesson"}</button>
      </div>
      {lesson.id && <div style={{ fontSize: 12, color: FAINT, marginTop: 10 }}>Changing a quiz doesn't undo anyone's earlier pass. Upload files for this lesson on the lesson page.</div>}
    </Modal>
  )
}

// ─── Lesson page ───────────────────────────────────────────────────────────────
function LessonPage({ id, user }) {
  const [l, setL] = useState(null); const [course, setCourse] = useState(null); const [siblings, setSiblings] = useState([])
  const [prog, setProg] = useState(null); const [err, setErr] = useState(""); const [edit, setEdit] = useState(false); const [busy, setBusy] = useState(false)
  const [ans, setAns] = useState([]); const [result, setResult] = useState(null)
  const load = async () => {
    const { data: lesson } = await supabase.from("training_lessons").select("*").eq("id", id).maybeSingle()
    if (!lesson) { setL(false); return }
    const [{ data: c }, { data: sib }, { data: p }] = await Promise.all([
      supabase.from("training_courses").select("*").eq("id", lesson.course_id).maybeSingle(),
      supabase.from("training_lessons").select("id,title,published,sort,created_at").eq("course_id", lesson.course_id).order("sort").order("created_at"),
      supabase.from("training_progress").select("*").eq("lesson_id", id).eq("employee_id", user.id).maybeSingle(),
    ])
    setL(lesson); setCourse(c); setSiblings((sib || []).filter((x) => user.is_admin || x.published)); setProg(p)
    setAns(new Array((lesson.quiz || []).length).fill(null)); setResult(null)
    // Record that they opened it (counts as "started"). Skipped for drafts and admins previewing courses not meant for them.
    if (c?.published && lesson.published && assigned(c, user) && !p) supabase.rpc("training_mark", { p_lesson: id, p_done: null }).then(() => {})
  }
  useEffect(() => { load() }, [id])
  if (l === null) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  if (l === false) return <div style={s.card}><Crumbs items={[["Training", "training"]]} />This lesson isn't available. It may be a draft or not assigned to you.</div>
  const i = siblings.findIndex((x) => x.id === id), prev = siblings[i - 1], next = siblings[i + 1]
  const done = !!prog?.completed_at, quiz = isQuiz(l), mine = course?.published && assigned(course, user)
  const mark = async (v) => {
    setBusy(true); setErr("")
    const { error } = await supabase.rpc("training_mark", { p_lesson: id, p_done: v })
    setBusy(false)
    if (error) return setErr(error.message)
    const { data } = await supabase.from("training_progress").select("*").eq("lesson_id", id).eq("employee_id", user.id).maybeSingle(); setProg(data)
  }
  const submit = async () => {
    if (ans.some((a) => a == null)) return setErr("Answer every question first.")
    setBusy(true); setErr("")
    const { data, error } = await supabase.rpc("submit_training_quiz", { p_lesson: id, p_answers: ans })
    setBusy(false)
    if (error) return setErr(error.message)
    setResult(data)
    const { data: p } = await supabase.from("training_progress").select("*").eq("lesson_id", id).eq("employee_id", user.id).maybeSingle(); setProg(p)
  }
  const del = async () => {
    if (!window.confirm(`Delete the lesson "${l.title}" and everyone's progress on it?`)) return
    const { data: fs } = await supabase.from("training_files").select("file_path").eq("lesson_id", id)
    if (fs?.length) await supabase.storage.from(BUCKET).remove(fs.map((x) => x.file_path))
    await supabase.from("training_lessons").delete().eq("id", id); go(`training/c/${l.course_id}`)
  }
  return (
    <div style={{ maxWidth: 860 }}>
      <Crumbs items={[["Training", "training"], [course?.title || "Course", `training/c/${l.course_id}`], [`Lesson ${i + 1} of ${siblings.length}`]]} />
      <div style={s.pageHeader}>
        <div style={{ minWidth: 0 }}><div style={s.pageTitle}>{l.title}</div>
          <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
            {done && <span style={s.badge(GD, GSOFT)}>Completed {fmtDate(prog.completed_at)}</span>}
            {!l.published && <span style={s.badge(WARN, WSOFT)}>Draft</span>}
            {quiz && <span style={s.badge(MUTED)}>Quiz · pass {l.pass_pct}%</span>}
          </div></div>
        {user.is_admin && <div style={{ display: "flex", gap: 8 }}><button style={s.btnSecondary} onClick={() => setEdit(true)}>Edit lesson</button><button style={s.btnDanger} onClick={del}>Delete</button></div>}
      </div>
      <Video url={l.video_url} />
      {(l.body || "").trim() && <div style={s.card}><Markdown text={l.body} /></div>}
      <Files user={user} lessonId={id} title="Lesson files" />

      {quiz && <div style={s.card}>
        <div style={{ fontWeight: 800, color: INK, marginBottom: 4 }}>Quiz</div>
        <div style={{ fontSize: 13, color: MUTED, marginBottom: 12 }}>{l.quiz.length} questions. Pass with {l.pass_pct}% to complete the lesson.{prog?.attempts ? ` Best so far: ${prog.best_score}% (${prog.attempts} ${prog.attempts === 1 ? "try" : "tries"}).` : ""}</div>
        {l.quiz.map((q, qi) => {
          const ok = result ? result.correct[qi] : null
          return (
            <div key={qi} style={{ marginBottom: 14, padding: 10, borderRadius: 10, background: ok === true ? GSOFT : ok === false ? DSOFT : "transparent" }}>
              <div style={{ fontWeight: 700, color: INK, marginBottom: 6 }}>{qi + 1}. {q.q} {ok === true && <span style={{ color: GD }}>✓</span>}{ok === false && <span style={{ color: DANGER }}>✗</span>}</div>
              {q.options.map((o, k) => (
                <label key={k} style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: "4px 0", cursor: result ? "default" : "pointer", fontSize: 14.5 }}>
                  <input type="radio" name={`q${qi}`} disabled={!!result || busy} checked={ans[qi] === k} onChange={() => setAns(ans.map((a, j) => (j === qi ? k : a)))} style={{ marginTop: 4, accentColor: G }} />{o}
                </label>
              ))}
            </div>
          )
        })}
        {result && <div style={s.alert(result.passed ? "success" : "warning")}>{result.passed ? `Passed: ${result.score}% (${result.right} of ${result.total}). Lesson complete.` : `${result.score}% (${result.right} of ${result.total}). You need ${result.pass_pct}% to pass. Review the lesson and try again.`}</div>}
        {err && <div style={s.alert("error")}>{err}</div>}
        {!mine && !user.is_admin ? null : result
          ? <button style={s.btnSecondary} onClick={() => { setResult(null); setAns(new Array(l.quiz.length).fill(null)) }}>{result.passed ? "Take it again" : "Try again"}</button>
          : <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={busy} onClick={submit}>{busy ? "Checking…" : "Submit answers"}</button>}
        {user.is_admin && !mine && <div style={{ fontSize: 12, color: FAINT, marginTop: 8 }}>You're previewing as an admin; your answers are graded but this course isn't assigned to you.</div>}
      </div>}

      {!quiz && mine && <div style={{ ...s.card, display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ fontSize: 14, color: done ? GD : MUTED, fontWeight: done ? 700 : 400 }}>{done ? `Completed ${fmtDate(prog.completed_at)} ✓` : "Finished reading? Mark it complete."}</div>
        {err && <div style={s.alert("error")}>{err}</div>}
        {done ? <button style={{ ...s.btnGhost, fontSize: 13 }} disabled={busy} onClick={() => mark(false)}>Mark not complete</button>
          : <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={busy} onClick={() => mark(true)}>Mark complete</button>}
      </div>}

      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, marginTop: 6 }}>
        {prev ? <button style={s.btnSecondary} onClick={() => go(`training/l/${prev.id}`)}>← {prev.title}</button> : <span />}
        {next ? <button style={s.btnSecondary} onClick={() => go(`training/l/${next.id}`)}>{next.title} →</button> : <button style={s.btnSecondary} onClick={() => go(`training/c/${l.course_id}`)}>Back to the course</button>}
      </div>
      {edit && <LessonEditor lesson={l} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load() }} />}
    </div>
  )
}

// ─── Progress (admins) ─────────────────────────────────────────────────────────
// sel: "p:<employee id>" or "c:<course id>" for the detail panel.
function ProgressPage({ user, sel }) {
  const [d, setD] = useState(null); const [emps, setEmps] = useState([]); const [group, setGroup] = useState("field")
  useEffect(() => { loadAll().then(setD); supabase.from("employees").select("id,name,role,active,is_admin,photo_url").eq("active", true).order("name").then(({ data }) => setEmps(data || [])) }, [])
  if (!d) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>
  const courses = d.courses.filter((c) => c.published)
  const people = emps.filter((e) => group === "all" ? true : group === "field" ? !e.is_admin : group === "apprentices" ? /apprentice/i.test(e.role || "") : /journeym/i.test(e.role || ""))
  const cell = (c, e) => assigned(c, e) ? courseStats(c, d.lessons, d.progress, e.id) : null
  const color = (x) => !x ? FAINT : x.complete ? GD : x.started ? "#1d4ed8" : MUTED
  const overdue = (c, x) => c.due_date && c.due_date < todayISO() && x && !x.complete
  const csv = () => {
    const rows = [["Person", "Role", ...courses.map((c) => c.title)], ...people.map((e) => [e.name, e.role || "", ...courses.map((c) => { const x = cell(c, e); return !x ? "" : x.complete ? "Complete" : `${x.done}/${x.total}` })])]
    const text = "﻿" + rows.map((r) => r.map((v) => /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v).join(",")).join("\r\n")
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = `Training progress ${todayISO()}.csv`; a.click()
  }
  const [kind, selId] = String(sel || "").split(":")
  return (
    <div>
      <Crumbs items={[["Training", "training"], ["Progress"]]} />
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Training progress</div><div style={s.pageSub}>Everyone's progress on published courses. Click a name or a course for detail.</div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select style={{ ...s.input, width: "auto" }} value={group} onChange={(e) => setGroup(e.target.value)}><option value="field">Field crew (non-admins)</option><option value="apprentices">Apprentices</option><option value="journeymen">Journeymen</option><option value="all">Everyone</option></select>
          <button style={s.btnSecondary} onClick={csv} disabled={!courses.length}>Download CSV</button>
        </div>
      </div>
      {!courses.length ? <div style={{ ...s.card, color: MUTED, textAlign: "center", padding: 30 }}>No published courses yet. Progress shows up here once a course is published.</div> : (
        <div style={{ ...s.card, padding: 0, overflow: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13.5 }}>
            <thead><tr>
              <th style={{ textAlign: "left", padding: "10px 12px", position: "sticky", left: 0, background: SURFACE, borderBottom: `1px solid ${BORDER}`, minWidth: 170 }}>Person</th>
              {courses.map((c) => <th key={c.id} style={{ padding: "10px 12px", borderBottom: `1px solid ${BORDER}`, minWidth: 130, textAlign: "left", verticalAlign: "bottom" }}><button style={{ ...s.btnGhost, padding: 0, fontWeight: 800, color: INK, fontSize: 13, textAlign: "left" }} onClick={() => go(`training/progress/c:${c.id}`)}>{c.title}</button>{c.due_date && <div style={{ fontSize: 11, color: FAINT, fontWeight: 600 }}>Due {fmtDate(c.due_date)}</div>}</th>)}
            </tr></thead>
            <tbody>
              {people.map((e) => (
                <tr key={e.id} style={{ background: kind === "p" && selId === e.id ? GSOFT : undefined }}>
                  <td style={{ padding: "8px 12px", position: "sticky", left: 0, background: kind === "p" && selId === e.id ? GSOFT : SURFACE, borderBottom: `1px solid ${BORDER}` }}>
                    <button style={{ ...s.btnGhost, padding: 0, display: "flex", gap: 8, alignItems: "center", textAlign: "left" }} onClick={() => go(`training/progress/p:${e.id}`)}><Avatar name={e.name} src={e.photo_url} size={28} /><span><b style={{ color: INK }}>{e.name}</b><div style={{ fontSize: 11, color: FAINT }}>{e.role}</div></span></button>
                  </td>
                  {courses.map((c) => { const x = cell(c, e); return (
                    <td key={c.id} style={{ padding: "8px 12px", borderBottom: `1px solid ${BORDER}` }}>
                      {!x ? <span style={{ color: FAINT }}>·</span> : <div style={{ minWidth: 100 }}>
                        <Bar value={x.pct} color={overdue(c, x) ? DANGER : "#1d4ed8"} />
                        <div style={{ fontSize: 11.5, color: overdue(c, x) ? DANGER : color(x), marginTop: 3, fontWeight: 600 }}>{x.complete ? "Complete" : !x.total ? "No lessons" : x.started ? `${x.done}/${x.total}${overdue(c, x) ? " · overdue" : ""}` : overdue(c, x) ? "Not started · overdue" : "Not started"}</div>
                      </div>}
                    </td>) })}
                </tr>
              ))}
              {!people.length && <tr><td colSpan={courses.length + 1} style={{ padding: 20, color: MUTED, textAlign: "center" }}>Nobody in this group.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {kind === "p" && <PersonDetail emp={emps.find((e) => e.id === selId)} d={d} />}
      {kind === "c" && <CourseDetail course={d.courses.find((c) => c.id === selId)} d={d} emps={emps} />}
    </div>
  )
}

function lessonCell(l, p) {
  if (!p) return <span style={{ color: FAINT }}>Not opened</span>
  if (p.completed_at) return <span style={{ color: GD, fontWeight: 700 }}>✓ {fmtDate(p.completed_at)}{p.best_score != null ? ` · ${p.best_score}%` : ""}</span>
  if (p.attempts) return <span style={{ color: WARN, fontWeight: 600 }}>Quiz {p.best_score}% best · {p.attempts} {p.attempts === 1 ? "try" : "tries"}</span>
  return <span style={{ color: "#1d4ed8" }}>Opened {fmtDate(p.started_at)}</span>
}

function PersonDetail({ emp, d }) {
  if (!emp) return null
  const courses = d.courses.filter((c) => c.published && assigned(c, emp))
  return (
    <div style={{ ...s.card, marginTop: 14 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 10 }}><Avatar name={emp.name} src={emp.photo_url} size={40} /><div><div style={{ fontWeight: 800, color: INK, fontSize: 17 }}>{emp.name}</div><div style={{ fontSize: 12.5, color: MUTED }}>{emp.role}</div></div></div>
      {!courses.length && <div style={{ color: MUTED }}>No published courses assigned.</div>}
      {courses.map((c) => {
        const x = courseStats(c, d.lessons, d.progress, emp.id), ls = d.lessons.filter((l) => l.course_id === c.id && l.published)
        return (
          <div key={c.id} style={{ borderTop: `1px solid ${BORDER}`, padding: "10px 0" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginBottom: 6 }}>
              <button style={{ ...s.btnGhost, padding: 0, fontWeight: 800, color: INK }} onClick={() => go(`training/c/${c.id}`)}>{c.title}</button>
              <span style={{ fontSize: 12.5, color: MUTED }}>{x.done}/{x.total}{x.last ? ` · last active ${fmtDate(x.last)}` : ""}</span>
            </div>
            {ls.map((l, i) => <div key={l.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13, padding: "3px 0 3px 10px" }}><span>{i + 1}. {l.title}{isQuiz(l) ? " (quiz)" : ""}</span>{lessonCell(l, d.progress.find((p) => p.employee_id === emp.id && p.lesson_id === l.id))}</div>)}
          </div>
        )
      })}
    </div>
  )
}

function CourseDetail({ course, d, emps }) {
  if (!course) return null
  const ls = d.lessons.filter((l) => l.course_id === course.id && l.published)
  const people = emps.filter((e) => assigned(course, e))
  return (
    <div style={{ ...s.card, marginTop: 14, overflow: "auto" }}>
      <div style={{ fontWeight: 800, color: INK, fontSize: 17, marginBottom: 10 }}><button style={{ ...s.btnGhost, padding: 0, fontWeight: 800, fontSize: 17, color: INK }} onClick={() => go(`training/c/${course.id}`)}>{course.title}</button> <span style={{ fontSize: 13, color: FAINT, fontWeight: 600 }}>{people.length} people · {ls.length} lessons</span></div>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12.5 }}>
        <thead><tr><th style={{ textAlign: "left", padding: 6, borderBottom: `1px solid ${BORDER}` }}>Person</th>{ls.map((l, i) => <th key={l.id} title={l.title} style={{ textAlign: "left", padding: 6, borderBottom: `1px solid ${BORDER}`, minWidth: 110 }}>{i + 1}. {l.title.length > 22 ? l.title.slice(0, 21) + "…" : l.title}</th>)}</tr></thead>
        <tbody>{people.map((e) => <tr key={e.id}><td style={{ padding: 6, borderBottom: `1px solid ${BORDER}`, fontWeight: 700, whiteSpace: "nowrap" }}>{e.name}</td>{ls.map((l) => <td key={l.id} style={{ padding: 6, borderBottom: `1px solid ${BORDER}` }}>{lessonCell(l, d.progress.find((p) => p.employee_id === e.id && p.lesson_id === l.id))}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}
