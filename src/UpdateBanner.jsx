// "The hub was updated" bar. A tab left open keeps running the old code until it reloads, so new
// features look missing. Checks the deployed index.html on focus and every 10 minutes, and offers a reload.
import { useEffect, useState } from "react"

const scriptOf = (html) => (/<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html) || [])[1] || ""

export default function UpdateBanner() {
  const [stale, setStale] = useState(false)
  useEffect(() => {
    if (import.meta.env.DEV) return
    const mine = document.querySelector('script[type="module"][src]')?.getAttribute("src") || ""
    if (!mine) return
    let busy = false
    const check = async () => {
      if (busy || document.visibilityState !== "visible") return
      busy = true
      try {
        const r = await fetch(`/?v=${Date.now()}`, { cache: "no-store" })
        const live = scriptOf(await r.text())
        if (live && live !== mine) setStale(true)
      } catch { /* offline */ }
      busy = false
    }
    const t = setInterval(check, 10 * 60 * 1000)
    document.addEventListener("visibilitychange", check)
    window.addEventListener("focus", check)
    check()
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check) }
  }, [])
  if (!stale) return null
  return (
    <div style={{ position: "fixed", left: "50%", bottom: 16, transform: "translateX(-50%)", zIndex: 9999, background: "#1C1B17", color: "#fff", borderRadius: 12, padding: "10px 12px 10px 16px", display: "flex", gap: 12, alignItems: "center", boxShadow: "0 6px 24px rgba(0,0,0,.3)", fontSize: 14, maxWidth: "calc(100vw - 24px)" }}>
      <span>Empire Hub was updated.</span>
      <button onClick={() => location.reload()} style={{ background: "#4AA04A", color: "#fff", border: 0, borderRadius: 8, padding: "7px 14px", fontWeight: 700, cursor: "pointer" }}>Reload</button>
    </div>
  )
}
