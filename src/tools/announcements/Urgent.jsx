// ─── Urgent updates ────────────────────────────────────────────────────────────
// Admins post one to everyone or chosen people (Announcements → Urgent update). It covers the Home screen
// until each person acknowledges it, then a banner the admin wrote shows on Home until it ends.
// Tables: urgent_alerts, urgent_acks (supabase/urgent-alerts.sql). Push: notify function, event "urgent".
import { useEffect, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, PANEL, DANGER, SURFACE } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const nice = (iso) => (iso ? new Date(String(iso).length === 10 ? iso + "T12:00:00" : iso).toLocaleDateString([], { month: "short", day: "numeric" }) : "")
export const BANNER_COLORS = ["#C0392B", "#E8930C", "#F5C542", "#2E7D32", "#1D4ED8", "#7C4DCC", "#1C1B17"]
const isLight = (hex) => { const n = parseInt(String(hex).replace("#", ""), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 170 }
const bannerLive = (a) => (a.banner_title || a.banner_body) && (!a.banner_until || a.banner_until >= todayIso())

// Alerts meant for this person, and which they've acknowledged. Live: reloads when an alert is posted or ended.
export function useUrgent(user) {
  const [alerts, setAlerts] = useState([]); const [acked, setAcked] = useState(new Set())
  const load = async () => {
    const [{ data: a }, { data: k }] = await Promise.all([
      supabase.from("urgent_alerts").select("*").eq("active", true).order("created_at"),
      supabase.from("urgent_acks").select("alert_id").eq("employee_id", user.id),
    ])
    setAlerts((a || []).filter((x) => x.audience === "all" || (x.people || []).includes(user.id)))
    setAcked(new Set((k || []).map((x) => x.alert_id)))
  }
  useEffect(() => {
    load()
    const ch = supabase.channel("urgent-live").on("postgres_changes", { event: "*", schema: "public", table: "urgent_alerts" }, load).subscribe()
    const onShow = () => document.visibilityState === "visible" && load()
    document.addEventListener("visibilitychange", onShow)
    return () => { supabase.removeChannel(ch); document.removeEventListener("visibilitychange", onShow) }
  }, [user.id])
  const ack = async (id) => { setAcked((x) => new Set([...x, id])); await supabase.from("urgent_acks").insert({ alert_id: id, employee_id: user.id }) }
  return { pending: alerts.filter((a) => !acked.has(a.id)), banners: alerts.filter((a) => acked.has(a.id) && bannerLive(a)), ack }
}

// Full-screen takeover until acknowledged (one at a time, oldest first).
export function UrgentOverlay({ alert, count, onAck, preview }) {
  const [read, setRead] = useState(false)
  useEffect(() => setRead(false), [alert?.id])
  if (!alert) return null
  return (
    <div role="alertdialog" aria-modal="true" style={{ position: preview ? "relative" : "fixed", inset: 0, zIndex: 2000, background: "rgba(20,8,6,.86)", backdropFilter: "blur(6px)", WebkitBackdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", padding: "calc(20px + env(safe-area-inset-top)) 16px calc(20px + env(safe-area-inset-bottom))", minHeight: preview ? 520 : undefined }}>
      <div style={{ width: "100%", maxWidth: 520, background: SURFACE, borderRadius: 20, overflow: "hidden", boxShadow: "0 30px 80px rgba(0,0,0,.5)" }}>
        <div style={{ background: "linear-gradient(135deg,#C0392B,#8E1F14)", color: "#fff", padding: "20px 22px", display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 46, height: 46, borderRadius: 23, background: "rgba(255,255,255,.18)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, animation: "pulse 1.6s infinite" }}>🚨</div>
          <div style={{ flex: 1 }}><div style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: "1.5px", textTransform: "uppercase", opacity: 0.85 }}>Urgent update{count > 1 ? ` · 1 of ${count}` : ""}</div><div style={{ fontSize: 21, fontWeight: 800, lineHeight: 1.2, marginTop: 2 }}>{alert.title}</div></div>
        </div>
        <div style={{ padding: "18px 22px 20px" }}>
          {alert.body && <div style={{ fontSize: 15.5, lineHeight: 1.6, color: TEXT, whiteSpace: "pre-wrap", maxHeight: "45vh", overflow: "auto" }}>{alert.body}</div>}
          <div style={{ fontSize: 12, color: FAINT, marginTop: 12 }}>From {alert.created_by_name || "the office"} · {nice(alert.created_at)}</div>
          <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 16, padding: "12px 14px", background: PANEL, borderRadius: 12, fontSize: 14, fontWeight: 700, color: INK, cursor: "pointer" }}>
            <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} style={{ width: 20, height: 20, accentColor: "#C0392B" }} /> I read and understand this update
          </label>
          <button onClick={() => read && onAck(alert.id)} disabled={!read} style={{ ...s.btnPrimary, marginTop: 12, background: read ? "#C0392B" : "#d9a39d", boxShadow: "none", cursor: read ? "pointer" : "not-allowed" }}>Acknowledge</button>
        </div>
      </div>
    </div>
  )
}

// The follow-up banner the admin designed, shown on Home after acknowledging.
export function UrgentBanner({ a }) {
  const c = a.banner_color || "#C0392B", light = isLight(c)
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "flex-start", background: c, color: light ? "#1C1B17" : "#fff", borderRadius: 16, padding: "14px 16px", marginBottom: 16, boxShadow: `0 10px 24px -10px ${c}` }}>
      {a.banner_emoji && <div style={{ fontSize: 24, lineHeight: 1 }}>{a.banner_emoji}</div>}
      <div style={{ flex: 1, minWidth: 0 }}>
        {a.banner_title && <div style={{ fontWeight: 800, fontSize: 15.5, lineHeight: 1.3 }}>{a.banner_title}</div>}
        {a.banner_body && <div style={{ fontSize: 13.5, lineHeight: 1.5, marginTop: a.banner_title ? 3 : 0, opacity: 0.92, whiteSpace: "pre-wrap" }}>{a.banner_body}</div>}
      </div>
    </div>
  )
}

// ─── Admin: post, track and end urgent updates (top of Announcements) ─────────
export function UrgentAdmin({ user }) {
  const [list, setList] = useState([]); const [acks, setAcks] = useState([]); const [emps, setEmps] = useState([])
  const [edit, setEdit] = useState(null); const [open, setOpen] = useState(null); const [showEnded, setShowEnded] = useState(false)
  const load = async () => {
    const [{ data: a }, { data: k }, { data: e }] = await Promise.all([
      supabase.from("urgent_alerts").select("*").order("created_at", { ascending: false }).limit(50),
      supabase.from("urgent_acks").select("*"),
      supabase.from("employees").select("id,name,photo_url,active").eq("active", true).order("name"),
    ])
    setList(a || []); setAcks(k || []); setEmps(e || [])
  }
  useEffect(() => { load() }, [])
  const audienceOf = (a) => (a.audience === "all" ? emps : emps.filter((e) => (a.people || []).includes(e.id))).filter((e) => e.id !== a.created_by)
  const end = async (a) => { if (!window.confirm(a.active ? `End "${a.title}"? It stops showing to anyone who hasn't acknowledged it, and the banner goes away.` : `Turn "${a.title}" back on?`)) return; await supabase.from("urgent_alerts").update({ active: !a.active }).eq("id", a.id); load() }
  const del = async (a) => { if (!window.confirm(`Delete "${a.title}" and its acknowledgment record?`)) return; await supabase.from("urgent_alerts").delete().eq("id", a.id); load() }
  const shown = list.filter((a) => showEnded || a.active)
  return (
    <div style={{ ...s.card, borderLeft: "4px solid #C0392B" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div><div style={{ fontWeight: 800, color: INK, display: "flex", alignItems: "center", gap: 8 }}>🚨 Urgent updates</div><div style={{ fontSize: 12.5, color: MUTED }}>Covers their Home screen until they acknowledge it, then shows your banner.</div></div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {list.some((a) => !a.active) && <button style={{ ...s.btnGhost, fontSize: 12.5 }} onClick={() => setShowEnded(!showEnded)}>{showEnded ? "Hide ended" : "Show ended"}</button>}
          <button style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px", background: "#C0392B", boxShadow: "none" }} onClick={() => setEdit({ title: "", body: "", audience: "all", people: [], banner_title: "", banner_body: "", banner_color: "#C0392B", banner_emoji: "⚠️", banner_until: "" })}>New urgent update</button>
        </div>
      </div>
      {shown.map((a) => {
        const aud = audienceOf(a), done = aud.filter((e) => acks.some((k) => k.alert_id === a.id && k.employee_id === e.id)), waiting = aud.filter((e) => !done.includes(e))
        return (
          <div key={a.id} style={{ borderTop: `1px solid ${BORDER}`, marginTop: 12, paddingTop: 12, opacity: a.active ? 1 : 0.6 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontWeight: 800, color: INK }}>{a.title} {!a.active && <span style={s.badge(MUTED, PANEL)}>Ended</span>}</div>
                <div style={{ fontSize: 12, color: MUTED }}>{a.audience === "all" ? "Everyone" : `${aud.length} ${aud.length === 1 ? "person" : "people"}`} · {nice(a.created_at)} by {a.created_by_name}{a.banner_until ? ` · banner until ${nice(a.banner_until)}` : ""}</div>
              </div>
              <button onClick={() => setOpen(open === a.id ? null : a.id)} style={{ ...s.badge(done.length === aud.length ? GD : "#C0392B", done.length === aud.length ? GSOFT : "#fdecea"), border: "none", cursor: "pointer" }}>{done.length} of {aud.length} acknowledged</button>
              <button style={{ ...s.btnGhost, fontSize: 12.5 }} onClick={() => setEdit({ ...a, banner_until: a.banner_until || "" })}>Edit banner</button>
              <button style={{ ...s.btnGhost, fontSize: 12.5 }} onClick={() => end(a)}>{a.active ? "End" : "Turn on"}</button>
              <button style={{ ...s.btnGhost, padding: 4, color: DANGER }} title="Delete" onClick={() => del(a)}><Icon name="trash" size={14} /></button>
            </div>
            {open === a.id && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: 6, marginTop: 10 }}>
                {[...waiting, ...done].map((e) => { const k = acks.find((x) => x.alert_id === a.id && x.employee_id === e.id); return (
                  <div key={e.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, padding: "5px 8px", borderRadius: 8, background: k ? GSOFT : "#fdecea" }}>
                    <Avatar name={e.name} src={e.photo_url} size={22} /><span style={{ flex: 1, fontWeight: 600, color: INK }}>{e.name}</span><span style={{ fontSize: 11.5, color: k ? GD : "#C0392B", fontWeight: 700 }}>{k ? `✓ ${nice(k.acked_at)} ${new Date(k.acked_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Not yet"}</span>
                  </div>) })}
              </div>
            )}
          </div>
        )
      })}
      {!shown.length && <div style={{ fontSize: 13, color: FAINT, marginTop: 10 }}>None active.</div>}
      {edit && <UrgentComposer a={edit} user={user} emps={emps} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
    </div>
  )
}

function UrgentComposer({ a, user, emps, onClose, onSaved }) {
  const isNew = !a.id
  const [f, setF] = useState(a); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [pv, setPv] = useState(false)
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }))
  const toggle = (id) => set("people", f.people.includes(id) ? f.people.filter((x) => x !== id) : [...f.people, id])
  const save = async () => {
    if (!f.title.trim()) return setErr("Give it a headline.")
    if (f.audience === "people" && !f.people.length) return setErr("Pick at least one person.")
    const banner = { banner_title: f.banner_title.trim(), banner_body: f.banner_body.trim(), banner_color: f.banner_color, banner_emoji: f.banner_emoji.trim(), banner_until: f.banner_until || null }
    if (isNew) {
      const n = f.audience === "all" ? emps.length - 1 : f.people.length
      if (!window.confirm(`Send this now? It takes over ${f.audience === "all" ? "everyone's" : `${n} ${n === 1 ? "person's" : "people's"}`} Home screen until they acknowledge it, and sends a phone alert.`)) return
    }
    setBusy(true); setErr("")
    const r = isNew
      ? await supabase.from("urgent_alerts").insert({ title: f.title.trim(), body: f.body.trim(), audience: f.audience, people: f.audience === "people" ? f.people : [], ...banner, created_by: user.id, created_by_name: user.name })
      : await supabase.from("urgent_alerts").update(banner).eq("id", a.id)
    setBusy(false)
    if (r.error) return setErr(r.error.message)
    onSaved()
  }
  return (
    <Modal title={isNew ? "New urgent update" : "Edit the follow-up banner"} onClose={onClose} width={640}>
      {err && <div style={s.alert("error")}>{err}</div>}
      {isNew && <>
        <div style={s.field}><label style={s.label}>Headline</label><input style={s.input} value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Site closed tomorrow: gas leak at Riggins" maxLength={120} /></div>
        <div style={s.field}><label style={s.label}>Message</label><textarea style={{ ...s.textarea, minHeight: 110 }} value={f.body} onChange={(e) => set("body", e.target.value)} placeholder="What happened, what they need to do, who to call." /></div>
        <div style={s.field}><label style={s.label}>Send to</label>
          <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>{[["all", "Everyone"], ["people", "Choose people"]].map(([k, l]) => <button key={k} onClick={() => set("audience", k)} style={{ border: `2px solid ${f.audience === k ? "#C0392B" : BORDER}`, background: f.audience === k ? "#fdecea" : SURFACE, color: f.audience === k ? "#C0392B" : TEXT, borderRadius: 10, padding: "8px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>{l}</button>)}</div>
          {f.audience === "people" && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 180px), 1fr))", gap: 6 }}>
            {emps.filter((e) => e.id !== user.id).map((e) => <label key={e.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 8, background: f.people.includes(e.id) ? "#fdecea" : PANEL, fontSize: 13, fontWeight: 600, cursor: "pointer" }}><input type="checkbox" checked={f.people.includes(e.id)} onChange={() => toggle(e.id)} /><Avatar name={e.name} src={e.photo_url} size={20} />{e.name}</label>)}
          </div>}
        </div>
      </>}

      <div style={{ fontWeight: 800, color: INK, margin: "6px 0 4px" }}>Banner after they acknowledge</div>
      <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 10 }}>Shows at the top of their Home screen. Leave it blank for no banner.</div>
      <div style={{ display: "grid", gridTemplateColumns: "70px 1fr", gap: 10 }}>
        <div><label style={s.label}>Emoji</label><input style={{ ...s.input, textAlign: "center", fontSize: 20 }} value={f.banner_emoji} onChange={(e) => set("banner_emoji", e.target.value.slice(0, 4))} /></div>
        <div><label style={s.label}>Banner title</label><input style={s.input} value={f.banner_title} onChange={(e) => set("banner_title", e.target.value)} placeholder="e.g. Riggins closed until further notice" maxLength={100} /></div>
      </div>
      <div style={{ ...s.field, marginTop: 10 }}><label style={s.label}>Banner text</label><textarea style={{ ...s.textarea, minHeight: 60 }} value={f.banner_body} onChange={(e) => set("banner_body", e.target.value)} placeholder="e.g. Report to the shop at 7. Call Oscar with questions." /></div>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 12 }}>
        <div><label style={s.label}>Color</label><div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {BANNER_COLORS.map((c) => <button key={c} onClick={() => set("banner_color", c)} title={c} style={{ width: 28, height: 28, borderRadius: 14, background: c, border: f.banner_color === c ? `3px solid ${INK}` : `1px solid ${BORDER}`, cursor: "pointer" }} />)}
          <input type="color" value={f.banner_color} onChange={(e) => set("banner_color", e.target.value)} style={{ width: 30, height: 30, padding: 0, border: `1px solid ${BORDER}`, borderRadius: 15, background: "transparent", cursor: "pointer" }} title="Any color" />
        </div></div>
        <div><label style={s.label}>Show banner until (optional)</label><input type="date" style={{ ...s.input, width: "auto" }} value={f.banner_until || ""} min={todayIso()} onChange={(e) => set("banner_until", e.target.value)} /></div>
      </div>
      {(f.banner_title || f.banner_body) && <><div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 6 }}>Banner preview</div><UrgentBanner a={f} /></>}
      {isNew && f.title && <button style={{ ...s.btnGhost, color: GD, fontWeight: 700, padding: 0, marginBottom: 10 }} onClick={() => setPv(true)}>Preview the full-screen alert</button>}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 6 }}>
        <button style={s.btnSecondary} onClick={onClose}>Cancel</button>
        <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px", background: isNew ? "#C0392B" : G }} onClick={save} disabled={busy}>{busy ? "Sending…" : isNew ? "Send urgent update" : "Save banner"}</button>
      </div>
      {pv && <div style={{ position: "fixed", inset: 0, zIndex: 3000 }}><UrgentOverlay alert={{ ...f, created_by_name: user.name, created_at: new Date().toISOString() }} count={1} onAck={() => setPv(false)} /></div>}
    </Modal>
  )
}
