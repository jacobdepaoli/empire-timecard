// ─── Hub shell: home screen + the frame around simple tools ─────────────────
import { useEffect, useState } from "react"
import { supabase } from "./supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, BG, SURFACE, SIDE, SIDE_MUTED, GLIGHT, WARN } from "./theme.js"
import { BRAND } from "./brand.js"
import { Logo, Icon, Avatar } from "./ui.jsx"
import { go } from "./router.js"
import { duration } from "./util.js"
import { TOOLS } from "./tools/registry.js"
import { upcomingCelebrations } from "./tools/crew/Crew.jsx"
import { wallpaperUrl } from "./settings.jsx"
import { pushSupport, enablePush } from "./push.js"
import { useUrgent, UrgentOverlay, UrgentBanner } from "./tools/announcements/Urgent.jsx"
import { arrangeTools, tileName, tileDesc, tileColor, tileIconColor, tileVars, glassVars, tileText, seenSince, setIconBadge } from "./home.js"

const wrap = { maxWidth: 1040, margin: "0 auto", padding: "0 clamp(14px,4vw,28px)" }

function TopBar({ user, children, onLogout }) {
  return (
    <div style={{ background: SIDE, position: "sticky", top: 0, zIndex: 50, paddingTop: "env(safe-area-inset-top)" }}>
      <div style={{ ...wrap, display: "flex", alignItems: "center", gap: 12, height: 60 }}>
        <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 10 }}>{children}</div>
        <button onClick={() => go("settings")} title="My settings" style={{ background: "transparent", border: "none", padding: 6, display: "flex" }}><Icon name="settings" size={19} color={SIDE_MUTED} /></button>
        <button onClick={() => go("profile")} title="My profile" style={{ background: "transparent", border: "none", padding: 0, display: "flex", alignItems: "center", gap: 8, color: "#fff" }}>
          <Avatar name={user.name} src={user.photo_url} size={32} />
        </button>
        {onLogout && <button onClick={onLogout} title="Sign out" style={{ background: "transparent", border: "none", padding: 6, display: "flex" }}><Icon name="logout" size={18} color={SIDE_MUTED} /></button>}
      </div>
    </div>
  )
}

// Frame for tools that don't have their own layout (everything except TimeCard).
export function ToolShell({ user, title, icon, children }) {
  return (
    <div style={{ minHeight: "100vh", background: BG }}>
      <TopBar user={user}>
        <button onClick={() => go("")} style={{ background: "rgba(255,255,255,.07)", border: "none", borderRadius: 10, padding: "7px 11px 7px 7px", display: "flex", alignItems: "center", gap: 4, color: "#fff", fontWeight: 700, fontSize: 13 }}>
          <Icon name="back" size={16} color="#fff" /> Home
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#fff", fontWeight: 800, fontSize: 16, minWidth: 0 }}>
          {icon && <Icon name={icon} size={17} color={GLIGHT} />}<span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{title}</span>
        </div>
      </TopBar>
      <div style={{ ...wrap, paddingTop: 22, paddingBottom: "calc(48px + env(safe-area-inset-bottom))" }}>{children}</div>
    </div>
  )
}

// Candace's home screen gets a personal greeting (Jacob, 2026-11-13). Matched by her account id, so only she sees it.
const CANDACE = "5194f67f-c4af-4df3-ab60-bbd035574e8a"
// Wireframe Works badge is shown but not clickable for these accounts (Jacob, 2026-12-10, temporary).
// To give them the link back, empty this list.
const NO_WWJD_LINK = ["7a28fbde-cb92-462e-8160-3240a7e03ed8" /* Vern Brooks */, "70da1a25-2f56-43ea-bc01-b3d800012513" /* Jodee Brooks */]
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening" }

export function Home({ user, onLogout }) {
  const [badges, setBadges] = useState({})
  const [unread, setUnread] = useState(null)   // newest unconfirmed announcement
  const [celebs, setCelebs] = useState([])
  const tools = TOOLS.filter((t) => (!t.adminOnly || user.is_admin) && (!t.superOnly || user.is_super) && (!t.allow || t.allow(user)))
  const [wall, setWall] = useState("")
  useEffect(() => { let on = true; wallpaperUrl(user.wallpaper_url).then((u) => on && setWall(u)); return () => { on = false } }, [user.wallpaper_url])
  // One-time prompt to turn on alerts on this device (dismissable).
  const sup = pushSupport()
  const [askPush, setAskPush] = useState(() => { try { return !localStorage.getItem("eh-push-asked") && (sup.needsInstall || (sup.supported && sup.permission === "default")) } catch { return false } })
  const [pushErr, setPushErr] = useState("")
  const dismissPush = () => { try { localStorage.setItem("eh-push-asked", "1") } catch { /* */ } setAskPush(false) }
  const turnOnPush = async () => { setPushErr(""); try { await enablePush(user); dismissPush() } catch (e) { setPushErr(e.message) } }

  useEffect(() => {
    let alive = true
    const load = async () => {
      const d0 = new Date(), todayIso = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, "0")}-${String(d0.getDate()).padStart(2, "0")}`
      const since = (k) => seenSince(user, k)
      const none = Promise.resolve({ count: 0 })
      const [{ data: anns }, { data: reads }, { data: open }, { data: sched }, pend, { data: inbox }, sugg, plans, res, jobUp, schedNew, ptoMine, { data: tcs }, { data: pay }] = await Promise.all([
        supabase.from("announcements").select("id,title,author_id,created_at,pinned,kind").order("created_at", { ascending: false }).limit(50),
        supabase.from("announcement_reads").select("announcement_id").eq("employee_id", user.id),
        user.is_owner ? Promise.resolve({ data: null }) : supabase.from("time_logs").select("job_name,clock_in").eq("employee_id", user.id).is("clock_out", null).maybeSingle(),
        supabase.from("schedule_entries").select("label,start_time,jobs(name)").eq("employee_id", user.id).eq("work_date", todayIso).order("start_time"),
        user.is_admin ? supabase.from("pto_requests").select("id", { count: "exact", head: true }).eq("status", "Pending") : Promise.resolve({ count: 0 }),
        supabase.rpc("my_conversations"),
        // "New since you last opened it" counts
        supabase.from("suggestions").select("id", { count: "exact", head: true }).gt("created_at", since("suggestions")).neq("author_id", user.id),
        user.is_admin || user.can_view_plans ? supabase.from("plan_files").select("id", { count: "exact", head: true }).gt("created_at", since("plans")).neq("created_by", user.id) : none,
        supabase.from("resources").select("id", { count: "exact", head: true }).gt("created_at", since("resources")).neq("created_by", user.id),
        supabase.from("job_updates").select("id", { count: "exact", head: true }).gt("created_at", since("jobs")).neq("author_id", user.id),
        supabase.from("schedule_entries").select("id", { count: "exact", head: true }).eq("employee_id", user.id).gte("work_date", todayIso).gt("created_at", since("schedule")),
        user.is_admin ? none : supabase.from("pto_requests").select("id", { count: "exact", head: true }).eq("employee_id", user.id).gt("reviewed_at", since("timeoff")),
        // Timecards waiting on this person (approvers) or sent back to them
        user.is_owner ? Promise.resolve({ data: [] }) : supabase.from("timecards").select("employee_id,stage").in("stage", ["manager", "final", "returned"]),
        supabase.from("payroll_settings").select("manager_id,final_ids").eq("id", 1).maybeSingle(),
      ])
      const unreadMsgs = (inbox || []).reduce((n, c) => n + (c.unread || 0), 0)
      const pendCount = pend?.count || 0
      if (!alive) return
      const seen = new Set((reads || []).map((r) => r.announcement_id))
      const todo = (anns || []).filter((a) => a.kind !== "celebration" && a.author_id !== user.id && !seen.has(a.id))
      setUnread(todo[0] || null)
      const n = (r) => r?.count || 0
      const fin = pay?.final_ids || [], mgr = pay?.manager_id
      const tcCount = (tcs || []).filter((c) => (c.stage === "returned" && c.employee_id === user.id) || (c.employee_id !== user.id && ((c.stage === "manager" && (user.id === mgr || fin.includes(user.id))) || (c.stage === "final" && fin.includes(user.id))))).length
      const next = {
        announcements: todo.length ? { count: todo.length } : null,
        timecard: open || tcCount ? { status: open ? `On the clock · ${open.job_name}` : "", since: open?.clock_in, count: tcCount } : null,
        schedule: sched?.length || n(schedNew) ? { status: sched?.length ? `Today: ${sched.map((x) => x.jobs?.name || x.label).join(", ")}` : "", count: n(schedNew) } : null,
        timeoff: pendCount + n(ptoMine) ? { count: pendCount + n(ptoMine) } : null,
        messages: unreadMsgs ? { count: unreadMsgs } : null,
        suggestions: n(sugg) ? { count: n(sugg) } : null,
        plans: n(plans) ? { count: n(plans) } : null,
        resources: n(res) ? { count: n(res) } : null,
        jobs: n(jobUp) ? { count: n(jobUp) } : null,
      }
      setBadges(next)
      // Total on the Home Screen app icon, for the tiles this person can see.
      const visible = new Set(arrangeTools(tools, user.home_layout).map((x) => x.id))
      setIconBadge(Object.entries(next).reduce((sum, [k, v]) => sum + (visible.has(k) ? v?.count || 0 : 0), 0))
    }
    load()
    supabase.rpc("crew_profiles").then(({ data }) => alive && setCelebs(upcomingCelebrations(data || [], 14)))
    const ch = supabase.channel("home-badges")
      .on("postgres_changes", { event: "*", schema: "public", table: "announcements" }, load)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, load)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "suggestions" }, load)
      .subscribe()
    const iv = setInterval(load, 60000)
    const onShow = () => { if (document.visibilityState === "visible") load() }
    document.addEventListener("visibilitychange", onShow)
    return () => { alive = false; clearInterval(iv); supabase.removeChannel(ch); document.removeEventListener("visibilitychange", onShow) }
  }, [user.id])

  const urgent = useUrgent(user)
  const first = user.name.split(" ")[0]
  const layout = user.home_layout || {}
  const mine = arrangeTools(tools, layout)

  return (
    <div style={{ minHeight: "100vh", background: wall ? "transparent" : BG, position: "relative" }}>
      {wall && <>
        <div aria-hidden style={{ position: "fixed", inset: 0, zIndex: 0, background: `center / cover no-repeat url("${wall}")` }} />
        <div aria-hidden style={{ position: "fixed", inset: 0, zIndex: 0, background: "linear-gradient(180deg, rgba(0,0,0,.45) 0%, rgba(0,0,0,.18) 40%, rgba(0,0,0,.35) 100%)" }} />
      </>}
      <UrgentOverlay alert={urgent.pending[0]} count={urgent.pending.length} onAck={urgent.ack} />
      <div style={{ position: "relative", zIndex: 1 }}>
      <TopBar user={user} onLogout={onLogout}><Logo height={44} variant="dark" /></TopBar>
      <div style={{ background: wall ? "transparent" : `radial-gradient(700px 260px at 15% 0%, rgba(74,160,74,.22), transparent 70%), ${SIDE}`, paddingBottom: 54 }}>
        <div style={{ ...wrap, paddingTop: 18 }}>
          <div style={{ color: "#fff", fontSize: "clamp(24px,5vw,32px)", fontWeight: 800, letterSpacing: "-.6px" }}>{user.id === CANDACE ? "I love the shit out of you, Candace" : `${greeting()}, ${first}`}</div>
          <div style={{ color: SIDE_MUTED, fontSize: 14, marginTop: 4 }}>{new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
        </div>
      </div>

      <div style={{ ...wrap, marginTop: -36, paddingBottom: "calc(48px + env(safe-area-inset-bottom))" }}>
        {urgent.banners.map((a) => <UrgentBanner key={a.id} a={a} />)}
        {askPush && (
          <div style={{ ...s.card, display: "flex", alignItems: "center", gap: 14, borderLeft: `4px solid ${G}`, marginBottom: 16, flexWrap: "wrap" }}>
            <div style={{ width: 42, height: 42, borderRadius: 12, background: GSOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name="bell" size={20} color={GD} /></div>
            <div style={{ flex: "1 1 220px", minWidth: 0 }}>
              <div style={{ fontWeight: 800, color: INK, fontSize: 15 }}>Get alerts on this {sup.ios ? "phone" : "device"}</div>
              <div style={{ fontSize: 13, color: MUTED }}>{sup.needsInstall ? "On iPhone: tap Share → Add to Home Screen, then open Empire Hub from that icon to turn on alerts." : "Announcements, your schedule, and messages, even when the hub is closed."}</div>
              {pushErr && <div style={{ fontSize: 12.5, color: "var(--danger)", marginTop: 4 }}>{pushErr}</div>}
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {!sup.needsInstall && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px", fontSize: 14 }} onClick={turnOnPush}>Turn on</button>}
              <button style={s.btnGhost} onClick={dismissPush}>{sup.needsInstall ? "Got it" : "Not now"}</button>
            </div>
          </div>
        )}

        {unread && (
          <div className="lift" onClick={() => go("announcements")} style={{ ...s.card, cursor: "pointer", display: "flex", alignItems: "center", gap: 14, borderLeft: `4px solid ${G}`, marginBottom: 16 }}>
            <div style={{ width: 42, height: 42, borderRadius: 12, background: GSOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name="megaphone" size={20} color={GD} /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: GD }}>New announcement</div>
              <div style={{ fontWeight: 800, color: INK, fontSize: 15, lineHeight: 1.3 }}>{unread.title}</div>
            </div>
            <Icon name="chevron" size={18} color={FAINT} />
          </div>
        )}

        {celebs.length > 0 && (
          <div style={{ ...s.card, marginBottom: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: GD }}>Celebrations</div>
              <button style={{ ...s.btnGhost, padding: "2px 4px", fontSize: 12 }} onClick={() => go("crew")}>See the crew</button>
            </div>
            {celebs.slice(0, 4).map((c) => (
              <div key={c.id} onClick={() => go(c.inDays === 0 ? "announcements" : "crew")} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 0", cursor: "pointer", borderTop: `1px solid ${BG}` }}>
                <Avatar name={c.who.name} src={c.who.photo_url} size={38} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, color: INK, fontSize: 14 }}>{c.kind === "birthday" ? `🎂 ${c.first}'s birthday` : `🎉 ${c.first}: ${c.years} year${c.years === 1 ? "" : "s"} with the crew`}</div>
                  <div style={{ fontSize: 12, color: c.inDays === 0 ? GD : MUTED, fontWeight: c.inDays === 0 ? 700 : 500 }}>{c.inDays === 0 ? "Today! Tap to send a note" : c.inDays === 1 ? `Tomorrow · ${c.label}` : `In ${c.inDays} days · ${c.label}`}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
          <button onClick={() => go("settings/home")} style={{ ...s.btnGhost, padding: "4px 8px", fontSize: 12.5, display: "flex", alignItems: "center", gap: 5, color: wall ? "#fff" : MUTED, textShadow: wall ? "0 1px 3px rgba(0,0,0,.7)" : "none" }}><Icon name="edit" size={13} color={wall ? "#fff" : MUTED} /> Customize</button>
        </div>
        <div className="eh-tiles" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(46%, 230px), 1fr))", gap: 12, ...glassVars(layout) }}>
          {mine.map((t) => {
            const b = badges[t.id]
            return (
              <div key={t.id} className={`lift eh-tile${layout.tile === "glass" ? " glasscard" : ""}`} onClick={() => go(t.id)} style={{ ...s.card, marginBottom: 0, cursor: "pointer", position: "relative", display: "flex", flexDirection: "column", gap: 10, minHeight: 132, padding: "clamp(14px,3vw,20px)" }}>
                <div className={`tile3d ${layout.tile && layout.tile !== "3d" ? layout.tile : ""}`} style={tileVars(t, layout)}><Icon name={t.icon} size={23} color={tileIconColor(t, layout)} /></div>
                <div>
                  <div className="eh-tilename" style={{ fontWeight: 800, fontSize: 17, color: INK, ...tileText(layout)?.title }}>{tileName(t, layout)}</div>
                  <div className="eh-tiledesc" style={{ fontSize: 13, color: MUTED, marginTop: 3, lineHeight: 1.4, ...tileText(layout)?.desc }}>{tileDesc(t, layout)}</div>
                </div>
                {b?.status ? <div style={{ fontSize: 12, fontWeight: 700, color: GD, display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 8, height: 8, borderRadius: 9, background: G, animation: "pulse 2s infinite" }} />{b.status}{b.since ? ` · ${duration(b.since)}` : ""}</div> : null}
                {b?.count > 0 && <span className="eh-tilebadge" style={{ position: "absolute", top: 16, right: 16, background: G, color: "#fff", fontWeight: 800, fontSize: 12, minWidth: 24, height: 24, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 7px" }}>{b.count}</span>}
              </div>
            )
          })}
        </div>

        <div style={{ textAlign: "center", fontSize: 11, color: wall ? "rgba(255,255,255,.85)" : FAINT, marginTop: 32, letterSpacing: "1.5px", textTransform: "uppercase", textShadow: wall ? "0 1px 3px rgba(0,0,0,.7)" : "none" }}>{BRAND.company} {BRAND.tagline}</div>
        {/* Powered by Wireframe Works: a small black badge so the logo and green read on light, dark and wallpapers */}
        <div style={{ textAlign: "center", fontSize: 9, letterSpacing: "1.4px", fontWeight: 700, textTransform: "uppercase", color: wall ? "rgba(255,255,255,.85)" : FAINT, marginTop: 10, textShadow: wall ? "0 1px 3px rgba(0,0,0,.7)" : "none" }}>Powered by</div>
        <a {...(NO_WWJD_LINK.includes(user.id) ? {} : { href: "https://www.wwjd.studio", target: "_blank", rel: "noopener" })} style={{ cursor: NO_WWJD_LINK.includes(user.id) ? "default" : "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, width: "fit-content", margin: "5px auto 0", padding: "7px 14px 6px", background: "#000", borderRadius: 10, textDecoration: "none", boxShadow: "0 4px 14px -6px rgba(0,0,0,.5)" }}>
          <img src="/brand/wireframe-works.png" alt="Wireframe Works" style={{ height: 20, display: "block" }} />
          <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: ".6px", color: "#B6FC0A" }}>www.wwjd.studio</span>
        </a>
      </div>
      </div>
    </div>
  )
}
