// ─── Home screen personalization + "seen" tracking ──────────────────────────
// employees.home_layout = { order: [toolId], hidden: [toolId], names: {id: text}, colors: {id: hex},
//                           tile: "3d" | "flat" | "green" | "light" | "glass", font: key }
// employees.seen = { toolId: ISO time last opened } → "new since you looked" badges.
import { supabase } from "./supabase.js"

export const TILE_COLORS = ["#6CC36C", "#5AA9FF", "#2EC4B6", "#F5C542", "#FF9F43", "#FF6B6B", "#FF7AB6", "#B28DFF", "#FFFFFF"]
export const TILE_STYLES = [
  ["3d", "3D dark"], ["flat", "Flat dark"], ["green", "Green"], ["light", "Light"], ["glass", "Glass"],
]
// css: the font-family stack; href: Google Fonts stylesheet to load on demand (Inter is already loaded).
export const FONTS = {
  inter: { label: "Inter (default)", css: "'Inter', system-ui, -apple-system, sans-serif" },
  system: { label: "Phone default", css: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  rounded: { label: "Rounded", css: "'Nunito', system-ui, sans-serif", href: "https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800;900&display=swap" },
  barlow: { label: "Industrial", css: "'Barlow', system-ui, sans-serif", href: "https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700;800;900&display=swap" },
  slab: { label: "Slab", css: "'Roboto Slab', Georgia, serif", href: "https://fonts.googleapis.com/css2?family=Roboto+Slab:wght@400;500;600;700;800;900&display=swap" },
  mono: { label: "Typewriter", css: "'JetBrains Mono', ui-monospace, monospace", href: "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700;800&display=swap" },
}

export function loadFont(key) {
  const f = FONTS[key]
  if (f?.href && !document.querySelector(`link[data-font="${key}"]`)) {
    const l = document.createElement("link"); l.rel = "stylesheet"; l.href = f.href; l.dataset.font = key; document.head.appendChild(l)
  }
}
// App-wide font (theme.js reads --app-font).
export function applyFont(key) {
  const k = FONTS[key] ? key : "inter"
  loadFont(k)
  document.documentElement.style.setProperty("--app-font", FONTS[k].css)
  try { localStorage.setItem("eh-font", k) } catch { /* */ }
}

// Tools in this person's order, without the hidden ones (new tools show up at the end until placed).
export function arrangeTools(tools, layout = {}, { includeHidden = false } = {}) {
  const order = layout.order || []
  const pos = (id) => { const i = order.indexOf(id); return i < 0 ? 1000 + tools.findIndex((t) => t.id === id) : i }
  const hidden = new Set(layout.hidden || [])
  return [...tools].sort((a, b) => pos(a.id) - pos(b.id)).filter((t) => includeHidden || !hidden.has(t.id))
}
export const tileName = (t, layout = {}) => (layout.names?.[t.id] || "").trim() || t.name
// The line under the name. A space-only entry hides it; empty means the standard description.
export const tileDesc = (t, layout = {}) => { const v = layout.descs?.[t.id]; return v == null || v === "" ? t.desc : v.trim() }
export const tileColor = (t, layout = {}) => layout.colors?.[t.id] || (layout.tile === "light" ? "#2E7D32" : layout.tile === "green" ? "#FFFFFF" : "#6CC36C")
// Glass tiles: the tile's color tints the glass and the icon sits on it in white (dark on white glass).
export const tileIconColor = (t, layout = {}) => {
  const c = tileColor(t, layout)
  return layout.tile === "glass" ? (/^#f{3}(f{3})?$/i.test(c) ? "#1C1B17" : "#FFFFFF") : c
}
// Glass transparency (My settings sliders, 0 = most solid, 100 = clear). Defaults match the original look.
// Home tile text color (My settings). "" = the theme's normal ink. Light colors get a soft shadow so they read on wallpapers.
export const TEXT_COLORS = ["", "#FFFFFF", "#1C1B17", "#6CC36C", "#2E7D32", "#5AA9FF", "#F5C542", "#FF9F43", "#FF7AB6"]
const isLight = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return false; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 160 }
export const tileText = (layout = {}) => {
  const c = layout.text || ""
  if (!c) return null
  return { title: { color: c, textShadow: isLight(c) ? "0 1px 3px rgba(0,0,0,.55)" : "none" }, desc: { color: c, opacity: 0.85, textShadow: isLight(c) ? "0 1px 3px rgba(0,0,0,.55)" : "none" } }
}
export const GLASS_DEFAULT = { icons: 30, cards: 40 }
export const glassVars = (layout = {}) => {
  const g = { ...GLASS_DEFAULT, ...(layout.glass || {}) }
  return { "--gl-t": String(1 - g.icons / 100), "--gl-c": String(1 - g.cards / 100) }
}
export const tileVars = (t, layout = {}) => (layout.tile === "glass" ? { "--tint": tileColor(t, layout) } : {})

// Remember that this person opened a tool (clears its "new" badge everywhere they sign in).
export async function markSeen(user, setUser, toolId) {
  const now = new Date().toISOString()
  const seen = { ...(user.seen || {}), [toolId]: now }
  setUser?.((u) => (u ? { ...u, seen } : u))
  await supabase.from("employees").update({ seen }).eq("id", user.id)
}
// Default for a tool never opened: a week back, so new hires see what's recent without a huge pile.
export const seenSince = (user, toolId) => user.seen?.[toolId] || new Date(Date.now() - 7 * 86400000).toISOString()

// Number on the Home Screen app icon (installed app). The service worker bumps it on each push;
// the app sets the true total whenever Home loads.
export async function setIconBadge(n) {
  try {
    if (n > 0) await navigator.setAppBadge?.(n); else await navigator.clearAppBadge?.()
    const c = await caches.open("eh-badge"); await c.put("/badge", new Response(String(Math.max(0, n))))
  } catch { /* not supported */ }
}
