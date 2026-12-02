// ─── Suggestion box: anyone posts ideas and upvotes; admins set status and reply ─────
// #/suggestions = list, #/suggestions/<id> = open one. New ideas notify admins; status changes notify the author.
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, INK_BG, INFO, TEXT, MUTED, FAINT, BORDER, BG, SURFACE, PANEL, DANGER, WARN, WSOFT } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"
import { go } from "../../router.js"

const CATEGORIES = ["Hub app", "Tools & equipment", "Safety", "How we work", "Shop & vehicles", "Other"]
const STATUS = {
  new: { label: "New", color: MUTED },
  planned: { label: "Planned", color: INFO },
  in_progress: { label: "In progress", color: WARN },
  done: { label: "Done", color: GD },
  declined: { label: "Not planned", color: FAINT },
}
const ago = (iso) => {
  const d = (Date.now() - new Date(iso)) / 1000
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))}m ago`
  if (d < 86400) return `${Math.round(d / 3600)}h ago`
  if (d < 86400 * 7) return `${Math.round(d / 86400)}d ago`
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" })
}

export default function Suggestions({ user, route }) {
  const [list, setList] = useState(null); const [votes, setVotes] = useState([])
  const [tab, setTab] = useState("open"); const [sort, setSort] = useState("top"); const [q, setQ] = useState("")
  const [adding, setAdding] = useState(false)
  const openId = route[1] || ""

  const load = async () => {
    const [a, b] = await Promise.all([
      supabase.from("suggestions").select("*").order("created_at", { ascending: false }),
      supabase.from("suggestion_votes").select("suggestion_id,employee_id"),
    ])
    setList(a.data || []); setVotes(b.data || [])
  }
  useEffect(() => {
    load()
    const ch = supabase.channel("suggestions")
      .on("postgres_changes", { event: "*", schema: "public", table: "suggestions" }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "suggestion_votes" }, load)
      .subscribe()
    // Also refresh on a timer and when the app comes back to the front (live updates aren't guaranteed on phones).
    const iv = setInterval(load, 30000)
    const onShow = () => { if (document.visibilityState === "visible") load() }
    document.addEventListener("visibilitychange", onShow); window.addEventListener("focus", onShow)
    return () => { supabase.removeChannel(ch); clearInterval(iv); document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onShow) }
  }, [])

  const count = useMemo(() => { const m = {}; votes.forEach((v) => { m[v.suggestion_id] = (m[v.suggestion_id] || 0) + 1 }); return m }, [votes])
  const mine = useMemo(() => new Set(votes.filter((v) => v.employee_id === user.id).map((v) => v.suggestion_id)), [votes, user.id])
  const vote = async (sg) => {
    const had = mine.has(sg.id)
    setVotes((v) => had ? v.filter((x) => !(x.suggestion_id === sg.id && x.employee_id === user.id)) : [...v, { suggestion_id: sg.id, employee_id: user.id }])
    const { error } = had
      ? await supabase.from("suggestion_votes").delete().eq("suggestion_id", sg.id).eq("employee_id", user.id)
      : await supabase.from("suggestion_votes").insert({ suggestion_id: sg.id, employee_id: user.id })
    if (error) load()
  }

  const TABS = { open: (x) => ["new", "planned", "in_progress"].includes(x.status), done: (x) => x.status === "done", declined: (x) => x.status === "declined", mine: (x) => x.author_id === user.id, all: () => true }
  const term = q.trim().toLowerCase()
  const shown = (list || []).filter(TABS[tab]).filter((x) => !term || `${x.title} ${x.body} ${x.category}`.toLowerCase().includes(term))
    .sort((a, b) => sort === "new" ? b.created_at.localeCompare(a.created_at) : (count[b.id] || 0) - (count[a.id] || 0) || b.created_at.localeCompare(a.created_at))
  const open = (list || []).find((x) => x.id === openId)

  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Suggestion box</div><div style={s.pageSub}>Ideas to make the hub, the shop, or the job better. Upvote the ones you want most.</div></div>
        <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", display: "flex", alignItems: "center", gap: 6 }} onClick={() => setAdding(true)}><Icon name="plus" size={15} color="#fff" /> New idea</button>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {[["open", "Open"], ["done", "Done"], ["declined", "Not planned"], ["mine", "Mine"], ["all", "All"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} style={{ ...s.btnSecondary, padding: "7px 13px", fontSize: 13, background: tab === k ? INK_BG : SURFACE, color: tab === k ? "#fff" : TEXT, borderColor: tab === k ? INK_BG : BORDER }}>
            {l} <span style={{ opacity: .6 }}>{(list || []).filter(TABS[k]).length}</span>
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 16, flexWrap: "wrap" }}>
        <div style={{ position: "relative", flex: "1 1 240px", maxWidth: 380 }}>
          <span style={{ position: "absolute", left: 12, top: 12 }}><Icon name="search" size={16} color={FAINT} /></span>
          <input style={{ ...s.input, paddingLeft: 36 }} placeholder="Search ideas…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select style={{ ...s.input, width: "auto" }} value={sort} onChange={(e) => setSort(e.target.value)}><option value="top">Most votes</option><option value="new">Newest</option></select>
      </div>

      {!list ? <div style={{ color: MUTED, padding: 20 }}>Loading…</div> : !shown.length ? (
        <div style={{ ...s.card, textAlign: "center", padding: 40, color: MUTED }}>
          <Icon name="bulb" size={30} color={BORDER} />
          <div style={{ marginTop: 8 }}>{q ? "No ideas match that search." : tab === "open" ? "No open ideas yet. Have one? Tap New idea." : "Nothing here yet."}</div>
        </div>
      ) : shown.map((x) => {
        const st = STATUS[x.status] || STATUS.new, voted = mine.has(x.id)
        return (
          <div key={x.id} className="lift" style={{ ...s.card, display: "flex", gap: 14, alignItems: "flex-start", cursor: "pointer", padding: "16px 18px", marginBottom: 10 }} onClick={() => go(`suggestions/${x.id}`)}>
            <button title={voted ? "Remove your vote" : "Upvote"} onClick={(e) => { e.stopPropagation(); vote(x) }}
              style={{ flexShrink: 0, width: 52, borderRadius: 12, border: `1.5px solid ${voted ? G : BORDER}`, background: voted ? GSOFT : SURFACE, padding: "6px 0 8px", display: "flex", flexDirection: "column", alignItems: "center", gap: 0 }}>
              <Icon name="up" size={20} color={voted ? GD : MUTED} />
              <span style={{ fontWeight: 800, fontSize: 16, color: voted ? GD : INK }}>{count[x.id] || 0}</span>
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 800, color: INK, fontSize: 16, lineHeight: 1.3 }}>{x.title}</div>
              {x.body && <div style={{ fontSize: 13.5, color: TEXT, marginTop: 4, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{x.body}</div>}
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 8, fontSize: 12, color: MUTED }}>
                <span style={s.badge(st.color)}>{st.label}</span>
                <span style={s.badge(MUTED)}>{x.category}</span>
                <span>{(x.author_name || "Someone").split(" ")[0]} · {ago(x.created_at)}</span>
              </div>
              {x.response && <div style={{ marginTop: 10, background: PANEL, borderLeft: `3px solid ${G}`, borderRadius: 8, padding: "8px 12px", fontSize: 13, color: TEXT }}><b style={{ color: GD }}>{(x.responded_by || "Office").split(" ")[0]}:</b> {x.response}</div>}
            </div>
          </div>
        )
      })}

      {adding && <IdeaModal user={user} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setTab("open"); setSort("new"); load() }} />}
      {open && <Detail x={open} user={user} votes={count[open.id] || 0} voted={mine.has(open.id)} onVote={() => vote(open)} onClose={() => go("suggestions")} onChanged={load} />}
    </div>
  )
}

function IdeaModal({ user, idea, onClose, onSaved }) {
  const [title, setTitle] = useState(idea?.title || ""); const [body, setBody] = useState(idea?.body || ""); const [category, setCategory] = useState(idea?.category || "Hub app")
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("")
  const save = async () => {
    if (title.trim().length < 4) return setErr("Give your idea a short title.")
    setBusy(true); setErr("")
    const row = { title: title.trim().slice(0, 140), body: body.trim().slice(0, 4000), category }
    const { error } = idea
      ? await supabase.from("suggestions").update(row).eq("id", idea.id)
      : await supabase.from("suggestions").insert({ ...row, author_id: user.id, author_name: user.name })
    setBusy(false)
    if (error) return setErr("Couldn't save. Try again.")
    onSaved()
  }
  return (
    <Modal title={idea ? "Edit your idea" : "New idea"} onClose={onClose} width={520}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={s.field}><label style={s.label}>Idea</label><input style={s.input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder="e.g. Show tomorrow's job address on the Home screen" autoFocus /></div>
      <div style={s.field}><label style={s.label}>Details (optional)</label><textarea style={{ ...s.textarea, minHeight: 110 }} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What's the problem, and how would this help?" /></div>
      <div style={s.field}><label style={s.label}>Category</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{CATEGORIES.map((c) => <button key={c} onClick={() => setCategory(c)} style={{ ...s.btnSecondary, padding: "6px 12px", fontSize: 13, background: category === c ? GSOFT : SURFACE, color: category === c ? GD : TEXT, borderColor: category === c ? G : BORDER }}>{c}</button>)}</div></div>
      <div style={{ fontSize: 12, color: MUTED, marginBottom: 14 }}>Your name shows on the idea. The office gets a notification.</div>
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy} onClick={save}>{busy ? "Saving…" : idea ? "Save" : "Post idea"}</button></div>
    </Modal>
  )
}

function Detail({ x, user, votes, voted, onVote, onClose, onChanged }) {
  const [status, setStatus] = useState(x.status); const [response, setResponse] = useState(x.response || "")
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [editing, setEditing] = useState(false)
  useEffect(() => { setStatus(x.status); setResponse(x.response || "") }, [x.id, x.status, x.response])
  const st = STATUS[x.status] || STATUS.new
  const isAuthor = x.author_id === user.id
  const saveAdmin = async () => {
    setBusy(true); setErr("")
    const changedReply = response.trim() !== (x.response || "")
    const { error } = await supabase.from("suggestions").update({ status, response: response.trim(), ...(changedReply ? { responded_by: user.name, responded_at: new Date().toISOString() } : {}) }).eq("id", x.id)
    setBusy(false)
    if (error) return setErr("Couldn't save. Try again.")
    onChanged()
  }
  const del = async () => {
    if (!window.confirm("Delete this idea and its votes?")) return
    const { error } = await supabase.from("suggestions").delete().eq("id", x.id)
    if (error) return setErr("Couldn't delete it.")
    onChanged(); onClose()
  }
  if (editing) return <IdeaModal user={user} idea={x} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged() }} />
  return (
    <Modal title="Suggestion" onClose={onClose} width={560}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
        <button title={voted ? "Remove your vote" : "Upvote"} onClick={onVote} style={{ flexShrink: 0, width: 56, borderRadius: 12, border: `1.5px solid ${voted ? G : BORDER}`, background: voted ? GSOFT : SURFACE, padding: "6px 0 8px", display: "flex", flexDirection: "column", alignItems: "center" }}>
          <Icon name="up" size={20} color={voted ? GD : MUTED} /><span style={{ fontWeight: 800, fontSize: 17, color: voted ? GD : INK }}>{votes}</span>
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, color: INK, fontSize: 19, lineHeight: 1.3 }}>{x.title}</div>
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 6, fontSize: 12.5, color: MUTED }}>
            <span style={s.badge(st.color)}>{st.label}</span><span style={s.badge(MUTED)}>{x.category}</span>
            <span>{x.author_name} · {new Date(x.created_at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}</span>
          </div>
        </div>
      </div>
      {x.body && <div style={{ marginTop: 16, fontSize: 14.5, lineHeight: 1.6, color: TEXT, whiteSpace: "pre-wrap" }}>{x.body}</div>}
      {x.response && !user.is_admin && <div style={{ marginTop: 16, background: PANEL, borderLeft: `3px solid ${G}`, borderRadius: 8, padding: "10px 14px", fontSize: 14, color: TEXT }}><b style={{ color: GD }}>{x.responded_by || "Office"}:</b> {x.response}</div>}

      {user.is_admin && (
        <div style={{ marginTop: 18, borderTop: `1px solid ${BORDER}`, paddingTop: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 8 }}>Office reply</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            {Object.entries(STATUS).map(([k, v]) => <button key={k} onClick={() => setStatus(k)} style={{ ...s.btnSecondary, padding: "6px 12px", fontSize: 13, background: status === k ? GSOFT : SURFACE, color: status === k ? GD : TEXT, borderColor: status === k ? G : BORDER }}>{v.label}</button>)}
          </div>
          <textarea style={s.textarea} value={response} onChange={(e) => setResponse(e.target.value)} placeholder="Reply to the crew (optional), e.g. Good idea, we'll add it next week." />
          <div style={{ fontSize: 12, color: MUTED, margin: "6px 0 12px" }}>{x.author_id && x.author_id !== user.id ? `${(x.author_name || "They").split(" ")[0]} gets a notification when you change the status or reply.` : ""}</div>
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginTop: user.is_admin ? 0 : 18, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6 }}>
          {isAuthor && x.status === "new" && <button style={s.btnGhost} onClick={() => setEditing(true)}>Edit</button>}
          {(user.is_admin || (isAuthor && x.status === "new")) && <button style={{ ...s.btnGhost, color: DANGER }} onClick={del}>Delete</button>}
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <button style={s.btnSecondary} onClick={onClose}>Close</button>
          {user.is_admin && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy || (status === x.status && response.trim() === (x.response || ""))} onClick={saveAdmin}>{busy ? "Saving…" : "Save"}</button>}
        </div>
      </div>
    </Modal>
  )
}
