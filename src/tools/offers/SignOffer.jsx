// ─── Public offer signing page: #/offer/<token> (no hub login) ───────────────
// The candidate reads the letter, picks a start day if the offer has a window,
// initials, types their name, draws a signature, agrees to sign electronically, and signs.
// Everything is checked again on the server (offers Edge Function).
import { useEffect, useRef, useState } from "react"
import { s, G, GD, GSOFT, INK, MUTED, FAINT, BORDER, SIDE, DANGER } from "../../theme.js"
import { SignaturePad, Icon } from "../../ui.jsx"
import { callOffers, LetterPreview } from "./Offers.jsx"

const longDate = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" }) }

export default function SignOffer({ token }) {
  const [o, setO] = useState(null); const [err, setErr] = useState("")
  const [start, setStart] = useState(""); const [initials, setInitials] = useState(""); const [name, setName] = useState("")
  const [consent, setConsent] = useState(false); const [busy, setBusy] = useState(false); const [formErr, setFormErr] = useState("")
  const [done, setDone] = useState(null); const [declining, setDeclining] = useState(false); const [reason, setReason] = useState("")
  const pad = useRef(null)

  const load = async () => {
    const r = await callOffers({ action: "public_get", token })
    if (r.error) setErr(r.error); else { setO(r); setName(r.fullName || "") }
  }
  useEffect(() => { document.title = "Your offer · Empire Electric"; load() }, [token])

  const sign = async () => {
    setFormErr("")
    if (o.startMode === "window" && !start) return setFormErr("Pick your start date.")
    if (!initials.trim()) return setFormErr("Enter your initials.")
    if (name.trim().length < 3) return setFormErr("Type your full name.")
    if (!pad.current || pad.current.isEmpty()) return setFormErr("Draw your signature in the box.")
    if (!consent) return setFormErr("Check the box to agree to sign electronically.")
    setBusy(true)
    const r = await callOffers({ action: "public_sign", token, start_date: start, initials, name, consent, signature: pad.current.toDataURL() })
    setBusy(false)
    if (r.error) return setFormErr(r.error)
    setDone(r); load()
  }
  const decline = async () => {
    setBusy(true); const r = await callOffers({ action: "public_decline", token, reason }); setBusy(false)
    if (r.error) setFormErr(r.error); else { setDeclining(false); load() }
  }

  const wrap = (children) => (
    <div style={{ minHeight: "100vh", background: "#ecede9" }}>
      <div style={{ background: "#000", padding: "14px 18px", display: "flex", justifyContent: "center" }}>
        <img src="/offers/logo.svg" alt="Empire Electric" style={{ height: 54 }} />
      </div>
      <div style={{ maxWidth: 900, margin: "0 auto", padding: "20px 14px 60px" }}>{children}</div>
    </div>
  )

  if (err) return wrap(<div style={{ ...s.card, textAlign: "center", padding: 34 }}><div style={{ fontSize: 18, fontWeight: 800, color: INK, marginBottom: 8 }}>We couldn't open this offer</div><div style={{ color: MUTED }}>{err}</div></div>)
  if (!o) return wrap(<div style={{ textAlign: "center", padding: 40, color: MUTED }}><Icon name="spinner" size={24} color={G} spin /></div>)

  const signed = o.status === "signed", declined = o.status === "declined"
  const pdfUrl = done?.pdfUrl || o.pdfUrl
  return wrap(<>
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: GD, letterSpacing: ".6px", textTransform: "uppercase" }}>{o.roleTitle}</div>
      <div style={{ fontSize: "clamp(22px,4vw,30px)", fontWeight: 800, color: INK, letterSpacing: "-.5px" }}>
        {signed ? `Welcome to Empire, ${o.firstName}!` : declined ? "Offer declined" : `${o.firstName}, here's your offer`}
      </div>
      {!signed && !declined && <div style={{ color: MUTED, fontSize: 14, marginTop: 4 }}>Read the letter below, then sign at the bottom of the page. Please sign by {longDate(o.acceptBy)}.</div>}
    </div>

    {signed && (
      <div style={{ ...s.card, background: GSOFT, borderColor: "#cfe6ad" }}>
        <div style={{ fontWeight: 800, color: GD, fontSize: 16, marginBottom: 6 }}>Your offer is signed.</div>
        <div style={{ fontSize: 14, color: INK, lineHeight: 1.55 }}>Start date: <b>{longDate(o.selectedStartDate)}</b>. A copy has been emailed to you, and you can download it here any time this week.</div>
        {pdfUrl && <a href={pdfUrl} style={{ ...s.btnPrimary, display: "inline-block", width: "auto", marginTop: 12, textDecoration: "none", padding: "10px 18px", fontSize: 14 }}>Download signed offer (PDF)</a>}
      </div>
    )}
    {declined && <div style={{ ...s.card }}>Thanks for letting us know. If you change your mind or have questions, reply to the offer email.</div>}

    <LetterPreview html={o.html} />

    {!signed && !declined && (o.deadlinePassed ? (
      <div style={{ ...s.card, marginTop: 16 }}>The acceptance deadline for this offer has passed. Please reply to the offer email to talk with us.</div>
    ) : (
      <div style={{ ...s.card, marginTop: 16 }}>
        <div style={{ fontSize: 18, fontWeight: 800, color: INK, marginBottom: 14 }}>Accept and sign</div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {o.startMode === "window" ? (
            <div style={{ ...s.field, flex: "1 1 200px" }}>
              <label style={s.label}>Your start date</label>
              <input style={s.input} type="date" min={o.startDate} max={o.startWindowEnd} value={start} onChange={(e) => setStart(e.target.value)} />
              <div style={{ fontSize: 12, color: FAINT, marginTop: 4 }}>Any day from {longDate(o.startDate)} to {longDate(o.startWindowEnd)}</div>
            </div>
          ) : (
            <div style={{ ...s.field, flex: "1 1 200px" }}><label style={s.label}>Start date</label><div style={{ padding: "11px 0", fontWeight: 700 }}>{longDate(o.startDate)}</div></div>
          )}
          <div style={{ ...s.field, flex: "0 1 120px" }}><label style={s.label}>Initials</label><input style={s.input} value={initials} maxLength={4} onChange={(e) => setInitials(e.target.value.toUpperCase())} /></div>
          <div style={{ ...s.field, flex: "1 1 220px" }}><label style={s.label}>Full legal name</label><input style={s.input} value={name} onChange={(e) => setName(e.target.value)} /></div>
        </div>
        <div style={s.field}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <label style={s.label}>Draw your signature</label>
            <button style={{ ...s.btnGhost, padding: "2px 6px", fontSize: 12 }} onClick={() => pad.current?.clear()}>Clear</button>
          </div>
          <SignaturePad ref={pad} height={150} />
        </div>
        <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: 1.5, color: INK, margin: "6px 0 16px", cursor: "pointer" }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18, accentColor: G }} />
          <span>I agree to sign this offer electronically. My typed name and drawn signature are my legal signature, and I accept the {o.roleTitle} position under the terms in this letter.</span>
        </label>
        {formErr && <div style={s.alert("error")}>{formErr}</div>}
        <button className="btn-primary" style={s.btnPrimary} disabled={busy} onClick={sign}>{busy ? "Signing…" : "Sign and accept offer"}</button>
        <div style={{ textAlign: "center", marginTop: 14 }}>
          {!declining ? <button style={{ ...s.btnGhost, fontSize: 12 }} onClick={() => setDeclining(true)}>I'd like to decline this offer</button> : (
            <div style={{ textAlign: "left", borderTop: `1px solid ${BORDER}`, paddingTop: 14 }}>
              <label style={s.label}>Anything you'd like to share? (optional)</label>
              <textarea style={s.textarea} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 10 }}>
                <button style={s.btnSecondary} onClick={() => setDeclining(false)}>Never mind</button>
                <button style={s.btnDanger} disabled={busy} onClick={decline}>Decline offer</button>
              </div>
            </div>
          )}
        </div>
      </div>
    ))}
  </>)
}
