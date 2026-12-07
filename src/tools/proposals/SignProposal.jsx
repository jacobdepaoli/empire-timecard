// ─── Public proposal page: #/proposal/<token> (customer, no hub login) ───────
// Read the proposal, type name, draw signature, agree to sign electronically → accepted.
// The server creates the job and job number and emails the accepted PDF.
import { useEffect, useRef, useState } from "react"
import { s, G, GD, GSOFT, INK, MUTED, BORDER } from "../../theme.js"
import { SignaturePad, Icon } from "../../ui.jsx"
import { callProposals, DocPreview, PdfView } from "./Proposals.jsx"

const longDate = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" }) }
const money = (n) => "$" + Math.round(Number(n) || 0).toLocaleString("en-US")

export default function SignProposal({ token }) {
  const [p, setP] = useState(null); const [err, setErr] = useState(""); const [name, setName] = useState(""); const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false); const [formErr, setFormErr] = useState(""); const [done, setDone] = useState(null)
  const [declining, setDeclining] = useState(false); const [reason, setReason] = useState("")
  const [choice, setChoice] = useState("")
  const pad = useRef(null)
  const load = async () => { const r = await callProposals({ action: "public_get", token }); if (r.error) setErr(r.error); else { setP(r); setName((n) => n || r.customerName || "") } }
  useEffect(() => { document.title = "Your proposal · Empire Electric"; load() }, [token])

  const accept = async () => {
    setFormErr("")
    if (name.trim().length < 3) return setFormErr("Type your full name.")
    if (!pad.current || pad.current.isEmpty()) return setFormErr("Draw your signature in the box.")
    if (!consent) return setFormErr("Check the box to agree to sign electronically.")
    if (p.choices?.length && !choice) return setFormErr("Choose which option you're accepting.")
    setBusy(true)
    const r = await callProposals({ action: "public_accept", token, name, consent, choice, signature: pad.current.toDataURL() })
    setBusy(false)
    if (r.error) return setFormErr(r.error)
    setDone(r); load()
  }
  const decline = async () => { setBusy(true); const r = await callProposals({ action: "public_decline", token, reason }); setBusy(false); if (r.error) setFormErr(r.error); else { setDeclining(false); load() } }

  const wrap = (children) => (
    <div style={{ minHeight: "100vh", background: "#ecede9" }}>
      <div style={{ background: "#1c1b17", padding: "14px 18px", display: "flex", justifyContent: "center", borderBottom: `4px solid ${G}` }}><img src="/offers/logo.svg" alt="Empire Electric" style={{ height: 54 }} /></div>
      <div style={{ maxWidth: 900, margin: "0 auto", padding: "20px 14px 60px" }}>{children}</div>
    </div>
  )
  if (err) return wrap(<div style={{ ...s.card, textAlign: "center", padding: 34 }}><div style={{ fontSize: 18, fontWeight: 800, color: INK, marginBottom: 8 }}>We couldn't open this proposal</div><div style={{ color: MUTED }}>{err}</div></div>)
  if (!p) return wrap(<div style={{ textAlign: "center", padding: 40 }}><Icon name="spinner" size={24} color={G} spin /></div>)

  const accepted = p.status === "accepted", declined = p.status === "declined"
  const pdfUrl = done?.pdfUrl || p.pdfUrl
  return wrap(<>
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: GD, letterSpacing: ".6px" }}>PROPOSAL {p.number}</div>
      <div style={{ fontSize: "clamp(22px,4vw,30px)", fontWeight: 800, color: INK }}>{accepted ? "Thank you! Your proposal is accepted." : declined ? "Proposal declined" : p.title}</div>
      {!accepted && !declined && <div style={{ color: MUTED, fontSize: 14, marginTop: 4 }}>{p.choices?.length ? `${p.choices.length} options: ${p.choices.map((x) => `${x.label} ${money(x.total)}`).join(" or ")}.` : `Total ${money(p.total)}.`} Valid through {longDate(p.validUntil)}. Review it below and accept at the bottom of the page.</div>}
    </div>
    {accepted && (
      <div style={{ ...s.card, background: GSOFT, borderColor: "#cfe6ad" }}>
        <div style={{ fontSize: 14, color: INK, lineHeight: 1.55 }}>Your job number is <b>{done?.jobNumber || p.jobNumber}</b>. A copy has been emailed to you, and we'll be in touch to schedule the work.</div>
        {pdfUrl && <a href={pdfUrl} style={{ ...s.btnPrimary, display: "inline-block", width: "auto", marginTop: 12, textDecoration: "none", padding: "10px 18px", fontSize: 14 }}>Download accepted proposal (PDF)</a>}
      </div>
    )}
    {declined && <div style={s.card}>Thanks for letting us know. If anything changes, reply to the proposal email.</div>}
    {p.uploaded ? <PdfView url={p.viewUrl} /> : <DocPreview html={p.html} />}
    {(p.attachments || []).length > 0 && (
      <div style={{ ...s.card, marginTop: 16 }}>
        <div style={{ fontSize: 16, fontWeight: 800, color: INK, marginBottom: 8 }}>Supporting documents</div>
        {p.attachments.map((a, i) => (
          <a key={i} href={a.url} target="_blank" rel="noreferrer" style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderTop: i ? `1px solid ${BORDER}` : "none", color: INK, textDecoration: "none", fontSize: 14 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: GD, background: GSOFT, borderRadius: 6, padding: "3px 6px" }}>{(a.name.split(".").pop() || "file").slice(0, 4).toUpperCase()}</span>
            <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", fontWeight: 600 }}>{a.name}</span>
            <span style={{ fontSize: 12, color: GD, fontWeight: 700 }}>Download</span>
          </a>
        ))}
      </div>
    )}
    {!accepted && !declined && (p.expired ? <div style={{ ...s.card, marginTop: 16 }}>This proposal has expired. Reply to the proposal email and we'll update it for you.</div> : (
      <div style={{ ...s.card, marginTop: 16 }}>
        <div style={{ fontSize: 18, fontWeight: 800, color: INK, marginBottom: 14 }}>Accept and sign</div>
        {p.choices?.length > 0 && (
          <div style={s.field}>
            <label style={s.label}>Which option are you accepting?</label>
            {p.choices.map((x) => (
              <label key={x.label} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 12px", border: `1.5px solid ${choice === x.label ? G : BORDER}`, background: choice === x.label ? GSOFT : "transparent", borderRadius: 10, marginBottom: 8, cursor: "pointer" }}>
                <input type="radio" name="choice" checked={choice === x.label} onChange={() => setChoice(x.label)} style={{ marginTop: 3, accentColor: G }} />
                <span style={{ flex: 1, fontSize: 14, lineHeight: 1.4, color: INK }}><b>{x.label}</b> · {x.title}</span>
                <b style={{ fontSize: 15, color: INK }}>{money(x.total)}</b>
              </label>
            ))}
          </div>
        )}
        <div style={s.field}><label style={s.label}>Full name</label><input style={s.input} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div style={s.field}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><label style={s.label}>Draw your signature</label><button style={{ ...s.btnGhost, padding: "2px 6px", fontSize: 12 }} onClick={() => pad.current?.clear()}>Clear</button></div>
          <SignaturePad ref={pad} height={150} />
        </div>
        <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: 1.5, color: INK, margin: "6px 0 16px", cursor: "pointer" }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18, accentColor: G }} />
          <span>I agree to sign electronically. My typed name and drawn signature are my legal signature, and I accept this proposal{p.choices?.length ? (choice ? ` (${choice}) for ${money(p.choices.find((x) => x.label === choice)?.total)}` : " for the option I selected") : ` for ${money(p.total)}`} with the scope, exclusions, and terms shown.</span>
        </label>
        {formErr && <div style={s.alert("error")}>{formErr}</div>}
        <button className="btn-primary" style={s.btnPrimary} disabled={busy} onClick={accept}>{busy ? "Accepting…" : p.choices?.length ? (choice ? `Accept ${choice} · ${money(p.choices.find((x) => x.label === choice)?.total)}` : "Choose an option to accept") : `Accept proposal · ${money(p.total)}`}</button>
        <div style={{ textAlign: "center", marginTop: 14 }}>
          {!declining ? <button style={{ ...s.btnGhost, fontSize: 12 }} onClick={() => setDeclining(true)}>Decline this proposal</button> : (
            <div style={{ textAlign: "left", borderTop: `1px solid ${BORDER}`, paddingTop: 14 }}>
              <label style={s.label}>Anything you'd like to share? (optional)</label>
              <textarea style={s.textarea} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 10 }}>
                <button style={s.btnSecondary} onClick={() => setDeclining(false)}>Never mind</button>
                <button style={s.btnDanger} disabled={busy} onClick={decline}>Decline</button>
              </div>
            </div>
          )}
        </div>
      </div>
    ))}
  </>)
}
