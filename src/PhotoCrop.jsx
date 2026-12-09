// ─── Photo crop: drag to move, slider or pinch/scroll to zoom, round preview ─────
// <PhotoCrop src={url or object URL} onCancel={() => …} onDone={(blob) => …} />
// Returns a 600×600 JPEG. Works with mouse and touch. No libraries.
import { useEffect, useRef, useState } from "react"
import { s, G, INK, MUTED, BORDER } from "./theme.js"
import { Modal } from "./ui.jsx"

const V = 280      // viewport size on screen
const OUT = 600    // output size

export default function PhotoCrop({ src, title = "Crop photo", onCancel, onDone }) {
  const [img, setImg] = useState(null); const [err, setErr] = useState("")
  const [zoom, setZoom] = useState(1); const [pos, setPos] = useState({ x: 0, y: 0 })
  const [busy, setBusy] = useState(false)
  const drag = useRef(null), pts = useRef(new Map()), pinch = useRef(null)

  useEffect(() => {
    const i = new Image(); i.crossOrigin = "anonymous"
    i.onload = () => { setImg(i); const b = Math.max(V / i.naturalWidth, V / i.naturalHeight); setZoom(1); setPos({ x: (V - i.naturalWidth * b) / 2, y: (V - i.naturalHeight * b) / 2 }) }
    i.onerror = () => setErr("Couldn't open that photo. Try another one.")
    i.src = src
  }, [src])

  const base = img ? Math.max(V / img.naturalWidth, V / img.naturalHeight) : 1
  const sc = base * zoom
  const w = img ? img.naturalWidth * sc : 0, h = img ? img.naturalHeight * sc : 0
  // Keep the photo covering the whole circle.
  const clamp = (p, ww = w, hh = h) => ({ x: Math.min(0, Math.max(V - ww, p.x)), y: Math.min(0, Math.max(V - hh, p.y)) })
  const zoomTo = (z, cx = V / 2, cy = V / 2) => {
    if (!img) return
    const nz = Math.min(5, Math.max(1, z)), ns = base * nz
    // zoom around the point (cx, cy) in the viewport
    const ix = (cx - pos.x) / sc, iy = (cy - pos.y) / sc
    const np = { x: cx - ix * ns, y: cy - iy * ns }
    setZoom(nz); setPos(clamp(np, img.naturalWidth * ns, img.naturalHeight * ns))
  }

  const down = (e) => { e.currentTarget.setPointerCapture(e.pointerId); pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.current.size === 1) drag.current = { x: e.clientX, y: e.clientY, p: pos }; else { const [a, b] = [...pts.current.values()]; pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom }; drag.current = null } }
  const move = (e) => {
    if (!pts.current.has(e.pointerId)) return
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch.current && pts.current.size >= 2) { const [a, b] = [...pts.current.values()]; zoomTo(pinch.current.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.current.d); return }
    if (drag.current) setPos(clamp({ x: drag.current.p.x + e.clientX - drag.current.x, y: drag.current.p.y + e.clientY - drag.current.y }))
  }
  const up = (e) => { pts.current.delete(e.pointerId); if (pts.current.size < 2) pinch.current = null; if (!pts.current.size) drag.current = null; else { const [a] = [...pts.current.values()]; drag.current = { x: a.x, y: a.y, p: pos } } }
  const wheel = (e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); zoomTo(zoom * (e.deltaY < 0 ? 1.08 : 0.93), e.clientX - r.left, e.clientY - r.top) }
  const ref = useRef(null)
  useEffect(() => { const el = ref.current; if (!el) return; el.addEventListener("wheel", wheel, { passive: false }); return () => el.removeEventListener("wheel", wheel) })

  const done = () => {
    if (!img) return
    setBusy(true)
    const c = document.createElement("canvas"); c.width = OUT; c.height = OUT
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, OUT, OUT)
    ctx.imageSmoothingQuality = "high"
    ctx.drawImage(img, -pos.x / sc, -pos.y / sc, V / sc, V / sc, 0, 0, OUT, OUT)
    try { c.toBlob((b) => { setBusy(false); b ? onDone(b) : setErr("Couldn't crop that photo.") }, "image/jpeg", 0.88) }
    catch { setBusy(false); setErr("Couldn't crop that photo (it may be from another site). Upload it again from your device.") }
  }

  return (
    <Modal title={title} onClose={onCancel} width={380}>
      {err ? <div style={s.alert("error")}>{err}</div> : <>
        <div ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          style={{ position: "relative", width: V, height: V, margin: "0 auto", overflow: "hidden", borderRadius: 16, background: "#111", touchAction: "none", cursor: drag.current ? "grabbing" : "grab", userSelect: "none" }}>
          {img && <img src={src} alt="" draggable={false} crossOrigin="anonymous" style={{ position: "absolute", left: pos.x, top: pos.y, width: w, height: h, maxWidth: "none", pointerEvents: "none" }} />}
          {/* darken outside the circle */}
          <div style={{ position: "absolute", inset: 0, borderRadius: "50%", boxShadow: "0 0 0 999px rgba(0,0,0,.55)", border: "2px solid rgba(255,255,255,.85)", pointerEvents: "none" }} />
          {!img && <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#aaa", fontSize: 13 }}>Loading…</div>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "16px 4px 6px" }}>
          <span style={{ fontSize: 16, color: MUTED }}>−</span>
          <input type="range" min="1" max="5" step="0.01" value={zoom} onChange={(e) => zoomTo(Number(e.target.value))} style={{ flex: 1, accentColor: G }} aria-label="Zoom" />
          <span style={{ fontSize: 18, color: MUTED }}>+</span>
        </div>
        <div style={{ fontSize: 12, color: MUTED, textAlign: "center", marginBottom: 14 }}>Drag to move · slide, pinch or scroll to zoom</div>
      </>}
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
        <button style={s.btnSecondary} onClick={onCancel}>Cancel</button>
        {!err && <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={done} disabled={!img || busy}>{busy ? "Saving…" : "Use photo"}</button>}
      </div>
    </Modal>
  )
}
