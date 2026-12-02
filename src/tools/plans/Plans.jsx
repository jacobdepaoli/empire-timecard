// ─── Plans & Files: plan sets, specs, submittals per job ─────────────────────
// Visible to admins and anyone with employees.can_view_plans (admins turn it on under "Who can see").
// Each entry is an uploaded file (private bucket "plans") or a link, usually to a folder or file
// on the office server. #/plans = pick a job, #/plans/<job id> or #/plans/general.
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, BG, PANEL, DANGER, INK_BG, SURFACE } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"
import { go } from "../../router.js"

const BUCKET = "plans"
const FOLDERS = ["Plans", "Specs", "Submittals", "RFIs & Changes", "Panel schedules", "Permits & Inspections", "Photos", "Other"]
const MAX_MB = 100
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`)
const ext = (name) => (String(name || "").split(".").pop() || "").toUpperCase().slice(0, 4)
const useWide = () => { const [w, setW] = useState(window.innerWidth); useEffect(() => { const r = () => setW(window.innerWidth); window.addEventListener("resize", r); return () => window.removeEventListener("resize", r) }, []); return w >= 820 }

async function openItem(f) {
  if (f.kind === "link") return window.open(f.url, "_blank", "noopener")
  const w = window.open("", "_blank")   // open first so phones don't block the popup
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(f.file_path, 3600)
  if (error || !data) { w?.close(); return alert("Couldn't open that file. Try again.") }
  if (w) w.location = data.signedUrl; else window.location.href = data.signedUrl
}

export default function Plans({ user, route }) {
  const wide = useWide()
  const sel = route[1] || ""
  const [jobs, setJobs] = useState([]); const [files, setFiles] = useState([]); const [loading, setLoading] = useState(true)
  const [q, setQ] = useState(""); const [showDone, setShowDone] = useState(false)
  const [add, setAdd] = useState(null); const [access, setAccess] = useState(false)
  const load = async () => {
    const [j, f] = await Promise.all([
      supabase.from("jobs").select("id,name,job_number,status,address").order("created_at", { ascending: false }),
      supabase.from("plan_files").select("*").order("folder").order("title"),
    ])
    setJobs(j.data || []); setFiles(f.data || []); setLoading(false)
  }
  useEffect(() => { load() }, [])

  const countBy = useMemo(() => { const m = {}; files.forEach((f) => { const k = f.job_id || "general"; m[k] = (m[k] || 0) + 1 }); return m }, [files])
  const term = q.trim().toLowerCase()
  const jobList = jobs.filter((j) => showDone || j.status === "Active" || countBy[j.id])
    .filter((j) => !term || [j.name, j.job_number, j.address].some((v) => (v || "").toLowerCase().includes(term)) || files.some((f) => f.job_id === j.id && (f.title + " " + f.file_name).toLowerCase().includes(term)))
    .sort((a, b) => (countBy[b.id] ? 1 : 0) - (countBy[a.id] ? 1 : 0))
  const job = sel === "general" ? { id: "general", name: "General / company-wide" } : jobs.find((j) => j.id === sel)
  const current = job ? files.filter((f) => (f.job_id || "general") === job.id) : []

  const JobRow = ({ j }) => (
    <div onClick={() => go(`plans/${j.id}`)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", cursor: "pointer", borderTop: `1px solid ${BG}`, background: j.id === sel ? GSOFT : "transparent" }}>
      <div style={{ width: 34, height: 34, borderRadius: 9, background: INK_BG, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name={j.id === "general" ? "book" : "map"} size={16} color="#6CC36C" /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700, color: INK, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{j.job_number ? j.name.replace(`${j.job_number} · `, "") : j.name}</div>
        <div style={{ fontSize: 12, color: MUTED, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{[j.job_number, j.status && j.status !== "Active" ? j.status : ""].filter(Boolean).join(" · ") || (j.id === "general" ? "Standards, details, company docs" : j.address || "")}</div>
      </div>
      {countBy[j.id] > 0 && <span style={s.badge(GD, GSOFT)}>{countBy[j.id]}</span>}
    </div>
  )

  const List = (
    <div style={{ ...s.card, padding: 0, marginBottom: 0, overflow: "hidden", alignSelf: "start" }}>
      <div style={{ padding: 12 }}>
        <div style={{ position: "relative" }}>
          <span style={{ position: "absolute", left: 11, top: 11 }}><Icon name="search" size={16} color={FAINT} /></span>
          <input style={{ ...s.input, paddingLeft: 34 }} placeholder="Search jobs or files…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <JobRow j={{ id: "general", name: "General / company-wide" }} />
      {jobList.map((j) => <JobRow key={j.id} j={j} />)}
      {!loading && !jobList.length && <div style={{ padding: 14, fontSize: 13, color: FAINT, borderTop: `1px solid ${BG}` }}>No jobs match.</div>}
      <div style={{ padding: "10px 14px", borderTop: `1px solid ${BG}` }}><label style={{ fontSize: 12.5, color: MUTED, display: "flex", gap: 7, alignItems: "center", cursor: "pointer" }}><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} style={{ accentColor: G }} /> Show finished jobs</label></div>
    </div>
  )

  const Detail = job ? (
    <div style={{ ...s.card, marginBottom: 0 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, marginBottom: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
          {!wide && <button style={{ ...s.btnGhost, padding: 6 }} onClick={() => go("plans")}><Icon name="back" size={18} /></button>}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, color: INK, fontSize: 18 }}>{job.job_number ? job.name.replace(`${job.job_number} · `, "") : job.name}</div>
            <div style={{ fontSize: 12.5, color: MUTED }}>{[job.job_number, job.address].filter(Boolean).join(" · ") || "Files every permitted person can open"}</div>
          </div>
        </div>
        {user.is_admin && <div style={{ display: "flex", gap: 8 }}>
          <button style={{ ...s.btnSecondary, fontSize: 13, display: "flex", alignItems: "center", gap: 6 }} onClick={() => setAdd({ kind: "link" })}><Icon name="link" size={15} /> Server link</button>
          <button style={{ ...s.btnPrimary, width: "auto", fontSize: 13, padding: "9px 14px", display: "flex", alignItems: "center", gap: 6 }} onClick={() => setAdd({ kind: "file" })}><Icon name="upload" size={15} color="#fff" /> Upload</button>
        </div>}
      </div>
      {!current.length && <div style={{ textAlign: "center", color: MUTED, padding: "30px 10px" }}><Icon name="folder" size={30} color={BORDER} /><div style={{ marginTop: 8 }}>No plans or files for this job yet.</div>{user.is_admin && <div style={{ fontSize: 13, marginTop: 4 }}>Upload the plan set or add a link to its folder on the office server.</div>}</div>}
      {FOLDERS.concat([...new Set(current.map((f) => f.folder))].filter((x) => !FOLDERS.includes(x))).map((folder) => {
        const list = current.filter((f) => f.folder === folder)
        if (!list.length) return null
        return (
          <div key={folder} style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, margin: "4px 0 6px" }}><Icon name="folder" size={15} color={GD} /><span style={{ fontWeight: 800, color: INK, fontSize: 14 }}>{folder}</span><span style={{ fontSize: 12, color: FAINT }}>{list.length}</span></div>
            {list.map((f) => <Item key={f.id} f={f} user={user} onEdit={() => setAdd(f)} onChanged={load} />)}
          </div>
        )
      })}
    </div>
  ) : <div style={{ ...s.card, marginBottom: 0, textAlign: "center", color: MUTED, padding: 40 }}>{sel && !loading ? "That job wasn't found." : "Pick a job to see its plans."}</div>

  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Plans & Files</div><div style={s.pageSub}>Plan sets, specs, and submittals for each job.</div></div>
        {user.is_admin && <button style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 6 }} onClick={() => setAccess(true)}><Icon name="lock" size={15} /> Who can see</button>}
      </div>
      {wide ? <div style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: 16, alignItems: "start" }}>{List}{Detail}</div> : sel ? Detail : List}
      {add && <ItemModal item={add} jobId={job?.id === "general" ? null : job?.id} user={user} onClose={() => setAdd(null)} onSaved={() => { setAdd(null); load() }} />}
      {access && <AccessModal onClose={() => setAccess(false)} />}
    </div>
  )
}

function Item({ f, user, onEdit, onChanged }) {
  const del = async () => {
    if (!window.confirm(`Remove "${f.title}"?${f.kind === "link" ? " (The file on the server isn't touched.)" : ""}`)) return
    if (f.kind === "file" && f.file_path) await supabase.storage.from(BUCKET).remove([f.file_path])
    await supabase.from("plan_files").delete().eq("id", f.id); onChanged()
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderTop: `1px solid ${BG}` }}>
      <div onClick={() => openItem(f)} style={{ width: 40, height: 40, borderRadius: 10, background: f.kind === "link" ? INK_BG : GSOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, cursor: "pointer" }}>
        {f.kind === "link" ? <Icon name="link" size={17} color="#6CC36C" /> : <span style={{ fontSize: 10, fontWeight: 800, color: GD }}>{ext(f.file_name) || "FILE"}</span>}
      </div>
      <div onClick={() => openItem(f)} style={{ flex: 1, minWidth: 0, cursor: "pointer" }}>
        <div style={{ fontWeight: 700, color: INK, fontSize: 14.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{f.title}</div>
        <div style={{ fontSize: 12, color: MUTED, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{f.description || (f.kind === "link" ? "Opens on the office server" : `${kb(f.file_size)} · ${f.created_by_name || ""} · ${new Date(f.created_at).toLocaleDateString()}`)}</div>
      </div>
      <button title="Open" style={{ ...s.btnGhost, padding: 6 }} onClick={() => openItem(f)}><Icon name={f.kind === "link" ? "external" : "eye"} size={16} /></button>
      {user.is_admin && <>
        <button title="Edit" style={{ ...s.btnGhost, padding: 6 }} onClick={onEdit}><Icon name="edit" size={15} color={FAINT} /></button>
        <button title="Remove" style={{ ...s.btnGhost, padding: 6 }} onClick={del}><Icon name="trash" size={15} color={FAINT} /></button>
      </>}
    </div>
  )
}

// Add or edit: upload one or more files, or a link to the server.
function ItemModal({ item, jobId, user, onClose, onSaved }) {
  const editing = !!item.id
  const [kind] = useState(item.kind)
  const [title, setTitle] = useState(item.title || ""); const [desc, setDesc] = useState(item.description || ""); const [url, setUrl] = useState(item.url || "")
  const [folder, setFolder] = useState(item.folder || "Plans"); const [files, setFiles] = useState([])
  const [busy, setBusy] = useState(""); const [err, setErr] = useState("")
  const save = async () => {
    setErr("")
    if (kind === "link") {
      const u = url.trim()
      if (!/^(https?|smb|afp|file):\/\//i.test(u)) return setErr("Paste the full link (it starts with https://).")
      if (!title.trim()) return setErr("Give it a name.")
      const row = { job_id: jobId ?? item.job_id ?? null, folder, kind, title: title.trim(), description: desc.trim(), url: u }
      setBusy("Saving…")
      const { error } = editing ? await supabase.from("plan_files").update(row).eq("id", item.id) : await supabase.from("plan_files").insert({ ...row, created_by: user.id, created_by_name: user.name })
      setBusy(""); if (error) return setErr("Couldn't save. Try again."); return onSaved()
    }
    if (editing) {
      setBusy("Saving…")
      const { error } = await supabase.from("plan_files").update({ folder, title: title.trim() || item.title, description: desc.trim() }).eq("id", item.id)
      setBusy(""); if (error) return setErr("Couldn't save."); return onSaved()
    }
    if (!files.length) return setErr("Pick at least one file.")
    const big = files.find((f) => f.size > MAX_MB * 1048576)
    if (big) return setErr(`${big.name} is over ${MAX_MB} MB. Split the set, or add a server link to it instead.`)
    for (let i = 0; i < files.length; i++) {
      const f = files[i]
      setBusy(`Uploading ${i + 1} of ${files.length}…`)
      const path = `${jobId || "general"}/${Date.now()}-${f.name.replace(/[^\w.\-]+/g, "_").slice(-80)}`
      const up = await supabase.storage.from(BUCKET).upload(path, f, { contentType: f.type || "application/octet-stream" })
      if (up.error) { setBusy(""); return setErr(`${f.name} didn't upload${/size|large/i.test(up.error.message) ? " (too big)" : ""}. ${i ? "The ones before it did." : ""}`) }
      const name = files.length === 1 && title.trim() ? title.trim() : f.name.replace(/\.[^.]+$/, "")
      await supabase.from("plan_files").insert({ job_id: jobId, folder, kind: "file", title: name, description: desc.trim(), file_path: path, file_name: f.name, file_size: f.size, created_by: user.id, created_by_name: user.name })
    }
    setBusy(""); onSaved()
  }
  return (
    <Modal title={editing ? "Edit" : kind === "link" ? "Add a server link" : "Upload files"} onClose={onClose} width={480}>
      {err && <div style={s.alert("error")}>{err}</div>}
      {kind === "link" && <>
        <div style={{ fontSize: 13, color: MUTED, marginBottom: 12 }}>Paste a share link to the folder or file on the office server. People open it with the server's own sign-in, so the server still controls who gets in.</div>
        <div style={s.field}><label style={s.label}>Link</label><input style={s.input} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></div>
      </>}
      {kind === "file" && !editing && (
        <div style={s.field}><label style={s.label}>Files</label>
          <label style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 8, cursor: "pointer", justifyContent: "center" }}><Icon name="upload" size={16} /> {files.length ? `${files.length} file${files.length > 1 ? "s" : ""} picked` : "Choose PDFs, drawings, or photos"}
            <input type="file" multiple style={{ display: "none" }} onChange={(e) => setFiles(Array.from(e.target.files || []))} /></label>
          {files.length > 0 && <div style={{ fontSize: 12, color: MUTED, marginTop: 6 }}>{files.map((f) => `${f.name} (${kb(f.size)})`).join(", ")}</div>}
          <div style={{ fontSize: 12, color: FAINT, marginTop: 6 }}>Up to {MAX_MB} MB each.</div>
        </div>
      )}
      {(kind === "link" || editing || files.length <= 1) && <div style={s.field}><label style={s.label}>Name{kind === "file" && !editing ? " (optional)" : ""}</label><input style={s.input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === "link" ? "e.g. Full plan set (server folder)" : "e.g. E-sheets rev 3"} /></div>}
      <div style={s.field}><label style={s.label}>Folder</label>
        <select style={s.input} value={folder} onChange={(e) => setFolder(e.target.value)}>{[...new Set([...FOLDERS, folder])].map((x) => <option key={x}>{x}</option>)}</select></div>
      <div style={s.field}><label style={s.label}>Note (optional)</label><input style={s.input} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Current set, use this one" /></div>
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={!!busy} onClick={save}>{busy || (editing ? "Save" : kind === "link" ? "Add link" : "Upload")}</button></div>
    </Modal>
  )
}

// Admins choose which non-admins (journeymen, foremen…) can open Plans & Files.
function AccessModal({ onClose }) {
  const [people, setPeople] = useState([]); const [err, setErr] = useState("")
  const load = async () => { const { data } = await supabase.from("employees").select("id,name,role,photo_url,is_admin,can_view_plans,is_owner").eq("active", true).order("name"); setPeople(data || []) }
  useEffect(() => { load() }, [])
  const flip = async (p) => {
    setPeople((x) => x.map((y) => (y.id === p.id ? { ...y, can_view_plans: !p.can_view_plans } : y)))
    const { error } = await supabase.from("employees").update({ can_view_plans: !p.can_view_plans }).eq("id", p.id)
    if (error) { setErr("Couldn't change that. Try again."); load() }
  }
  const crew = people.filter((p) => !p.is_admin), admins = people.filter((p) => p.is_admin)
  return (
    <Modal title="Who can see Plans & Files" onClose={onClose} width={460}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ fontSize: 13, color: MUTED, marginBottom: 10 }}>Admins always have access. Turn it on for anyone else who needs plans in the field.</div>
      {crew.map((p) => (
        <label key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: `1px solid ${BG}`, cursor: "pointer" }}>
          <Avatar name={p.name} src={p.photo_url} size={34} />
          <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 700, color: INK, fontSize: 14 }}>{p.name}</div><div style={{ fontSize: 12, color: MUTED }}>{p.role}</div></div>
          <span onClick={(e) => { e.preventDefault(); flip(p) }} style={{ width: 44, height: 26, borderRadius: 13, background: p.can_view_plans ? G : BORDER, position: "relative", transition: "background .15s", flexShrink: 0 }}>
            <span style={{ position: "absolute", top: 3, left: p.can_view_plans ? 21 : 3, width: 20, height: 20, borderRadius: 10, background: SURFACE, boxShadow: "0 1px 3px rgba(0,0,0,.25)", transition: "left .15s" }} />
          </span>
        </label>
      ))}
      {!crew.length && <div style={{ fontSize: 13, color: FAINT, padding: 8 }}>No field crew logins yet.</div>}
      <div style={{ fontSize: 12, color: FAINT, marginTop: 12 }}>Always on: {admins.map((a) => a.name.split(" ")[0]).join(", ")}</div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={onClose}>Done</button></div>
    </Modal>
  )
}
