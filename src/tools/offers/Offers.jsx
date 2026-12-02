// ─── Offers: employment offer letters (admins) ───────────────────────────────
// Build an Apprentice or Journeyman offer from dropdowns, watch the letter update live,
// then Send: the server stamps today's date on the company signatures, saves a PDF,
// and emails the candidate a personal signing link (from the connected admin@ mailbox).
// Routes: #/offers · #/offers/<id> · #/offers/settings
import { useEffect, useMemo, useRef, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, MUTED, FAINT, BORDER, PANEL, SURFACE, WARN, WSOFT, DANGER } from "../../theme.js"
import { Icon, Modal } from "../../ui.jsx"
import { go } from "../../router.js"
import { addDays, today } from "../../dates.js"
import { renderOfferHTML, previewHTML, assetsFor, checkOffer, DEFAULTS, ROLES, SIGNERS } from "./offerTemplate.js"

export async function callOffers(body) {
  const { data, error } = await supabase.functions.invoke("offers", { body })
  if (error) {
    try { const j = await error.context?.json?.(); if (j?.error) return { error: j.error } } catch { /* fall through */ }
    return { error: "Couldn't reach the server. Try again." }
  }
  return data || {}
}

const STATUS = {
  draft: ["Draft", MUTED, "#eef0f2"],
  sent: ["Sent", "#1d4ed8", "#e8efff"],
  viewed: ["Opened", "#7c3aed", "#f1eafe"],
  signed: ["Signed", GD, GSOFT],
  declined: ["Declined", DANGER, "#fdecea"],
  void: ["Void", FAINT, "#f1f1ef"],
}
const Status = ({ st }) => { const [l, c, b] = STATUS[st] || STATUS.draft; return <span style={s.badge(c, b)}>{l}</span> }
const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "")
const fmtD = (d) => { if (!d) return ""; const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) }

// Letter fields kept in offers.data (name, email, role live in their own columns).
const DATA_KEYS = Object.keys(DEFAULTS).filter((k) => !["role", "firstName", "lastName", "sentDate"].includes(k))
const newData = (role) => {
  const d = Object.fromEntries(DATA_KEYS.map((k) => [k, DEFAULTS[k]]))
  return { ...d, startMode: "fixed", acceptBy: addDays(today(), 14), payRate: role === "apprentice" ? 28 : "", transport: role === "apprentice" ? "rideAlong" : "own" }
}

function useSignatures() {
  const [sigs, setSigs] = useState({})
  const load = async () => {
    const { data } = await supabase.from("offer_signatures").select("signer,data_url")
    setSigs(Object.fromEntries((data || []).map((r) => [r.signer, r.data_url])))
  }
  useEffect(() => { load() }, [])
  return [sigs, load]
}

// ─── Letter preview (scaled iframe) ──────────────────────────────────────────
export function LetterPreview({ html, maxWidth = 816 }) {
  const box = useRef(null); const [w, setW] = useState(600)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width)); if (box.current) ro.observe(box.current)
    return () => ro.disconnect()
  }, [])
  const scale = Math.min(1, w / maxWidth), H = 4 * 1056 + 5 * 16 + 32
  return (
    <div ref={box} style={{ width: "100%", height: H * scale, overflow: "hidden", borderRadius: 12, background: "#d9dcd6" }}>
      <iframe title="Offer letter preview" srcDoc={previewHTML(html)} sandbox="allow-same-origin"
        style={{ width: maxWidth, height: H, border: 0, transform: `scale(${scale})`, transformOrigin: "0 0", display: "block" }} />
    </div>
  )
}

// ─── Main ────────────────────────────────────────────────────────────────────
export default function Offers({ user, route }) {
  const sub = route[1]
  if (sub === "settings") return <Settings user={user} />
  if (sub) return <Editor user={user} id={sub} />
  return <List user={user} />
}

function List({ user }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState(""); const [mail, setMail] = useState(null)
  const load = async () => {
    const { data, error } = await supabase.from("offers").select("id,role,first_name,last_name,email,status,sent_at,viewed_at,signed_at,selected_start_date,declined_at,created_at,last_error").order("created_at", { ascending: false })
    if (error) setErr("Couldn't load offers."); else setRows(data)
  }
  useEffect(() => { load(); callOffers({ action: "gmail_status" }).then(setMail) }, [])

  const create = async (role) => {
    const { data, error } = await supabase.from("offers").insert({ role, data: newData(role) }).select("id").single()
    if (error) return setErr("Couldn't create the offer.")
    go(`offers/${data.id}`)
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        <div style={{ fontSize: 13, color: MUTED, maxWidth: 560, lineHeight: 1.5 }}>
          Build an offer, check the letter, and send it. The candidate gets an email with a personal link to review and sign online. The signed PDF comes back to {mail?.email || "admin@"} automatically.
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={s.btnSecondary} onClick={() => go("offers/settings")}><span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Icon name="mail" size={15} /> Email setup</span></button>
          <button style={{ ...s.btnPrimary, width: "auto", padding: "9px 15px", fontSize: 13 }} className="btn-primary" onClick={() => create("apprentice")}>+ Apprentice offer</button>
          <button style={{ ...s.btnPrimary, width: "auto", padding: "9px 15px", fontSize: 13 }} className="btn-primary" onClick={() => create("journeyman")}>+ Journeyman offer</button>
        </div>
      </div>
      {mail && !mail.connected && <div style={s.alert("warning")}>Email isn't connected yet, so offers can be built but not sent. {user.is_super ? "Open Email setup to connect admin@empireelectricnv.com." : "Ask Jacob to connect it."}</div>}
      {err && <div style={s.alert("error")}>{err}</div>}
      {!rows ? <div style={{ color: MUTED, padding: 20 }}>Loading…</div> : rows.length === 0 ? (
        <div style={{ ...s.card, textAlign: "center", color: MUTED, padding: 40 }}>No offers yet. Start one with the buttons above.</div>
      ) : (
        <div style={{ ...s.card, padding: 0, overflow: "hidden" }}>
          <table style={s.table}>
            <thead><tr><th style={s.th}>Candidate</th><th style={s.th}>Position</th><th style={s.th}>Status</th><th style={s.th}>Sent</th><th style={s.th}>Start date</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} onClick={() => go(`offers/${r.id}`)} style={{ cursor: "pointer" }}>
                <td style={s.td}><div style={{ fontWeight: 700, color: INK }}>{`${r.first_name} ${r.last_name}`.trim() || "Unnamed"}</div><div style={{ fontSize: 12, color: MUTED }}>{r.email}</div></td>
                <td style={s.td}>{ROLES[r.role]?.title}</td>
                <td style={s.td}><Status st={r.status} />{r.last_error && r.status !== "signed" && <div style={{ fontSize: 11, color: DANGER, marginTop: 3 }}>Problem: see offer</div>}</td>
                <td style={s.td}>{fmt(r.sent_at)}</td>
                <td style={s.td}>{r.status === "signed" ? fmtD(r.selected_start_date) : ""}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ─── Form bits ───────────────────────────────────────────────────────────────
const Field = ({ label, children, hint, half }) => (
  <div style={{ ...s.field, flex: half ? "1 1 150px" : "1 1 100%", minWidth: 0 }}>
    <label style={s.label}>{label}</label>{children}{hint && <div style={{ fontSize: 11, color: FAINT, marginTop: 4 }}>{hint}</div>}
  </div>
)
const Row = ({ children }) => <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>{children}</div>
const Sel = ({ value, onChange, options, disabled }) => (
  <select style={s.input} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
    {options.map(([v, l]) => <option key={String(v)} value={v}>{l}</option>)}
  </select>
)
const Section = ({ title, children }) => (
  <div style={{ ...s.card, padding: "16px 18px", marginBottom: 12 }}>
    <div style={{ fontSize: 12, fontWeight: 800, color: GD, textTransform: "uppercase", letterSpacing: ".6px", marginBottom: 12 }}>{title}</div>{children}
  </div>
)
const TIMES = ["", "6:00 AM", "6:30 AM", "7:00 AM", "7:30 AM", "8:00 AM", "8:30 AM", "9:00 AM"]

function Editor({ user, id }) {
  const [row, setRow] = useState(null); const [err, setErr] = useState(""); const [saving, setSaving] = useState(false)
  const [sigs] = useSignatures(); const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(""); const [msg, setMsg] = useState("")
  const [empSig, setEmpSig] = useState("")
  const timer = useRef(null)

  const load = async () => {
    const { data, error } = await supabase.from("offers").select("*").eq("id", id).maybeSingle()
    if (error || !data) return setErr("Offer not found.")
    setRow(data)
    if (data.status === "signed" && data.signature_path) {
      const { data: f } = await supabase.storage.from("offers").download(data.signature_path)
      if (f) { const r = new FileReader(); r.onload = () => setEmpSig(r.result); r.readAsDataURL(f) }
    }
  }
  useEffect(() => { load() }, [id])

  const draft = row?.status === "draft"
  const d = row?.data || {}
  const input = row && { ...DEFAULTS, ...d, role: row.role, firstName: row.first_name, lastName: row.last_name, sentDate: row.sent_date || d.sentDate || today(),
    ...(row.status === "signed" && empSig ? { signed: { signature: empSig, name: row.signed_name, initials: row.signed_initials, startDate: row.selected_start_date, date: row.signed_at?.slice(0, 10), email: row.email, ip: row.signed_ip, ref: row.id.slice(0, 8).toUpperCase(), atText: new Date(row.signed_at).toLocaleString() } } : {}) }
  const html = useMemo(() => (input ? renderOfferHTML(input, assetsFor(location.origin, sigs)) : ""), [JSON.stringify(input), sigs])

  const save = (patch) => {
    setRow((r) => {
      const next = { ...r, ...patch, data: { ...r.data, ...(patch.data || {}) } }
      clearTimeout(timer.current); setSaving(true)
      timer.current = setTimeout(async () => {
        const { error } = await supabase.from("offers").update({ role: next.role, first_name: next.first_name, last_name: next.last_name, email: next.email, data: next.data }).eq("id", id)
        setSaving(false); if (error) setErr(error.message)
      }, 500)
      return next
    })
  }
  const set = (k) => (v) => save({ data: { [k]: v } })
  const num = (k) => (v) => save({ data: { [k]: v === "" ? "" : Number(v) } })

  if (err && !row) return <div style={s.alert("error")}>{err}</div>
  if (!row) return <div style={{ color: MUTED, padding: 20 }}>Loading…</div>

  const warnings = checkOffer(input).filter((w) => !w.startsWith("Oscar") || !sigs.oscar)
  if (!row.email) warnings.unshift("Employee email is missing.")
  const signerKeys = [d.extendedBy, d.coSigner].filter(Boolean)
  const missingSigs = signerKeys.filter((k) => !sigs[k])
  const canSend = draft && !warnings.some((w) => w.includes("missing")) && missingSigs.length === 0

  const act = async (action, label) => {
    setBusy(label); setMsg(""); setErr("")
    const r = await callOffers({ action, id })
    setBusy("")
    if (r.error) setErr(r.error); else { setMsg(action === "send" ? `Sent to ${row.email}.` : action === "resend" ? `Emailed again to ${row.email}.` : "Done."); setConfirm(false); load() }
  }
  const duplicate = async () => {
    const { data, error } = await supabase.from("offers").insert({ role: row.role, first_name: row.first_name, last_name: row.last_name, email: row.email, data: { ...row.data, sentDate: undefined } }).select("id").single()
    if (error) return setErr("Couldn't duplicate.")
    go(`offers/${data.id}`)
  }
  const remove = async () => {
    if (!window.confirm("Delete this offer for good?")) return
    const { error } = await supabase.from("offers").delete().eq("id", id)
    if (error) setErr("Couldn't delete."); else go("offers")
  }
  const openPdf = async (path) => {
    const { data } = await supabase.storage.from("offers").createSignedUrl(path, 300)
    if (data?.signedUrl) window.open(data.signedUrl, "_blank"); else setErr("Couldn't open the PDF.")
  }

  const name = `${row.first_name} ${row.last_name}`.trim()
  const otherSigners = (ex) => [["", "None"], ...Object.entries(SIGNERS).filter(([k]) => k !== ex).map(([k, v]) => [k, v.name])]

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button style={s.btnGhost} onClick={() => go("offers")}><span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}><Icon name="back" size={15} /> All offers</span></button>
          <div style={{ fontSize: 18, fontWeight: 800, color: INK }}>{name || "New offer"}</div>
          <Status st={row.status} />
          {draft && <span style={{ fontSize: 12, color: FAINT }}>{saving ? "Saving…" : "Saved"}</span>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {row.sent_pdf_path && <button style={s.btnSecondary} onClick={() => openPdf(row.sent_pdf_path)}>Sent PDF</button>}
          {row.signed_pdf_path && <button style={s.btnSecondary} onClick={() => openPdf(row.signed_pdf_path)}>Signed PDF</button>}
          {["sent", "viewed"].includes(row.status) && <button style={s.btnSecondary} disabled={!!busy} onClick={() => act("resend", "resend")}>{busy === "resend" ? "Sending…" : "Resend email"}</button>}
          {!draft && <button style={s.btnSecondary} onClick={duplicate}>Duplicate</button>}
          {["sent", "viewed", "declined"].includes(row.status) && <button style={s.btnWarn} disabled={!!busy} onClick={() => window.confirm("Void this offer? The signing link will stop working.") && act("void", "void")}>Void</button>}
          {user.is_super && <button style={s.btnDanger} onClick={remove}>Delete</button>}
          {draft && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 18px", fontSize: 14, opacity: canSend ? 1 : 0.55 }} disabled={!canSend} onClick={() => setConfirm(true)}>Send offer</button>}
        </div>
      </div>

      {err && <div style={s.alert("error")}>{err}</div>}
      {msg && <div style={s.alert("success")}>{msg}</div>}
      {row.last_error && <div style={s.alert("warning")}>Last problem: {row.last_error}</div>}

      <div style={{ display: "flex", gap: 18, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 360px", maxWidth: 460, minWidth: 0 }}>
          {draft ? (<>
            <Section title="Employee">
              <Row>
                <Field label="First name" half><input style={s.input} value={row.first_name} onChange={(e) => save({ first_name: e.target.value })} /></Field>
                <Field label="Last name" half><input style={s.input} value={row.last_name} onChange={(e) => save({ last_name: e.target.value })} /></Field>
              </Row>
              <Field label="Email (where the offer goes)"><input style={s.input} type="email" value={row.email} onChange={(e) => save({ email: e.target.value.trim() })} placeholder="name@example.com" /></Field>
              <Row>
                <Field label="Position" half><Sel value={row.role} onChange={(v) => save({ role: v })} options={Object.entries(ROLES).map(([k, r]) => [k, r.title])} /></Field>
                <Field label="Relocating?" half><Sel value={d.relocating ? "1" : ""} onChange={(v) => set("relocating")(!!v)} options={[["", "No"], ["1", "Yes, moving for this job"]]} /></Field>
              </Row>
            </Section>

            <Section title="Pay">
              <Row>
                <Field label="Employment" half><Sel value={d.employmentType} onChange={set("employmentType")} options={[["Full-time", "Full-time"], ["Part-time", "Part-time"]]} /></Field>
                <Field label="Pay type" half><Sel value={d.payType} onChange={set("payType")} options={[["hourly", "Hourly"], ["salary", "Salary"]]} /></Field>
              </Row>
              <Row>
                <Field label={d.payType === "salary" ? "Salary ($ per year)" : "Rate ($ per hour)"} half>
                  <input style={s.input} type="number" min="0" step={d.payType === "salary" ? 500 : 0.25} value={d.payRate} onChange={(e) => num("payRate")(e.target.value)} />
                </Field>
                <Field label="Hours per week" half><Sel value={d.hoursPerWeek} onChange={num("hoursPerWeek")} options={[20, 24, 30, 32, 35, 36, 40, 45, 50].map((h) => [h, `${h} hours`])} /></Field>
              </Row>
              {d.payType === "salary" && <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.5 }}>Field electricians stay nonexempt even on salary, so the letter keeps the overtime language.</div>}
            </Section>

            <Section title="Dates">
              <Field label="Start date"><Sel value={d.startMode} onChange={set("startMode")} options={[["fixed", "Set start date"], ["window", "They pick a day within a window"]]} /></Field>
              {d.startMode === "window" ? (
                <Row>
                  <Field label="Available from" half><input style={s.input} type="date" value={d.startDate} onChange={(e) => set("startDate")(e.target.value)} /></Field>
                  <Field label="Latest start" half><input style={s.input} type="date" value={d.startWindowEnd} min={d.startDate} onChange={(e) => set("startWindowEnd")(e.target.value)} /></Field>
                </Row>
              ) : (
                <Row>
                  <Field label="First day" half><input style={s.input} type="date" value={d.startDate} onChange={(e) => set("startDate")(e.target.value)} /></Field>
                  <Field label="Report time" half><Sel value={d.reportTime} onChange={set("reportTime")} options={TIMES.map((t) => [t, t || "Not stated"])} /></Field>
                </Row>
              )}
              <Field label="Acceptance deadline" hint="The signing link stops working after this date."><input style={s.input} type="date" value={d.acceptBy} min={today()} onChange={(e) => set("acceptBy")(e.target.value)} /></Field>
              <div style={{ fontSize: 12, color: MUTED }}>Signature dates fill in automatically with the day the offer is sent.</div>
            </Section>

            <Section title="Probation and benefits">
              <Field label="Probationary period"><Sel value={d.probationDays} onChange={num("probationDays")} options={[30, 60, 90, 120, 180].map((n) => [n, `${n} days`])} /></Field>
              <Row>
                <Field label="Insurance starts" half><Sel value={d.insurance} onChange={set("insurance")} options={[["afterProbation", "After a waiting period"], ["firstOfMonth", "1st of month after waiting period"], ["date", "On a specific date"], ["none", "Not offered"]]} /></Field>
                {["afterProbation", "firstOfMonth"].includes(d.insurance) && <Field label="Waiting period" half><Sel value={d.insuranceDays} onChange={num("insuranceDays")} options={[0, 30, 60, 90].map((n) => [n, n ? `${n} days` : "None"])} /></Field>}
                {d.insurance === "date" && <Field label="Effective date" half><input style={s.input} type="date" value={d.insuranceDate} onChange={(e) => set("insuranceDate")(e.target.value)} /></Field>}
              </Row>
              {d.insurance !== "none" && <Field label="Company pays (employee-only premium)"><Sel value={d.premiumPct} onChange={num("premiumPct")} options={[100, 90, 80, 75, 50].map((n) => [n, `${n}%`])} /></Field>}
              <Row>
                <Field label="PTO amount" half><Sel value={d.ptoHours} onChange={num("ptoHours")} options={[0, 24, 40, 56, 80, 120, 160].map((n) => [n, n ? `${n} hours${n % 40 === 0 ? ` (${n / 40} wk${n > 40 ? "s" : ""})` : ""}` : "No PTO in letter"])} /></Field>
                {Number(d.ptoHours) > 0 && <Field label="PTO available after" half><Sel value={d.ptoAfterDays} onChange={num("ptoAfterDays")} options={[0, 30, 60, 90, 120, 180].map((n) => [n, n ? `${n} days` : "First day"])} /></Field>}
              </Row>
            </Section>

            <Section title="Workday">
              <Field label="Transportation"><Sel value={d.transport} onChange={set("transport")} options={[["rideAlong", "Rides from the shop with a journeyman"], ["own", "Own transportation to reporting location"], ["companyVehicle", "Company vehicle may be assigned"]]} /></Field>
            </Section>

            <Section title="Signatures">
              <Row>
                <Field label="Offer extended by" half><Sel value={d.extendedBy} onChange={(v) => save({ data: { extendedBy: v, coSigner: d.coSigner === v ? "" : d.coSigner } })} options={Object.entries(SIGNERS).map(([k, v]) => [k, v.name])} /></Field>
                <Field label="Second signer" half><Sel value={d.coSigner} onChange={set("coSigner")} options={otherSigners(d.extendedBy)} /></Field>
              </Row>
              <div style={{ fontSize: 12, color: MUTED }}>The letter asks the candidate to coordinate with whoever signs.</div>
            </Section>

            {(warnings.length > 0 || missingSigs.length > 0) && (
              <div style={{ ...s.alert("warning"), lineHeight: 1.5 }}>
                {missingSigs.map((k) => <div key={k}>• {SIGNERS[k].first}'s signature isn't uploaded yet (Email setup → Signatures).</div>)}
                {warnings.map((w) => <div key={w}>• {w}</div>)}
              </div>
            )}
          </>) : (
            <Section title="Status">
              <Info label="Sent" v={row.sent_at && `${fmt(row.sent_at)} to ${row.email}`} />
              <Info label="Opened" v={fmt(row.viewed_at)} />
              <Info label="Signed" v={row.signed_at && `${new Date(row.signed_at).toLocaleString()} as “${row.signed_name}”`} />
              <Info label="Start date" v={row.status === "signed" && fmtD(row.selected_start_date)} />
              <Info label="Declined" v={row.declined_at && `${fmt(row.declined_at)}${row.decline_reason ? `: ${row.decline_reason}` : ""}`} />
              <div style={{ fontSize: 12, color: MUTED, marginTop: 8, lineHeight: 1.5 }}>Sent offers are locked. To change terms, void it and use Duplicate to send a corrected one.</div>
            </Section>
          )}
        </div>
        <div style={{ flex: "2 1 420px", minWidth: 0 }}><LetterPreview html={html} /></div>
      </div>

      {confirm && (
        <Modal title="Send this offer?" onClose={() => setConfirm(false)} width={480}>
          <div style={{ fontSize: 14, lineHeight: 1.6, color: INK }}>
            <p style={{ marginBottom: 10 }}><b>{name}</b> ({row.email}) will get an email with the letter attached and a link to review and sign online.</p>
            <p style={{ marginBottom: 10 }}>Company signatures will be dated today. After sending, the offer is locked.</p>
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
            <button style={s.btnSecondary} onClick={() => setConfirm(false)}>Cancel</button>
            <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={!!busy} onClick={() => act("send", "send")}>{busy === "send" ? "Sending…" : "Send offer"}</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
const Info = ({ label, v }) => (v ? <div style={{ display: "flex", gap: 10, fontSize: 13, padding: "5px 0", borderBottom: `1px solid ${PANEL}` }}><div style={{ width: 82, color: MUTED, fontWeight: 600 }}>{label}</div><div style={{ flex: 1, color: INK }}>{v}</div></div> : null)

// ─── Email setup + signatures ────────────────────────────────────────────────
function Settings({ user }) {
  const [st, setSt] = useState(null); const [err, setErr] = useState(""); const [msg, setMsg] = useState("")
  const [cid, setCid] = useState(""); const [csec, setCsec] = useState(""); const [busy, setBusy] = useState("")
  const [sigs, reloadSigs] = useSignatures()
  const load = () => callOffers({ action: "gmail_status" }).then((r) => (r.error ? setErr(r.error) : setSt(r)))
  useEffect(() => {
    load()
    const q = new URLSearchParams(location.hash.split("?")[1] || "")
    const g = q.get("gmail")
    if (g) {
      if (g === "connected") setMsg("Gmail connected. Send a test email to confirm.")
      else setErr(g === "denied" ? "Google sign-in was cancelled." : g === "expired" ? "That sign-in took too long. Try Connect again." : "Google didn't return access. Try Connect again; make sure you sign in as admin@.")
      history.replaceState(null, "", "#/offers/settings")
    }
  }, [])
  const run = async (label, body, ok) => {
    setBusy(label); setErr(""); setMsg("")
    const r = await callOffers(body); setBusy("")
    if (r.error) setErr(r.error); else { ok?.(r); load() }
    return r
  }
  const uploadSig = async (signer, file) => {
    if (!file) return
    const url = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file) })
    const png = await toTransparentPng(url)
    const { error } = await supabase.from("offer_signatures").upsert({ signer, data_url: png, updated_at: new Date().toISOString() })
    if (error) setErr("Couldn't save the signature."); else { setMsg(`${SIGNERS[signer].first}'s signature saved.`); reloadSigs() }
  }

  return (
    <div style={{ maxWidth: 760 }}>
      <button style={{ ...s.btnGhost, marginBottom: 8 }} onClick={() => go("offers")}><span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}><Icon name="back" size={15} /> All offers</span></button>
      {err && <div style={s.alert("error")}>{err}</div>}
      {msg && <div style={s.alert("success")}>{msg}</div>}

      <Section title="Sending mailbox">
        {!st ? <div style={{ color: MUTED }}>Checking…</div> : (
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            {st.connected
              ? <div style={{ marginBottom: 10 }}><span style={s.badge(GD, GSOFT)}>Connected</span> Offers send from <b>{st.email}</b>.</div>
              : <div style={{ marginBottom: 10 }}><span style={s.badge(WARN, WSOFT)}>Not connected</span> Offers can't be sent until the admin@ mailbox is connected.</div>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {st.connected && <button style={s.btnSecondary} disabled={!!busy} onClick={() => run("test", { action: "gmail_test" }, (r) => setMsg(`Test sent from ${r.from} to ${r.to}.`))}>{busy === "test" ? "Sending…" : "Send me a test email"}</button>}
              {user.is_super && st.has_client && <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "9px 16px", fontSize: 13 }} disabled={!!busy}
                onClick={() => run("connect", { action: "gmail_auth_url" }, (r) => { location.href = r.url })}>{st.connected ? "Reconnect" : "Connect admin@ with Google"}</button>}
              {user.is_super && st.connected && <button style={s.btnGhost} onClick={() => window.confirm("Disconnect Gmail? Offers can't be sent until it's reconnected.") && run("dc", { action: "gmail_disconnect" })}>Disconnect</button>}
            </div>
          </div>
        )}
      </Section>

      {user.is_super && st && (
        <Section title="Google app (one-time setup)">
          <ol style={{ fontSize: 13, lineHeight: 1.65, paddingLeft: 18, color: INK }}>
            <li>Signed in as admin@empireelectricnv.com, open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a> and create a project named <b>Empire Hub</b>.</li>
            <li>APIs &amp; Services → Library → <b>Gmail API</b> → Enable.</li>
            <li>OAuth consent screen (Google Auth Platform → Branding/Audience): app name <b>Empire Hub</b>, audience <b>Internal</b>.</li>
            <li>Clients → Create client → <b>Web application</b>. Under Authorized redirect URIs add:<br /><code style={{ fontSize: 12, background: PANEL, padding: "2px 6px", borderRadius: 6, wordBreak: "break-all" }}>{st.redirect_uri}</code></li>
            <li>Paste the Client ID and Client secret below, save, then click <b>Connect admin@ with Google</b> and sign in as admin@.</li>
          </ol>
          <Row>
            <Field label="Client ID" half><input style={s.input} value={cid} onChange={(e) => setCid(e.target.value)} placeholder={st.has_client ? "Saved (paste to replace)" : "…apps.googleusercontent.com"} /></Field>
            <Field label="Client secret" half><input style={s.input} type="password" value={csec} onChange={(e) => setCsec(e.target.value)} placeholder={st.has_client ? "Saved" : ""} /></Field>
          </Row>
          <button style={s.btnSecondary} disabled={!cid || !csec || !!busy} onClick={() => run("save", { action: "gmail_save_client", client_id: cid, client_secret: csec }, () => { setCid(""); setCsec(""); setMsg("Saved. Now click Connect admin@ with Google.") })}>Save Google app</button>
        </Section>
      )}

      <Section title="Signatures">
        <div style={{ fontSize: 13, color: MUTED, marginBottom: 12 }}>These are stamped on offers when they're sent. {user.is_super ? "Upload a PNG or JPG on a white or clear background." : "Only Jacob can change them."}</div>
        {Object.entries(SIGNERS).map(([k, v]) => (
          <div key={k} style={{ display: "flex", alignItems: "center", gap: 14, padding: "10px 0", borderTop: `1px solid ${PANEL}`, flexWrap: "wrap" }}>
            <div style={{ width: 190 }}><div style={{ fontWeight: 700, color: INK }}>{v.name}</div><div style={{ fontSize: 12, color: MUTED }}>{v.title}</div></div>
            <div style={{ width: 200, height: 60, background: "#fff", border: `1px solid ${BORDER}`, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {sigs[k] ? <img src={sigs[k]} alt="" style={{ maxWidth: 190, maxHeight: 54 }} /> : <span style={{ fontSize: 12, color: FAINT }}>Not uploaded</span>}
            </div>
            {user.is_super && <label style={{ ...s.btnSecondary, display: "inline-block" }}>{sigs[k] ? "Replace" : "Upload"}<input type="file" accept="image/png,image/jpeg" style={{ display: "none" }} onChange={(e) => uploadSig(k, e.target.files[0])} /></label>}
          </div>
        ))}
      </Section>
    </div>
  )
}

// White/gray paper → clear background, ink → near-black; cropped and sized ~900px wide.
async function toTransparentPng(dataUrl) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl })
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0)
  const px = x.getImageData(0, 0, c.width, c.height), a = px.data
  let minX = c.width, minY = c.height, maxX = 0, maxY = 0
  for (let i = 0; i < a.length; i += 4) {
    const lum = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]
    const al = Math.max(0, Math.min(255, (255 - lum) * 1.25))
    a[i] = a[i + 1] = a[i + 2] = 17; a[i + 3] = al < 12 ? 0 : al
    if (a[i + 3]) { const p = i / 4, px_ = p % c.width, py = (p / c.width) | 0; if (px_ < minX) minX = px_; if (px_ > maxX) maxX = px_; if (py < minY) minY = py; if (py > maxY) maxY = py }
  }
  x.putImageData(px, 0, 0)
  if (maxX <= minX) return c.toDataURL("image/png")
  const w = maxX - minX + 17, h = maxY - minY + 17, scale = Math.min(1, 900 / w)
  const o = document.createElement("canvas"); o.width = Math.round(w * scale); o.height = Math.round(h * scale)
  o.getContext("2d").drawImage(c, minX - 8, minY - 8, w, h, 0, 0, o.width, o.height)
  return o.toDataURL("image/png")
}
