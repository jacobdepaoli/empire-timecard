// ─── My settings: notifications, dark mode, wallpaper (each person's own) ────
import { useEffect, useState } from "react"
import { supabase } from "./supabase.js"
import { s, G, GD, GSOFT, INK, INK_BG, TEXT, MUTED, FAINT, BORDER, BG, SURFACE, PANEL } from "./theme.js"
import { Icon } from "./ui.jsx"
import { compressImage } from "./photos.js"
import { pushSupport, enablePush, disablePush, devicePushOn } from "./push.js"
import { TOOLS } from "./tools/registry.js"
import { arrangeTools, tileName, tileDesc, tileColor, tileIconColor, tileVars, glassVars, GLASS_DEFAULT, TEXT_COLORS, tileText, TILE_COLORS, TILE_STYLES, FONTS, loadFont, applyFont } from "./home.js"

export const NOTIFY_DEFAULTS = { announcements: true, schedule: true, messages: true, channels: false, timeoff: true, suggestions: true, timecards: true, formation: true }
const WALL_BUCKET = "wallpapers"

// Resolve the saved choice to light/dark and put it on <html> (theme.js reads data-theme).
export function applyTheme(pref) {
  const p = pref || "light"
  const dark = p === "dark" || (p === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches)
  document.documentElement.dataset.theme = dark ? "dark" : "light"
  try { localStorage.setItem("eh-theme", p) } catch { /* private mode */ }
}

// Signed link for this person's wallpaper (private bucket). Cached for the session to avoid a flash on Home.
export async function wallpaperUrl(path) {
  if (!path) return ""
  try { const c = JSON.parse(sessionStorage.getItem("eh-wall") || "{}"); if (c.path === path && c.exp > Date.now()) return c.url } catch { /* */ }
  const { data } = await supabase.storage.from(WALL_BUCKET).createSignedUrl(path, 60 * 60 * 12)
  const url = data?.signedUrl || ""
  try { sessionStorage.setItem("eh-wall", JSON.stringify({ path, url, exp: Date.now() + 11 * 3600 * 1000 })) } catch { /* */ }
  return url
}

const Toggle = ({ on, onChange, disabled }) => (
  <span role="switch" aria-checked={on} onClick={() => !disabled && onChange(!on)} style={{ width: 44, height: 26, borderRadius: 13, background: on ? G : BORDER, position: "relative", transition: "background .15s", flexShrink: 0, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.5 : 1 }}>
    <span style={{ position: "absolute", top: 3, left: on ? 21 : 3, width: 20, height: 20, borderRadius: 10, background: "#fff", boxShadow: "0 1px 3px rgba(0,0,0,.25)", transition: "left .15s" }} />
  </span>
)
const Section = ({ icon, title, sub, children }) => (
  <div style={s.card}>
    <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 14 }}>
      <div style={{ width: 36, height: 36, borderRadius: 10, background: GSOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name={icon} size={18} color={GD} /></div>
      <div><div style={{ fontWeight: 800, color: INK, fontSize: 16 }}>{title}</div>{sub && <div style={{ fontSize: 12.5, color: MUTED }}>{sub}</div>}</div>
    </div>
    {children}
  </div>
)

export function MySettings({ user, setUser, section }) {
  useEffect(() => { if (section) setTimeout(() => document.getElementById(`set-${section}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 150) }, [section])
  const [err, setErr] = useState(""); const [msg, setMsg] = useState("")
  const flash = (m) => { setMsg(m); setErr(""); setTimeout(() => setMsg(""), 2500) }
  const saveMe = async (patch) => {
    const { error } = await supabase.from("employees").update(patch).eq("id", user.id)
    if (error) { setErr("Couldn't save that. Try again."); return false }
    setUser({ ...user, ...patch }); return true
  }

  // ── appearance
  const setTheme = async (t) => { applyTheme(t); if (await saveMe({ theme: t })) flash("Saved.") }
  const [wall, setWall] = useState(""); const [wallBusy, setWallBusy] = useState(false)
  useEffect(() => { wallpaperUrl(user.wallpaper_url).then(setWall) }, [user.wallpaper_url])
  const uploadWall = async (file) => {
    if (!file) return
    if (!/^image\//.test(file.type)) return setErr("Pick a photo (JPG or PNG).")
    setWallBusy(true); setErr("")
    try {
      const { blob } = await compressImage(file, 2200, 0.84)
      const path = `${user.id}/wall-${Date.now()}.jpg`
      const up = await supabase.storage.from(WALL_BUCKET).upload(path, blob, { contentType: "image/jpeg" })
      if (up.error) throw up.error
      const old = user.wallpaper_url
      if (await saveMe({ wallpaper_url: path })) { if (old) await supabase.storage.from(WALL_BUCKET).remove([old]); flash("Wallpaper set. Check the Home screen.") }
    } catch { setErr("Couldn't upload that photo. Try another one.") }
    setWallBusy(false)
  }
  const removeWall = async () => {
    const old = user.wallpaper_url
    if (await saveMe({ wallpaper_url: "" })) { if (old) await supabase.storage.from(WALL_BUCKET).remove([old]); setWall(""); flash("Wallpaper removed.") }
  }

  // ── notifications
  const sup = pushSupport()
  const [deviceOn, setDeviceOn] = useState(null); const [busy, setBusy] = useState("")
  useEffect(() => { devicePushOn().then(setDeviceOn) }, [])
  const prefs = { ...NOTIFY_DEFAULTS, ...(user.notify_prefs || {}) }
  const setPref = async (k, v) => { await saveMe({ notify_prefs: { ...(user.notify_prefs || {}), [k]: v } }) }
  const turnOn = async () => {
    setBusy("on"); setErr("")
    try { await enablePush(user); setDeviceOn(true); await sendTest(true) } catch (e) { setErr(e.message) }
    setBusy("")
  }
  const turnOff = async () => { setBusy("off"); await disablePush(); setDeviceOn(false); setBusy(""); flash("Notifications are off on this device.") }
  const sendTest = async (quiet) => {
    setBusy((b) => b || "test")
    const { data, error } = await supabase.functions.invoke("notify", { body: { action: "test" } })
    setBusy("")
    if (error || data?.error) return setErr("Couldn't send a test. Try again.")
    if (!quiet) flash(data.sent ? `Test sent to ${data.sent} device${data.sent === 1 ? "" : "s"}.` : "No devices are on yet.")
    else if (data.sent) flash("Notifications are on. You should see a test alert now.")
  }

  const TYPES = [
    ["announcements", "Announcements", "New posts from the office"],
    ["schedule", "My schedule", "When you're put on the schedule or it changes"],
    ["timecards", "Timecards", "When it's time to sign, when one needs your approval, and when yours is approved or sent back"],
    ["messages", "Direct and group messages", "Messages sent to you or a group you're in"],
    ["channels", "Channel messages", "Every message in crew-wide channels (can be a lot)"],
    ["timeoff", "Time off", user.is_admin ? "New requests from the crew, and answers to yours" : "When your request is approved or denied"],
    ["suggestions", "Suggestion box", user.is_admin ? "New ideas from the crew, and updates on yours" : "When there's an update on an idea you posted"],
    ...(user.can_formation || user.is_super ? [["formation", "Formation checklist", "When a checklist item is assigned to you"]] : []),
  ]

  return (
    <div style={{ maxWidth: 720 }}>
      <div style={s.pageHeader}><div><div style={s.pageTitle}>My settings</div><div style={s.pageSub}>These only change things for you.</div></div></div>
      {err && <div style={s.alert("error")}>{err}</div>}
      {msg && <div style={s.alert("success")}>{msg}</div>}

      <Section icon="bell" title="Notifications" sub="Alerts on your phone or computer, even when the hub is closed.">
        <div style={{ background: PANEL, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 14, marginBottom: 14 }}>
          <div style={{ fontWeight: 700, color: INK, fontSize: 14, marginBottom: 4 }}>This device: {deviceOn ? <span style={{ color: GD }}>on</span> : sup.permission === "denied" ? <span style={{ color: "var(--danger)" }}>blocked</span> : "off"}</div>
          {sup.needsInstall ? (
            <div style={{ fontSize: 13, color: TEXT, lineHeight: 1.6 }}>On iPhone, alerts only work from the Home Screen app:
              <ol style={{ paddingLeft: 20, margin: "6px 0 0" }}><li>Tap the <b>Share</b> button in Safari.</li><li>Tap <b>Add to Home Screen</b>.</li><li>Open Empire Hub from the new icon and come back here.</li></ol></div>
          ) : !sup.supported ? (
            <div style={{ fontSize: 13, color: MUTED }}>This browser can't receive notifications. Use Chrome, Edge, or Safari on a computer, or the Home Screen app on a phone.</div>
          ) : sup.permission === "denied" ? (
            <div style={{ fontSize: 13, color: MUTED }}>Notifications are blocked for this site. Allow them in your browser or phone settings (Settings → Notifications → Empire Hub on iPhone), then come back and tap Turn on.</div>
          ) : (
            <div style={{ fontSize: 13, color: MUTED }}>{deviceOn ? "You'll get alerts here for the things turned on below." : "Turn on to get alerts on this device. Do this on each phone or computer you use."}</div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            {!deviceOn && !sup.needsInstall && sup.supported && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", fontSize: 14 }} disabled={!!busy} onClick={turnOn}>{busy === "on" ? "Turning on…" : "Turn on notifications"}</button>}
            {deviceOn && <button style={s.btnSecondary} disabled={!!busy} onClick={() => sendTest(false)}>{busy === "test" ? "Sending…" : "Send me a test"}</button>}
            {deviceOn && <button style={s.btnGhost} disabled={!!busy} onClick={turnOff}>Turn off on this device</button>}
          </div>
        </div>
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 4 }}>What to notify me about</div>
        {TYPES.map(([k, label, hint]) => (
          <div key={k} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 0", borderTop: `1px solid ${BG}` }}>
            <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 700, color: INK, fontSize: 14 }}>{label}</div><div style={{ fontSize: 12.5, color: MUTED }}>{hint}</div></div>
            <Toggle on={!!prefs[k]} onChange={(v) => setPref(k, v)} />
          </div>
        ))}
      </Section>

      <div id="set-home" style={{ scrollMarginTop: 80 }}><HomeLayout user={user} saveMe={saveMe} flash={flash} /></div>

      <Section icon="moon" title="Appearance" sub="Light, dark, or follow your phone's setting.">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
          {[["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "Match my phone", "settings"]].map(([k, l, ic]) => {
            const on = (user.theme || "light") === k
            return (
              <button key={k} onClick={() => setTheme(k)} style={{ border: `2px solid ${on ? G : BORDER}`, background: on ? GSOFT : SURFACE, borderRadius: 12, padding: "14px 8px", display: "flex", flexDirection: "column", alignItems: "center", gap: 8, color: on ? GD : TEXT, fontWeight: 700, fontSize: 13 }}>
                <span style={{ width: 54, height: 36, borderRadius: 8, border: `1px solid ${BORDER}`, background: k === "dark" ? "#1B1B19" : k === "light" ? "#F4F4F1" : "linear-gradient(135deg, #F4F4F1 50%, #1B1B19 50%)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name={ic} size={16} color={k === "dark" ? "#6CC36C" : "#2E7D32"} /></span>
                {l}
              </button>
            )
          })}
        </div>
      </Section>

      <Section icon="image" title="Home screen wallpaper" sub="Your own photo behind the Home screen. Only you see it.">
        <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ width: 150, height: 96, borderRadius: 12, border: `1px solid ${BORDER}`, overflow: "hidden", flexShrink: 0, background: wall ? `center / cover no-repeat url("${wall}")` : `radial-gradient(160px 70px at 20% 0%, rgba(74,160,74,.35), transparent 70%), ${INK_BG}`, display: "flex", alignItems: "flex-end", padding: 8 }}>
            <span style={{ fontSize: 10, color: "#fff", fontWeight: 700, background: "rgba(0,0,0,.45)", padding: "2px 6px", borderRadius: 6 }}>{wall ? "Your photo" : "Default"}</span>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <label style={{ ...s.btnSecondary, cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}><Icon name="upload" size={15} /> {wallBusy ? "Uploading…" : wall ? "Change photo" : "Upload a photo"}
              <input type="file" accept="image/*" style={{ display: "none" }} disabled={wallBusy} onChange={(e) => { uploadWall(e.target.files[0]); e.target.value = "" }} /></label>
            {wall && <button style={s.btnGhost} onClick={removeWall}>Use the default</button>}
          </div>
        </div>
        <div style={{ fontSize: 12, color: FAINT, marginTop: 10 }}>Tip: a darker or less busy photo keeps the text easy to read.</div>
      </Section>
    </div>
  )
}

// ─── Home screen: tile order, show/hide, names, icon colors, tile style, font ─
function HomeLayout({ user, saveMe, flash }) {
  const available = TOOLS.filter((t) => (!t.adminOnly || user.is_admin) && (!t.superOnly || user.is_super) && (!t.allow || t.allow(user)))
  const layout = user.home_layout || {}
  const list = arrangeTools(available, layout, { includeHidden: true })
  const hidden = new Set(layout.hidden || [])
  const [open, setOpen] = useState("")
  const [names, setNames] = useState(layout.names || {})
  const [descs, setDescs] = useState(layout.descs || {})
  const saveDesc = (id) => save({ descs: { ...(layout.descs || {}), [id]: (descs[id] || "").slice(0, 60) } })
  useEffect(() => { Object.keys(FONTS).forEach(loadFont) }, [])   // so the font buttons show each font
  const save = (patch) => saveMe({ home_layout: { ...layout, ...patch } })
  const move = (i, d) => {
    const ids = list.map((x) => x.id), j = i + d
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    save({ order: ids })
  }
  const toggleHidden = (id) => { const h = new Set(hidden); h.has(id) ? h.delete(id) : h.add(id); save({ hidden: [...h] }) }
  const setColor = (id, c) => save({ colors: { ...(layout.colors || {}), [id]: c } })
  const saveName = (id) => save({ names: { ...(layout.names || {}), [id]: (names[id] || "").slice(0, 28) } })
  const reset = async () => { if (window.confirm("Put the Home screen back to the standard layout?")) { await saveMe({ home_layout: {} }); applyFont("inter"); setNames({}); setDescs({}); flash("Home screen reset.") } }
  const style = layout.tile || "3d"
  // Glass sliders: move freely, save when let go.
  const [glass, setGlass] = useState({ ...GLASS_DEFAULT, ...(layout.glass || {}) })
  const saveGlass = () => save({ glass })

  return (
    <Section icon="grid" title="Home screen" sub="Arrange your tiles, rename them, and pick colors and a font. Only you see this.">
      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 6 }}>Tile style</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 78px), 1fr))", gap: 8, marginBottom: 16 }}>
        {TILE_STYLES.map(([k, l]) => (
          <button key={k} onClick={() => save({ tile: k })} style={{ border: `2px solid ${style === k ? G : BORDER}`, background: style === k ? GSOFT : SURFACE, borderRadius: 12, padding: "10px 4px", display: "flex", flexDirection: "column", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: style === k ? GD : TEXT }}>
            <span className={`tile3d ${k !== "3d" ? k : ""}`} style={{ width: 38, height: 38, borderRadius: 11 }}><Icon name="bolt" size={18} color={k === "light" ? "#2E7D32" : k === "green" || k === "glass" ? "#FFFFFF" : "#6CC36C"} /></span>{l}
          </button>
        ))}
      </div>

      {style === "glass" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 150px", gap: 14, alignItems: "center", marginBottom: 16, ...glassVars({ glass }) }}>
          <div>
            {[["icons", "Icon transparency"], ["cards", "Card transparency"]].map(([k, l]) => (
              <div key={k} style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 700, color: TEXT, marginBottom: 4 }}><span>{l}</span><span style={{ color: MUTED }}>{glass[k]}%</span></div>
                <input type="range" min="0" max="95" step="5" value={glass[k]} onChange={(e) => setGlass({ ...glass, [k]: Number(e.target.value) })} onPointerUp={saveGlass} onKeyUp={saveGlass} onTouchEnd={saveGlass} style={{ width: "100%", accentColor: G }} />
              </div>
            ))}
            <button style={{ ...s.btnGhost, padding: 0, fontSize: 12, color: GD, fontWeight: 700 }} onClick={() => { setGlass(GLASS_DEFAULT); save({ glass: GLASS_DEFAULT }) }}>Back to default</button>
          </div>
          {/* live preview over a busy background so the see-through shows */}
          <div style={{ borderRadius: 14, padding: 12, background: "repeating-linear-gradient(125deg,#2b5876 0 18px,#f7b267 18px 36px,#4e4376 36px 54px)" }}>
            <div className="glasscard" style={{ borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="tile3d glass" style={{ width: 38, height: 38, borderRadius: 11, "--tint": "#6CC36C" }}><Icon name="bolt" size={18} color="#FFFFFF" /></span>
              <div style={{ fontWeight: 800, fontSize: 13, color: INK, ...tileText(layout)?.title }}>Preview</div>
            </div>
          </div>
        </div>
      )}

      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 6 }}>Font (whole app)</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 150px), 1fr))", gap: 8, marginBottom: 16 }}>
        {Object.entries(FONTS).map(([k, f]) => {
          const on = (layout.font || "inter") === k
          return <button key={k} onClick={() => { applyFont(k); save({ font: k }) }} style={{ border: `2px solid ${on ? G : BORDER}`, background: on ? GSOFT : SURFACE, borderRadius: 12, padding: "10px 12px", textAlign: "left", color: on ? GD : TEXT, fontFamily: f.css }}>
            <div style={{ fontWeight: 800, fontSize: 17 }}>Aa Empire</div><div style={{ fontSize: 12 }}>{f.label}</div>
          </button>
        })}
      </div>

      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED, marginBottom: 6 }}>Tile text color</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 16 }}>
        {TEXT_COLORS.map((c) => { const on = (layout.text || "") === c; return (
          <button key={c || "auto"} title={c || "Automatic (matches light or dark mode)"} onClick={() => save({ text: c })} style={{ minWidth: 34, height: 34, padding: c ? 0 : "0 10px", borderRadius: 17, background: c || SURFACE, border: on ? `3px solid ${G}` : `1px solid ${BORDER}`, boxShadow: "inset 0 0 0 2px rgba(0,0,0,.08)", fontSize: 12, fontWeight: 700, color: TEXT, cursor: "pointer" }}>{c ? "" : "Auto"}</button>) })}
        <label title="Pick any color" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: MUTED, cursor: "pointer" }}>
          <input type="color" value={/^#[0-9a-f]{6}$/i.test(layout.text || "") ? layout.text : "#ffffff"} onChange={(e) => { const v = e.target.value; clearTimeout(window.__ehTextT); window.__ehTextT = setTimeout(() => save({ text: v }), 400) }} style={{ width: 34, height: 34, padding: 0, border: `1px solid ${BORDER}`, borderRadius: 17, background: "transparent", cursor: "pointer" }} /> Custom
        </label>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: MUTED }}>Tiles</div>
        <div style={{ fontSize: 12, color: FAINT }}>Arrows move · switch shows or hides · tap the name to edit</div>
      </div>
      {list.map((t, i) => {
        const isOpen = open === t.id, off = hidden.has(t.id), col = tileColor(t, layout)
        return (
          <div key={t.id} style={{ borderTop: `1px solid ${BG}`, opacity: off ? 0.55 : 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0" }}>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <button title="Move up" disabled={i === 0} onClick={() => move(i, -1)} style={{ ...s.btnGhost, padding: "0 6px", opacity: i === 0 ? 0.3 : 1 }}><Icon name="up" size={16} /></button>
                <button title="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)} style={{ ...s.btnGhost, padding: "0 6px", opacity: i === list.length - 1 ? 0.3 : 1, transform: "rotate(180deg)" }}><Icon name="up" size={16} /></button>
              </div>
              <span className={`tile3d ${style !== "3d" ? style : ""}`} style={{ width: 36, height: 36, borderRadius: 10, flexShrink: 0, ...tileVars(t, layout) }}><Icon name={t.icon} size={17} color={tileIconColor(t, layout)} /></span>
              <button onClick={() => setOpen(isOpen ? "" : t.id)} style={{ flex: 1, minWidth: 0, textAlign: "left", background: "transparent", border: "none", padding: 0 }}>
                <div style={{ fontWeight: 700, color: INK, fontSize: 14 }}>{tileName(t, layout)}</div>
                <div style={{ fontSize: 12, color: MUTED }}>{tileName(t, layout) !== t.name ? `${t.name} · ` : ""}{isOpen ? "Close" : "Edit name, text and color"}</div>
              </button>
              <Toggle on={!off} onChange={() => toggleHidden(t.id)} />
            </div>
            {isOpen && (
              <div style={{ background: PANEL, borderRadius: 10, padding: 12, marginBottom: 10 }}>
                <label style={s.label}>Name on your Home screen</label>
                <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                  <input style={s.input} value={names[t.id] ?? ""} placeholder={t.name} maxLength={28} onChange={(e) => setNames({ ...names, [t.id]: e.target.value })} onBlur={() => saveName(t.id)} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
                  {(names[t.id] || "") && <button style={s.btnGhost} onClick={() => { setNames({ ...names, [t.id]: "" }); save({ names: { ...(layout.names || {}), [t.id]: "" } }) }}>Reset</button>}
                </div>
                <label style={s.label}>Text under the name</label>
                <div style={{ display: "flex", gap: 8, marginBottom: 4 }}>
                  <input style={s.input} value={descs[t.id] ?? ""} placeholder={t.desc} maxLength={60} onChange={(e) => setDescs({ ...descs, [t.id]: e.target.value })} onBlur={() => saveDesc(t.id)} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
                  {(descs[t.id] || "") && <button style={s.btnGhost} onClick={() => { setDescs({ ...descs, [t.id]: "" }); save({ descs: { ...(layout.descs || {}), [t.id]: "" } }) }}>Reset</button>}
                </div>
                <div style={{ fontSize: 11.5, color: FAINT, marginBottom: 12 }}>Leave blank for the standard text. Type a single space to hide it.</div>
                <label style={s.label}>Icon color</label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {TILE_COLORS.map((c) => <button key={c} title={c} onClick={() => setColor(t.id, c)} style={{ width: 30, height: 30, borderRadius: 15, background: c, border: col.toLowerCase() === c.toLowerCase() ? `3px solid ${INK}` : `1px solid ${BORDER}`, boxShadow: "inset 0 0 0 2px rgba(0,0,0,.08)" }} />)}
                  {layout.colors?.[t.id] && <button style={{ ...s.btnGhost, fontSize: 12 }} onClick={() => { const c = { ...(layout.colors || {}) }; delete c[t.id]; save({ colors: c }) }}>Default</button>}
                </div>
              </div>
            )}
          </div>
        )
      })}
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}><button style={s.btnGhost} onClick={reset}>Reset to standard layout</button></div>
    </Section>
  )
}
