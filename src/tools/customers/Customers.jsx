// ─── Customers: customers, GCs, and vendors/subs with contacts, W-9s, COIs, and history ─────
// Admins only. #/customers = list, #/customers/<id> = one customer, #/customers/new = add.
// Our own W-9 and COI live here too (customer_docs rows with no customer) so they can be
// emailed to any GC from the same place.
import { useEffect, useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, G, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, BG, PANEL, DANGER, DSOFT, WARN, WSOFT, INK_BG, SURFACE } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"
import { go } from "../../router.js"
import QuickBooks from "./QuickBooks.jsx"

const BUCKET = "customer-docs"
const KINDS = { customer: "Customer", gc: "General contractor", vendor: "Vendor / sub" }
const KIND_SHORT = { customer: "Customer", gc: "GC", vendor: "Vendor" }
const DOC_KINDS = { w9: "W-9", coi: "Certificate of insurance (COI)", tax_exempt: "Tax-exempt certificate", contract: "Contract / MSA", credit_app: "Credit application", lien_waiver: "Lien waiver", other: "Other" }
const DOC_SHORT = { w9: "W-9", coi: "COI", tax_exempt: "Tax exempt", contract: "Contract", credit_app: "Credit app", lien_waiver: "Lien waiver", other: "Document" }
const TERMS = ["Due on receipt", "Net 15", "Net 30", "Net 45", "Net 60", "50% deposit, balance on completion", "Progress billing (monthly)"]
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`)
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const daysUntil = (iso) => iso ? Math.round((new Date(iso + "T12:00:00") - new Date(todayISO() + "T12:00:00")) / 86400000) : null
const shortDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : ""
const display = (c) => c.company || c.name || "Unnamed"
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Expiration status for a document (COIs and tax-exempt certificates expire).
function expiry(d) {
  const n = daysUntil(d.expires_on)
  if (n === null) return null
  if (n < 0) return { text: `Expired ${shortDate(d.expires_on)}`, color: DANGER, soft: DSOFT }
  if (n <= 30) return { text: `Expires ${shortDate(d.expires_on)}`, color: WARN, soft: WSOFT }
  return { text: `Good through ${shortDate(d.expires_on)}`, color: GD, soft: GSOFT }
}

async function openDoc(d) {
  const w = window.open("", "_blank")   // open first so phones don't block the popup
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(d.file_path, 3600)
  if (error || !data) { w?.close(); return alert("Couldn't open that file. Try again.") }
  if (w) w.location = data.signedUrl; else window.location.href = data.signedUrl
}

export default function Customers({ user, route }) {
  const id = route[1]
  if (id) return <CustomerPage key={id} id={id} user={user} />
  return <CustomerList user={user} />
}

// ─── List ─────────────────────────────────────────────────────────────────────
function CustomerList({ user }) {
  const [list, setList] = useState([]); const [docs, setDocs] = useState([]); const [loading, setLoading] = useState(true)
  const [q, setQ] = useState(""); const [tab, setTab] = useState("all"); const [qb, setQb] = useState(false)
  const load = async () => {
    const [c, d] = await Promise.all([
      supabase.from("customers").select("*").order("company").order("name"),
      supabase.from("customer_docs").select("id,customer_id,kind,title,file_path,file_name,file_size,expires_on,created_at").order("created_at", { ascending: false }),
    ])
    setList(c.data || []); setDocs(d.data || []); setLoading(false)
  }
  useEffect(() => { load() }, [])

  const docsBy = useMemo(() => { const m = {}; docs.forEach((d) => d.customer_id && (m[d.customer_id] ||= []).push(d)); return m }, [docs])
  const ours = docs.filter((d) => !d.customer_id)
  const counts = { all: list.filter((c) => c.active !== false).length, customer: 0, gc: 0, vendor: 0, inactive: list.filter((c) => c.active === false).length }
  list.forEach((c) => { if (c.active !== false) counts[c.kind || "customer"]++ })
  const term = q.trim().toLowerCase()
  const shown = list.filter((c) => (tab === "inactive" ? c.active === false : c.active !== false && (tab === "all" || (c.kind || "customer") === tab)))
    .filter((c) => !term || [c.name, c.company, c.contact_name, c.email, c.phone, c.city].some((v) => (v || "").toLowerCase().includes(term)))
  // Anything needing attention: expired/expiring COIs, vendors with no W-9.
  const alerts = []
  list.filter((c) => c.active !== false).forEach((c) => {
    const ds = docsBy[c.id] || []
    ds.filter((d) => d.expires_on && daysUntil(d.expires_on) <= 30).forEach((d) => alerts.push({ c, text: `${DOC_SHORT[d.kind]} ${daysUntil(d.expires_on) < 0 ? "expired" : "expires"} ${shortDate(d.expires_on)}`, bad: daysUntil(d.expires_on) < 0 }))
    if (c.kind === "vendor" && !ds.some((d) => d.kind === "w9")) alerts.push({ c, text: "No W-9 on file (needed for 1099s)", bad: false })
  })

  return (
    <div>
      <div style={s.pageHeader}>
        <div><div style={s.pageTitle}>Customers</div><div style={s.pageSub}>Customers, GCs, vendors, their contacts, W-9s, and insurance.</div></div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={{ ...s.btnSecondary, padding: "10px 14px" }} onClick={() => setQb(true)} title="Import from or export to QuickBooks">QuickBooks</button>
          <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", display: "flex", alignItems: "center", gap: 6 }} onClick={() => go("customers/new")}><Icon name="plus" size={15} color="#fff" /> Add</button>
        </div>
      </div>
      {qb && <QuickBooks list={list} onClose={() => setQb(false)} onDone={() => load()} />}

      <OurDocs docs={ours} user={user} onChanged={load} />

      {alerts.length > 0 && (
        <div style={{ ...s.card, borderLeft: `4px solid ${WARN}` }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: WARN, marginBottom: 6 }}>Needs attention</div>
          {alerts.slice(0, 8).map((a, i) => (
            <div key={i} onClick={() => go(`customers/${a.c.id}`)} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", cursor: "pointer", borderTop: i ? `1px solid ${BG}` : "none", fontSize: 14 }}>
              <span style={{ fontWeight: 700, color: INK }}>{display(a.c)}</span><span style={{ color: a.bad ? DANGER : WARN, fontWeight: 600, textAlign: "right" }}>{a.text}</span>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {[["all", "All"], ["customer", "Customers"], ["gc", "GCs"], ["vendor", "Vendors & subs"], ["inactive", "Inactive"]].map(([k, l]) => (counts[k] || k === "all") ? (
          <button key={k} onClick={() => setTab(k)} style={{ ...s.btnSecondary, padding: "7px 13px", fontSize: 13, background: tab === k ? INK_BG : SURFACE, color: tab === k ? "#fff" : TEXT, borderColor: tab === k ? INK : BORDER }}>{l} <span style={{ opacity: .6 }}>{counts[k]}</span></button>
        ) : null)}
      </div>
      <div style={{ position: "relative", maxWidth: 380, marginBottom: 16 }}>
        <span style={{ position: "absolute", left: 12, top: 12 }}><Icon name="search" size={16} color={FAINT} /></span>
        <input style={{ ...s.input, paddingLeft: 36 }} placeholder="Search name, company, phone, city…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {!loading && !shown.length && <div style={{ ...s.card, textAlign: "center", color: MUTED, padding: 40 }}>{q ? "Nobody matches that search." : "Nothing here yet. Tap Add."}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))", gap: 12 }}>
        {shown.map((c) => {
          const ds = docsBy[c.id] || []
          const coi = ds.filter((d) => d.kind === "coi").sort((a, b) => (b.expires_on || "").localeCompare(a.expires_on || ""))[0]
          const ex = coi && expiry(coi)
          return (
            <div key={c.id} className="lift" onClick={() => go(`customers/${c.id}`)} style={{ ...s.card, marginBottom: 0, cursor: "pointer", display: "flex", gap: 12, alignItems: "flex-start" }}>
              <Avatar name={display(c)} size={46} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ fontWeight: 800, color: INK, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{display(c)}</span>
                  <span style={s.badge(c.kind === "gc" ? GD : c.kind === "vendor" ? WARN : MUTED)}>{KIND_SHORT[c.kind || "customer"]}</span>
                </div>
                <div style={{ fontSize: 12.5, color: MUTED, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{[c.contact_name && c.contact_name !== display(c) ? c.contact_name : "", c.phone, c.city].filter(Boolean).join(" · ") || "No contact info"}</div>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 8 }}>
                  {ds.some((d) => d.kind === "w9") && <span style={s.badge(GD, GSOFT)}>W-9 ✓</span>}
                  {ex && <span style={s.badge(ex.color, ex.soft)}>COI {daysUntil(coi.expires_on) < 0 ? "expired" : shortDate(coi.expires_on)}</span>}
                  {c.tax_exempt && <span style={s.badge(GD, GSOFT)}>Tax exempt</span>}
                  {c.payment_terms && <span style={s.badge(MUTED)}>{c.payment_terms}</span>}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─── Our own W-9 / COI ───────────────────────────────────────────────────────
function OurDocs({ docs, user, onChanged }) {
  const [add, setAdd] = useState(null); const [send, setSend] = useState(null)
  const w9 = docs.find((d) => d.kind === "w9"), coi = docs.filter((d) => d.kind === "coi").sort((a, b) => (b.expires_on || "").localeCompare(a.expires_on || ""))[0]
  const others = docs.filter((d) => d !== w9 && d !== coi)
  const Slot = ({ kind, d }) => {
    const ex = d && expiry(d)
    return (
      <div style={{ flex: "1 1 220px", border: `1px solid ${BORDER}`, borderRadius: 12, padding: 12, display: "flex", gap: 10, alignItems: "center", background: SURFACE }}>
        <div style={{ width: 38, height: 38, borderRadius: 10, background: d ? GSOFT : PANEL, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name="file" size={18} color={d ? GD : FAINT} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, color: INK, fontSize: 14 }}>Our {DOC_SHORT[kind]}</div>
          <div style={{ fontSize: 12, color: ex ? ex.color : d ? MUTED : FAINT, fontWeight: ex ? 600 : 400 }}>{d ? (ex ? ex.text : `Uploaded ${new Date(d.created_at).toLocaleDateString()}`) : "Not uploaded yet"}</div>
        </div>
        {d && <button title="Open" style={{ ...s.btnGhost, padding: 6 }} onClick={() => openDoc(d)}><Icon name="eye" size={16} /></button>}
        <button title={d ? "Replace" : "Upload"} style={{ ...s.btnGhost, padding: 6 }} onClick={() => setAdd({ kind })}><Icon name="upload" size={16} /></button>
      </div>
    )
  }
  return (
    <div style={{ ...s.card }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
        <div><div style={{ fontWeight: 800, color: INK }}>Empire Electric's documents</div><div style={{ fontSize: 12.5, color: MUTED }}>What GCs ask us for. Upload once, email from here.</div></div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={{ ...s.btnGhost, fontSize: 13 }} onClick={() => setAdd({ kind: "other" })}>+ Other</button>
          {docs.length > 0 && <button style={{ ...s.btnSecondary, fontSize: 13, display: "flex", alignItems: "center", gap: 6 }} onClick={() => setSend({ docs: [w9, coi].filter(Boolean) })}><Icon name="mail" size={15} /> Email to a GC</button>}
        </div>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}><Slot kind="w9" d={w9} /><Slot kind="coi" d={coi} /></div>
      {others.length > 0 && <div style={{ marginTop: 8 }}>{others.map((d) => <DocRow key={d.id} d={d} user={user} onChanged={onChanged} />)}</div>}
      {add && <UploadDoc customerId={null} kind={add.kind} user={user} onClose={() => setAdd(null)} onSaved={() => { setAdd(null); onChanged() }} />}
      {send && <SendDocs docs={docs} preselect={send.docs} onClose={() => setSend(null)} />}
    </div>
  )
}

// ─── One customer ─────────────────────────────────────────────────────────────
const BLANK = { kind: "customer", company: "", name: "", contact_name: "", email: "", billing_email: "", phone: "", website: "", address: "", city: "", state: "NV", zip: "", payment_terms: "", tax_exempt: false, active: true, notes: "" }

function CustomerPage({ id, user }) {
  const isNew = id === "new"
  const [c, setC] = useState(isNew ? { ...BLANK } : null); const [saved, setSaved] = useState(isNew ? null : {})
  const [contacts, setContacts] = useState([]); const [docs, setDocs] = useState([]); const [jobs, setJobs] = useState([]); const [props, setProps] = useState([])
  const [ourDocs, setOurDocs] = useState([])
  const [err, setErr] = useState(""); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false)
  const [addDoc, setAddDoc] = useState(null); const [send, setSend] = useState(null); const [contact, setContact] = useState(null)

  const load = async () => {
    if (isNew) return
    const [cu, ct, dc, jb, pr, od] = await Promise.all([
      supabase.from("customers").select("*").eq("id", id).maybeSingle(),
      supabase.from("customer_contacts").select("*").eq("customer_id", id).order("is_primary", { ascending: false }).order("name"),
      supabase.from("customer_docs").select("*").eq("customer_id", id).order("created_at", { ascending: false }),
      supabase.from("jobs").select("id,name,job_number,status,address,created_at").eq("customer_id", id).order("created_at", { ascending: false }),
      user.can_propose || user.is_super ? supabase.from("proposals").select("id,number,title,status,total,created_at").eq("customer_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
      supabase.from("customer_docs").select("*").is("customer_id", null),
    ])
    if (!cu.data) { setErr("That customer wasn't found."); return }
    const row = { ...BLANK, ...Object.fromEntries(Object.entries(cu.data).map(([k, v]) => [k, v ?? BLANK[k] ?? ""])) }
    setC(row); setSaved(row); setContacts(ct.data || []); setDocs(dc.data || []); setJobs(jb.data || []); setProps(pr.data || []); setOurDocs(od.data || [])
  }
  useEffect(() => { load() }, [id])
  if (!c) return <div style={{ ...s.card, color: err ? DANGER : MUTED, textAlign: "center", padding: 40 }}>{err || "Loading…"}</div>

  const set = (k, v) => setC((x) => ({ ...x, [k]: v }))
  const dirty = isNew || JSON.stringify(c) !== JSON.stringify(saved)
  const save = async () => {
    if (!(c.company.trim() || c.name.trim())) return setErr("Give it a company or a name.")
    if (c.email && !EMAIL_RE.test(c.email.trim())) return setErr("That email doesn't look right.")
    setBusy(true); setErr("")
    const row = { kind: c.kind, company: c.company.trim(), name: (c.name || c.company).trim(), contact_name: c.contact_name.trim(), email: c.email.trim().toLowerCase(), billing_email: c.billing_email.trim().toLowerCase(),
      phone: c.phone.trim(), website: c.website.trim(), address: c.address.trim(), city: c.city.trim(), state: c.state.trim(), zip: c.zip.trim(), payment_terms: c.payment_terms, tax_exempt: !!c.tax_exempt, active: c.active !== false, notes: c.notes, updated_at: new Date().toISOString() }
    const r = isNew ? await supabase.from("customers").insert(row).select("id").single() : await supabase.from("customers").update(row).eq("id", id)
    setBusy(false)
    if (r.error) return setErr("Couldn't save. Try again.")
    if (isNew) return go(`customers/${r.data.id}`)
    setMsg("Saved."); setTimeout(() => setMsg(""), 2000); load()
  }
  const del = async () => {
    if (!window.confirm(`Delete ${display(c)}? Their contacts and documents are deleted too. Jobs and proposals stay but lose the link. This can't be undone.`)) return
    if (docs.length) await supabase.storage.from(BUCKET).remove(docs.map((d) => d.file_path))
    const { error } = await supabase.from("customers").delete().eq("id", id)
    if (error) return setErr("Couldn't delete. Only Jacob can delete customers.")
    go("customers")
  }

  const F = (k, label, props = {}) => (
    <div style={{ ...s.field, marginBottom: 0, gridColumn: props.span ? "1 / -1" : "auto" }}>
      <label style={s.label}>{label}</label>
      <input style={s.input} value={c[k] || ""} onChange={(e) => set(k, e.target.value)} {...props.input} />
    </div>
  )

  return (
    <div>
      <button style={{ ...s.btnGhost, display: "flex", alignItems: "center", gap: 4, padding: "4px 0", marginBottom: 10 }} onClick={() => go("customers")}><Icon name="back" size={16} /> All customers</button>
      <div style={s.pageHeader}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          <Avatar name={display(c)} size={48} />
          <div style={{ minWidth: 0 }}><div style={s.pageTitle}>{isNew ? "New customer" : display(saved)}</div><div style={s.pageSub}>{KINDS[c.kind]}{c.active === false ? " · inactive" : ""}</div></div>
        </div>
      </div>
      {err && <div style={s.alert("error")}>{err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 16, alignItems: "start" }}>
        <div style={{ ...s.card, marginBottom: 0 }}>
          <div style={{ fontWeight: 800, color: INK, marginBottom: 12 }}>Details</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
            {Object.entries(KINDS).map(([k, l]) => <button key={k} onClick={() => set("kind", k)} style={{ ...s.btnSecondary, padding: "7px 12px", fontSize: 13, background: c.kind === k ? INK_BG : SURFACE, color: c.kind === k ? "#fff" : TEXT, borderColor: c.kind === k ? INK : BORDER }}>{l}</button>)}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            {F("company", "Company", { span: true, input: { placeholder: "e.g. TMC Construction (leave blank for a homeowner)" } })}
            {F("name", "Customer name", { input: { placeholder: "Who the account is under" } })}
            {F("contact_name", "Main contact")}
            {F("phone", "Phone", { input: { type: "tel" } })}
            {F("email", "Email", { input: { type: "email" } })}
            {F("billing_email", "Billing / AP email", { input: { type: "email", placeholder: "Where invoices go" } })}
            {F("website", "Website")}
            {F("address", "Address", { span: true })}
            {F("city", "City")}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr", gap: 10 }}>{F("state", "State")}{F("zip", "ZIP")}</div>
            <div style={{ ...s.field, marginBottom: 0 }}>
              <label style={s.label}>Payment terms</label>
              <select style={s.input} value={c.payment_terms || ""} onChange={(e) => set("payment_terms", e.target.value)}>
                <option value="">Not set</option>{[...new Set([...TERMS, c.payment_terms].filter(Boolean))].map((t) => <option key={t}>{t}</option>)}
              </select>
            </div>
            <div style={{ ...s.field, marginBottom: 0, display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 8 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: TEXT, cursor: "pointer" }}><input type="checkbox" checked={!!c.tax_exempt} onChange={(e) => set("tax_exempt", e.target.checked)} style={{ accentColor: G, width: 17, height: 17 }} /> Tax exempt</label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: TEXT, cursor: "pointer" }}><input type="checkbox" checked={c.active !== false} onChange={(e) => set("active", e.target.checked)} style={{ accentColor: G, width: 17, height: 17 }} /> Active</label>
            </div>
            <div style={{ ...s.field, marginBottom: 0, gridColumn: "1 / -1" }}><label style={s.label}>Notes</label><textarea style={s.textarea} value={c.notes || ""} onChange={(e) => set("notes", e.target.value)} placeholder="Gate codes, billing quirks, who to call…" /></div>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 14 }}>
            <div>{!isNew && user.is_super && <button style={{ ...s.btnGhost, color: DANGER, fontSize: 13 }} onClick={del}>Delete customer</button>}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {msg && <span style={{ color: GD, fontWeight: 700, fontSize: 13 }}>{msg}</span>}
              <button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : isNew ? "Create customer" : "Save changes"}</button>
            </div>
          </div>
        </div>

        {!isNew && <div>
          <div style={s.card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <div style={{ fontWeight: 800, color: INK }}>Documents</div>
              <div style={{ display: "flex", gap: 6 }}>
                {(docs.length > 0 || ourDocs.length > 0) && <button style={{ ...s.btnGhost, fontSize: 13, display: "flex", alignItems: "center", gap: 5 }} onClick={() => setSend({})}><Icon name="mail" size={14} /> Email</button>}
                <button style={{ ...s.btnSecondary, fontSize: 13, padding: "7px 12px" }} onClick={() => setAddDoc({ kind: c.kind === "vendor" ? "w9" : "coi" })}>+ Upload</button>
              </div>
            </div>
            <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 8 }}>{c.kind === "vendor" ? "Their W-9 (for 1099s), insurance certificate, and lien waivers." : "Their tax-exempt certificate, contracts, credit application, and anything they've sent."}</div>
            {!docs.length && <div style={{ fontSize: 13, color: FAINT, padding: "8px 0" }}>No documents yet.</div>}
            {docs.map((d) => <DocRow key={d.id} d={d} user={user} onChanged={load} />)}
          </div>

          <div style={s.card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <div style={{ fontWeight: 800, color: INK }}>Contacts</div>
              <button style={{ ...s.btnSecondary, fontSize: 13, padding: "7px 12px" }} onClick={() => setContact({ name: "", title: "", email: "", phone: "", notes: "", is_primary: !contacts.length })}>+ Add</button>
            </div>
            {!contacts.length && <div style={{ fontSize: 13, color: FAINT, padding: "8px 0" }}>Add the PM, superintendent, AP, or anyone else you deal with.</div>}
            {contacts.map((p) => (
              <div key={p.id} onClick={() => setContact(p)} style={{ display: "flex", gap: 10, alignItems: "center", padding: "9px 0", borderTop: `1px solid ${BG}`, cursor: "pointer" }}>
                <Avatar name={p.name} size={34} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, color: INK, fontSize: 14 }}>{p.name}{p.is_primary && <span style={{ ...s.badge(GD, GSOFT), marginLeft: 6 }}>Primary</span>}</div>
                  <div style={{ fontSize: 12.5, color: MUTED }}>{[p.title, p.phone, p.email].filter(Boolean).join(" · ")}</div>
                </div>
                {p.phone && <a href={`tel:${p.phone}`} onClick={(e) => e.stopPropagation()} style={{ ...s.btnGhost, padding: 6 }} title="Call">📞</a>}
                {p.email && <a href={`mailto:${p.email}`} onClick={(e) => e.stopPropagation()} style={{ ...s.btnGhost, padding: 6, display: "flex" }} title="Email"><Icon name="mail" size={16} /></a>}
              </div>
            ))}
          </div>

          <div style={s.card}>
            <div style={{ fontWeight: 800, color: INK, marginBottom: 6 }}>Jobs {jobs.length > 0 && <span style={{ color: FAINT, fontWeight: 600 }}>{jobs.length}</span>}</div>
            {!jobs.length && <div style={{ fontSize: 13, color: FAINT }}>No jobs linked yet. Accepted proposals create them automatically.</div>}
            {jobs.map((j) => (
              <div key={j.id} onClick={() => go("jobs")} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "8px 0", borderTop: `1px solid ${BG}`, cursor: "pointer", fontSize: 14 }}>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{j.job_number && <strong style={{ color: GD }}>{j.job_number} </strong>}<span style={{ color: INK }}>{j.name.replace(`${j.job_number} · `, "")}</span></span>
                <span style={s.badge(j.status === "Active" ? GD : MUTED)}>{j.status}</span>
              </div>
            ))}
          </div>

          {props.length > 0 && (
            <div style={s.card}>
              <div style={{ fontWeight: 800, color: INK, marginBottom: 6 }}>Proposals <span style={{ color: FAINT, fontWeight: 600 }}>{props.length}</span></div>
              {props.map((p) => (
                <div key={p.id} onClick={() => go(`proposals/${p.id}`)} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "8px 0", borderTop: `1px solid ${BG}`, cursor: "pointer", fontSize: 14 }}>
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><strong style={{ color: MUTED }}>{p.number} </strong><span style={{ color: INK }}>{p.title}</span></span>
                  <span style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}><span style={{ fontWeight: 700 }}>${Math.round(p.total || 0).toLocaleString()}</span><span style={s.badge(p.status === "accepted" ? GD : MUTED)}>{p.status}</span></span>
                </div>
              ))}
            </div>
          )}
        </div>}
      </div>

      {addDoc && <UploadDoc customerId={id} kind={addDoc.kind} user={user} onClose={() => setAddDoc(null)} onSaved={() => { setAddDoc(null); load() }} />}
      {contact && <ContactModal contact={contact} customerId={id} onClose={() => setContact(null)} onSaved={() => { setContact(null); load() }} />}
      {send && <SendDocs docs={[...ourDocs, ...docs]} preselect={ourDocs.filter((d) => ["w9", "coi"].includes(d.kind))} customer={saved} contacts={contacts} onClose={() => setSend(null)} />}
    </div>
  )
}

function DocRow({ d, user, onChanged }) {
  const ex = expiry(d)
  const del = async () => {
    if (!window.confirm(`Delete "${d.title || DOC_KINDS[d.kind]}"?`)) return
    await supabase.storage.from(BUCKET).remove([d.file_path])
    await supabase.from("customer_docs").delete().eq("id", d.id); onChanged()
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderTop: `1px solid ${BG}` }}>
      <div style={{ width: 34, height: 34, borderRadius: 9, background: GSOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 10, fontWeight: 800, color: GD }}>{DOC_SHORT[d.kind].slice(0, 4).toUpperCase()}</div>
      <div style={{ flex: 1, minWidth: 0, cursor: "pointer" }} onClick={() => openDoc(d)}>
        <div style={{ fontWeight: 700, color: INK, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{d.title || DOC_KINDS[d.kind]}</div>
        <div style={{ fontSize: 12, color: MUTED }}>{DOC_KINDS[d.kind]} · {kb(d.file_size)}{ex && <span style={{ color: ex.color, fontWeight: 700 }}> · {ex.text}</span>}</div>
      </div>
      <button title="Open" style={{ ...s.btnGhost, padding: 6 }} onClick={() => openDoc(d)}><Icon name="eye" size={16} /></button>
      <button title="Delete" style={{ ...s.btnGhost, padding: 6 }} onClick={del}><Icon name="trash" size={15} color={FAINT} /></button>
    </div>
  )
}

function UploadDoc({ customerId, kind: k0, user, onClose, onSaved }) {
  const [kind, setKind] = useState(k0); const [title, setTitle] = useState(""); const [expires, setExpires] = useState(""); const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("")
  const save = async () => {
    if (!file) return setErr("Pick the file.")
    if (file.size > 50 * 1048576) return setErr("That file is over 50 MB.")
    setBusy(true); setErr("")
    const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80)
    const path = `${customerId || "company"}/${Date.now()}-${safe}`
    const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || "application/octet-stream" })
    if (up.error) { setBusy(false); return setErr("Upload failed. Try again.") }
    const { error } = await supabase.from("customer_docs").insert({ customer_id: customerId, kind, title: title.trim() || DOC_KINDS[kind], file_path: path, file_name: file.name, file_size: file.size, expires_on: expires || null, created_by: user.id, created_by_name: user.name })
    setBusy(false)
    if (error) { await supabase.storage.from(BUCKET).remove([path]); return setErr("Couldn't save. Try again.") }
    onSaved()
  }
  return (
    <Modal title={customerId ? "Upload a document" : "Upload our document"} onClose={onClose} width={460}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={s.field}><label style={s.label}>Type</label>
        <select style={s.input} value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(DOC_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <div style={s.field}><label style={s.label}>Name (optional)</label><input style={s.input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === "coi" ? "e.g. 2027 general liability COI" : DOC_KINDS[kind]} /></div>
      {["coi", "tax_exempt", "contract"].includes(kind) && <div style={s.field}><label style={s.label}>Expires (optional)</label><input type="date" style={s.input} value={expires} onChange={(e) => setExpires(e.target.value)} /></div>}
      <div style={s.field}><label style={s.label}>File</label>
        <label style={{ ...s.btnSecondary, display: "flex", alignItems: "center", gap: 8, cursor: "pointer", justifyContent: "center" }}><Icon name="upload" size={16} /> {file ? file.name : "Choose a PDF or photo"}
          <input type="file" accept="application/pdf,image/*,.doc,.docx" style={{ display: "none" }} onChange={(e) => setFile(e.target.files[0] || null)} /></label></div>
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy} onClick={save}>{busy ? "Uploading…" : "Upload"}</button></div>
    </Modal>
  )
}

function ContactModal({ contact, customerId, onClose, onSaved }) {
  const [f, setF] = useState({ ...contact }); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false)
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }))
  const save = async () => {
    if (!f.name.trim()) return setErr("Add a name.")
    if (f.email && !EMAIL_RE.test(f.email.trim())) return setErr("That email doesn't look right.")
    setBusy(true)
    if (f.is_primary) await supabase.from("customer_contacts").update({ is_primary: false }).eq("customer_id", customerId).neq("id", f.id || "00000000-0000-0000-0000-000000000000")
    const row = { customer_id: customerId, name: f.name.trim(), title: f.title.trim(), email: f.email.trim().toLowerCase(), phone: f.phone.trim(), notes: f.notes, is_primary: !!f.is_primary }
    const { error } = f.id ? await supabase.from("customer_contacts").update(row).eq("id", f.id) : await supabase.from("customer_contacts").insert(row)
    setBusy(false); if (error) return setErr("Couldn't save."); onSaved()
  }
  const del = async () => { if (!window.confirm(`Remove ${f.name}?`)) return; await supabase.from("customer_contacts").delete().eq("id", f.id); onSaved() }
  return (
    <Modal title={f.id ? f.name : "Add contact"} onClose={onClose} width={460}>
      {err && <div style={s.alert("error")}>{err}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>Name</label><input style={s.input} value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>Title</label><input style={s.input} value={f.title || ""} onChange={(e) => set("title", e.target.value)} placeholder="PM, Super, AP…" /></div>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>Phone</label><input type="tel" style={s.input} value={f.phone || ""} onChange={(e) => set("phone", e.target.value)} /></div>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>Email</label><input type="email" style={s.input} value={f.email || ""} onChange={(e) => set("email", e.target.value)} /></div>
        <div style={{ ...s.field, marginBottom: 0, gridColumn: "1 / -1" }}><label style={s.label}>Notes</label><input style={s.input} value={f.notes || ""} onChange={(e) => set("notes", e.target.value)} /></div>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, margin: "14px 0", cursor: "pointer" }}><input type="checkbox" checked={!!f.is_primary} onChange={(e) => set("is_primary", e.target.checked)} style={{ accentColor: G, width: 17, height: 17 }} /> Primary contact</label>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
        <div>{f.id && <button style={{ ...s.btnGhost, color: DANGER, fontSize: 13 }} onClick={del}>Remove</button>}</div>
        <div style={{ display: "flex", gap: 10 }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy} onClick={save}>Save</button></div>
      </div>
    </Modal>
  )
}

// Email documents as attachments from admin@ (through the proposals server function).
function SendDocs({ docs, preselect = [], customer, contacts = [], onClose }) {
  const emails = [...new Set([customer?.email, customer?.billing_email, ...contacts.map((p) => p.email)].filter(Boolean))]
  const [to, setTo] = useState(emails[0] || ""); const [note, setNote] = useState("")
  const [pick, setPick] = useState(new Set(preselect.map((d) => d.id)))
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [done, setDone] = useState("")
  const toggle = (id) => setPick((x) => { const n = new Set(x); n.has(id) ? n.delete(id) : n.add(id); return n })
  const send = async () => {
    const list = to.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
    if (!list.length || list.some((x) => !EMAIL_RE.test(x))) return setErr("Enter a valid email address.")
    if (!pick.size) return setErr("Pick at least one document.")
    setBusy(true); setErr("")
    const { data, error } = await supabase.functions.invoke("proposals", { body: { action: "send_docs", to: list, doc_ids: [...pick], note: note.trim(), customer_id: customer?.id || null } })
    setBusy(false)
    if (error || data?.error) return setErr(data?.error || "Couldn't send. Try again.")
    setDone(`Sent to ${list.join(", ")}.`)
  }
  return (
    <Modal title="Email documents" onClose={onClose} width={480}>
      {err && <div style={s.alert("error")}>{err}</div>}
      {done ? <><div style={s.alert("success")}>{done}</div><div style={{ display: "flex", justifyContent: "flex-end" }}><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} onClick={onClose}>Done</button></div></> : <>
        <div style={s.field}><label style={s.label}>To</label><input style={s.input} value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com (separate several with commas)" list="docs-emails" />
          <datalist id="docs-emails">{emails.map((e) => <option key={e} value={e} />)}</datalist></div>
        <div style={s.field}><label style={s.label}>Attach</label>
          <div style={{ border: `1px solid ${BORDER}`, borderRadius: 10 }}>
            {docs.map((d) => (
              <label key={d.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderBottom: `1px solid ${BG}`, cursor: "pointer" }}>
                <input type="checkbox" checked={pick.has(d.id)} onChange={() => toggle(d.id)} style={{ accentColor: G, width: 17, height: 17 }} />
                <span style={{ fontSize: 14, color: INK, flex: 1 }}>{!d.customer_id ? "Our " : ""}{d.title || DOC_KINDS[d.kind]}</span><span style={{ fontSize: 12, color: FAINT }}>{kb(d.file_size)}</span>
              </label>
            ))}
          </div></div>
        <div style={s.field}><label style={s.label}>Note (optional)</label><textarea style={s.textarea} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Here's our W-9 and current COI for the Greg St job." /></div>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 12 }}>Sends from the hub's email (admin@) with replies going to info@.</div>
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}><button style={s.btnSecondary} onClick={onClose}>Cancel</button><button style={{ ...s.btnPrimary, width: "auto", padding: "10px 22px" }} disabled={busy} onClick={send}>{busy ? "Sending…" : "Send"}</button></div>
      </>}
    </Modal>
  )
}
