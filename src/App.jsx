// ─── Empire Hub: sign-in, routing, and the tool frame ───────────────────────
import { useEffect, useState } from "react"
import { supabase } from "./supabase.js"
import { css, s, G } from "./theme.js"
import { Logo, Icon } from "./ui.jsx"
import { Login, ChangePassword } from "./auth.jsx"
import { useRoute, go } from "./router.js"
import { Home, ToolShell } from "./Shell.jsx"
import { TOOLS } from "./tools/registry.js"
import { MyProfile } from "./tools/crew/Crew.jsx"
import SignOffer from "./tools/offers/SignOffer.jsx"
import SignProposal from "./tools/proposals/SignProposal.jsx"
import { MySettings, applyTheme } from "./settings.jsx"
import { syncPush, disablePush, registerSW } from "./push.js"
import { applyFont, markSeen } from "./home.js"

// Apply the last theme right away (before sign-in finishes) so dark mode doesn't flash white.
try { applyTheme(localStorage.getItem("eh-theme") || "light"); applyFont(localStorage.getItem("eh-font") || "inter") } catch { /* */ }

export default function App() {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [authErr, setAuthErr] = useState("")
  const [notifPerm, setNotifPerm] = useState(typeof Notification !== "undefined" ? Notification.permission : "unsupported")
  const route = useRoute()

  // Load the employee profile that belongs to the signed-in Supabase Auth user.
  const loadProfile = async (uid) => {
    const { data } = await supabase.from("employees").select("*").eq("id", uid).maybeSingle()
    if (!data || !data.active) {
      setAuthErr(data ? "This account has been deactivated. Contact the office." : "No employee profile is linked to this login.")
      await supabase.auth.signOut(); setUser(null)
    } else {
      // Proposals access comes from proposal_settings.users (checked in the database).
      // Formation checklist access comes from formation_settings.users (checked in the database).
      const [{ data: cp }, { data: cf }] = data.is_admin
        ? await Promise.all([supabase.rpc("can_propose"), supabase.rpc("can_formation")])
        : [{ data: false }, { data: false }]
      setAuthErr(""); setUser({ ...data, can_propose: !!cp, can_formation: !!cf })
    }
    setLoading(false)
  }

  useEffect(() => {
    const el = document.createElement("style"); el.textContent = css; document.head.appendChild(el)
    const { data: sub } = supabase.auth.onAuthStateChange((event, sess) => {
      if (!sess) { setUser(null); setLoading(false); return }
      // Defer: Supabase recommends not awaiting other supabase calls inside this callback.
      if (event === "INITIAL_SESSION" || event === "SIGNED_IN") setTimeout(() => loadProfile(sess.user.id), 0)
    })
    return () => sub.subscription.unsubscribe()
  }, [])
  // Push: keep this device's subscription saved for whoever is signed in (asking permission happens in My settings or the Home prompt).
  useEffect(() => { registerSW() }, [])
  useEffect(() => { if (user?.id) syncPush(user) }, [user?.id])
  // Tapping a notification while the hub is open: the service worker asks us to go there.
  useEffect(() => {
    const onMsg = (e) => { if (e.data?.type === "open" && e.data.url) location.href = e.data.url }
    navigator.serviceWorker?.addEventListener("message", onMsg)
    return () => navigator.serviceWorker?.removeEventListener("message", onMsg)
  }, [])
  // Theme: each person's own choice; "Match my phone" follows the system setting live.
  useEffect(() => {
    if (!user) return
    applyTheme(user.theme)
    if (user.theme !== "system") return
    const mq = window.matchMedia("(prefers-color-scheme: dark)"), on = () => applyTheme("system")
    mq.addEventListener?.("change", on)
    return () => mq.removeEventListener?.("change", on)
  }, [user?.theme])
  useEffect(() => { if (user) applyFont(user.home_layout?.font) }, [user?.home_layout?.font])
  // Opening a tool clears its "new" badge on Home (messages and announcements track their own reads).
  useEffect(() => {
    if (user && ["suggestions", "plans", "resources", "schedule", "timeoff", "jobs"].includes(route[0])) markSeen(user, setUser, route[0])
  }, [route[0], user?.id])
  // Short links printed on QR labels: #/i/<SKU> → the item in Inventory.
  useEffect(() => { if (route[0] === "i") location.replace(`#/inventory/item/${encodeURIComponent(route[1] || "")}`) }, [route])

  const logout = async () => { await disablePush({ keepSubscription: true }); await supabase.auth.signOut(); setUser(null); go("") }

  // Public offer signing page: candidates have no hub login.
  // Customer-facing pages are always light.
  if (route[0] === "offer" || route[0] === "proposal") document.documentElement.dataset.theme = "light"
  if (route[0] === "offer") return <SignOffer token={route[1] || ""} />
  if (route[0] === "proposal") return <SignProposal token={route[1] || ""} />
  if (loading) return <div style={{ ...s.loadScreen, background: "#1C1B17" }}><Logo height={100} variant="dark" /><Icon name="spinner" size={26} color={G} spin /></div>
  if (!user) return <Login notice={authErr} />
  if (user.must_change_password) return <ChangePassword user={user} onDone={setUser} />

  const [toolId] = route
  if (toolId === "i") return null
  if (toolId === "settings") return <ToolShell user={user} title="My settings" icon="settings"><MySettings user={user} setUser={setUser} section={route[1]} /></ToolShell>
  if (toolId === "profile") return <ToolShell user={user} title="My Profile" icon="user"><MyProfile user={user} setUser={setUser} /></ToolShell>

  const tool = TOOLS.find((t) => t.id === toolId && (!t.adminOnly || user.is_admin) && (!t.superOnly || user.is_super) && (!t.allow || t.allow(user)))
  if (!tool) return <Home user={user} onLogout={logout} />

  const Tool = tool.component
  if (tool.fullScreen) {
    return <Tool user={user} setUser={setUser} route={route} page={route[1]} setPage={(p) => go(`${tool.id}/${p}`)}
      onHome={() => go("")} onLogout={logout} notifPerm={notifPerm} setNotifPerm={setNotifPerm} />
  }
  return <ToolShell user={user} title={tool.name} icon={tool.icon}><Tool user={user} setUser={setUser} route={route} /></ToolShell>
}
