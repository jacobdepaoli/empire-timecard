// QuickBooks file sync for the Customers list: download a file QuickBooks imports, and bring in
// QuickBooks' customer / vendor list, merged into the hub without duplicates (see qbsync.js).
import { useState } from "react"
import { supabase } from "../../supabase.js"
import { s, GD, GSOFT, INK, MUTED, FAINT, BORDER, PANEL, WARN } from "../../theme.js"
import { Modal } from "../../ui.jsx"
import { readTable, detectColumns, toRecords, planImport, exportCsv, FIELD_LABELS } from "./qbsync.js"

const ACTION = { add: ["New", GD, GSOFT], update: ["Update", "#1d4ed8", "#e8efff"], same: ["Already matches", MUTED, PANEL] }
const FIELD_NAMES = { qb_name: "QuickBooks name", company: "Company", name: "Name", contact_name: "Contact", email: "Email", phone: "Phone", website: "Website", address: "Street", city: "City", state: "State", zip: "ZIP", payment_terms: "Terms", notes: "Notes", active: "Active" }
const Step = ({ n, children }) => <div style={{ display: "flex", gap: 8, fontSize: 13, lineHeight: 1.5, color: INK, marginBottom: 4 }}><b style={{ color: GD, minWidth: 14 }}>{n}.</b><span>{children}</span></div>

export default function QuickBooks({ list, onClose, onDone }) {
  const [tab, setTab] = useState("in")
  return (
    <Modal title="QuickBooks" onClose={onClose} width={860}>
      <div style={{ display: "flex", gap: 6, marginBottom: 16 }}>
        {[["in", "Bring in from QuickBooks"], ["out", "Send to QuickBooks"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} style={{ ...s.btnSecondary, padding: "8px 14px", fontSize: 13, background: tab === k ? INK : undefined, color: tab === k ? "#fff" : undefined, borderColor: tab === k ? INK : BORDER }}>{l}</button>
        ))}
      </div>
      {tab === "in" ? <ImportPane list={list} onDone={onDone} /> : <ExportPane list={list} onDone={onDone} />}
    </Modal>
  )
}

// ─── Send to QuickBooks ───────────────────────────────────────────────────────
function ExportPane({ list, onDone }) {
  const [which, setWhich] = useState("customers"); const [inactive, setInactive] = useState(false); const [msg, setMsg] = useState("")
  const rows = list.filter((c) => (which === "vendors" ? c.kind === "vendor" : c.kind !== "vendor") && (inactive || c.active !== false))
  const download = async () => {
    const copy = rows.map((c) => ({ ...c }))
    const csv = exportCsv(copy)
    const a = document.createElement("a")
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
    a.download = `Empire Hub ${which === "vendors" ? "vendors" : "customers"} for QuickBooks.csv`
    document.body.appendChild(a); a.click(); a.remove()
    // Remember the name each record goes into QuickBooks under, so the next import matches it.
    const now = new Date().toISOString()
    const toLink = copy.filter((c) => c.__qbName && c.__qbName !== c.qb_name)
    for (const c of toLink) await supabase.from("customers").update({ qb_name: c.__qbName, qb_synced_at: now }).eq("id", c.id)
    setMsg(`Downloaded ${copy.length} ${which === "vendors" ? "vendors" : "customers"}.`)
    if (toLink.length) onDone?.(false)
  }
  return (
    <div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>Which list</label>
          <select style={{ ...s.input, width: "auto" }} value={which} onChange={(e) => setWhich(e.target.value)}>
            <option value="customers">Customers and GCs</option><option value="vendors">Vendors and subs</option>
          </select></div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, color: INK, paddingBottom: 10 }}><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> Include inactive</label>
        <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px" }} disabled={!rows.length} onClick={download}>Download {rows.length} for QuickBooks (.csv)</button>
      </div>
      {msg && <div style={s.alert("success")}>{msg}</div>}
      <div style={{ background: PANEL, borderRadius: 10, padding: "12px 14px" }}>
        <div style={{ fontWeight: 800, color: INK, marginBottom: 6 }}>Then, in QuickBooks Online</div>
        {which === "vendors"
          ? <><Step n={1}>Go to <b>Expenses → Vendors</b>, click the arrow next to <b>New vendor</b>, and pick <b>Import vendors</b>.</Step><Step n={2}>Upload this file. The columns line up with QuickBooks' own template, so the mapping fills itself in. Check it and click Import.</Step></>
          : <><Step n={1}>Go to <b>Sales → Customers</b>, click the arrow next to <b>New customer</b>, and pick <b>Import customers</b>.</Step><Step n={2}>Upload this file. The columns line up with QuickBooks' own template, so the mapping fills itself in. Check it and click Import.</Step></>}
        <Step n={3}>QuickBooks skips names it already has, so re-importing doesn't make duplicates. To update an existing QuickBooks customer, edit it in QuickBooks.</Step>
        <div style={{ fontWeight: 800, color: INK, margin: "10px 0 6px" }}>QuickBooks Desktop</div>
        <Step n={1}><b>File → Utilities → Import → Excel Files</b>, choose {which === "vendors" ? "Vendors" : "Customers"}, and pick this file (open it in Excel and save as .xlsx first if Desktop asks).</Step>
      </div>
    </div>
  )
}

// ─── Bring in from QuickBooks ─────────────────────────────────────────────────
function ImportPane({ list, onDone }) {
  const [kind, setKind] = useState("customer"); const [mode, setMode] = useState("fill")
  const [file, setFile] = useState(null); const [rows, setRows] = useState(null); const [det, setDet] = useState(null)
  const [skip, setSkip] = useState({}); const [err, setErr] = useState(""); const [busy, setBusy] = useState(""); const [done, setDone] = useState("")
  const load = async (f) => {
    setErr(""); setDone(""); setSkip({})
    if (!f) return
    try {
      const r = await readTable(f)
      const d = detectColumns(r)
      if (d.map.qb_name == null && d.map.company == null) throw new Error("I couldn't find a customer or company name column in that file. Use QuickBooks' customer list export (see the steps).")
      setFile(f); setRows(r); setDet(d)
    } catch (e) { setErr(e.message || "Couldn't read that file."); setFile(null); setRows(null) }
  }
  const recs = rows && det ? toRecords(rows, det, kind) : []
  const pool = list.filter((c) => kind === "vendor" ? c.kind === "vendor" : c.kind !== "vendor")
  const plan = recs.length ? planImport(recs, pool, { kind, mode }) : []
  const live = plan.filter((p, i) => !skip[i] && p.action !== "same")
  const n = (a) => plan.filter((p, i) => !skip[i] && p.action === a).length
  const setCol = (field, idx) => setDet({ ...det, map: { ...det.map, [field]: idx === "" ? undefined : Number(idx) } })

  const apply = async () => {
    setBusy("Merging…"); setErr("")
    const now = new Date().toISOString()
    try {
      const adds = live.filter((p) => p.action === "add").map((p) => ({ ...p.row, qb_synced_at: now }))
      for (let i = 0; i < adds.length; i += 200) {
        const { error } = await supabase.from("customers").insert(adds.slice(i, i + 200))
        if (error) throw new Error("Couldn't add customers: " + error.message)
      }
      let k = 0
      for (const p of live.filter((x) => x.action === "update")) {
        const { error } = await supabase.from("customers").update({ ...p.patch, qb_synced_at: now, updated_at: now }).eq("id", p.match.id)
        if (error) throw new Error(`Couldn't update ${p.match.company || p.match.name}: ${error.message}`)
        setBusy(`Updating ${++k}…`)
      }
      // Matched records that were already the same still get linked to their QuickBooks name.
      for (const p of plan.filter((x, i) => !skip[i] && x.action === "same" && x.rec.qb_name && x.match.qb_name !== x.rec.qb_name))
        await supabase.from("customers").update({ qb_name: p.rec.qb_name, qb_synced_at: now }).eq("id", p.match.id)
      setDone(`Done: ${adds.length} added, ${live.length - adds.length} updated, ${n("same")} already matched. Nothing was duplicated.`)
      setRows(null); setFile(null); onDone?.(false)
    } catch (e) { setErr(e.message) }
    setBusy("")
  }

  return (
    <div>
      {!rows && <div style={{ background: PANEL, borderRadius: 10, padding: "12px 14px", marginBottom: 14 }}>
        <div style={{ fontWeight: 800, color: INK, marginBottom: 6 }}>Get the list out of QuickBooks</div>
        <Step n={1}><b>QuickBooks Online:</b> {kind === "vendor" ? <>Expenses → Vendors</> : <>Sales → Customers</>}, then the <b>Export</b> icon above the list (next to the printer) → <b>Export to Excel</b>.</Step>
        <Step n={2}><b>QuickBooks Desktop:</b> {kind === "vendor" ? "Vendor Center" : "Customer Center"} → <b>Excel</b> → <b>Export {kind === "vendor" ? "Vendor" : "Customer"} List</b> (any Excel or CSV file works).</Step>
        <Step n={3}>Upload that file here. You'll see exactly what will be added and updated before anything changes.</Step>
      </div>}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 12 }}>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>This file is</label>
          <select style={{ ...s.input, width: "auto" }} value={kind} onChange={(e) => setKind(e.target.value)}><option value="customer">Customers (new ones added as Customer)</option><option value="vendor">Vendors</option></select></div>
        <div style={{ ...s.field, marginBottom: 0 }}><label style={s.label}>When both have a value</label>
          <select style={{ ...s.input, width: "auto" }} value={mode} onChange={(e) => setMode(e.target.value)}><option value="fill">Keep the hub's (only fill blanks)</option><option value="qb">Use QuickBooks'</option></select></div>
        <label className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 18px", cursor: "pointer" }}>{file ? "Choose a different file" : "Choose QuickBooks file (.xls, .xlsx or .csv)"}
          <input type="file" hidden accept=".xlsx,.csv,.txt,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { load(e.target.files?.[0]); e.target.value = "" }} /></label>
      </div>
      {err && <div style={s.alert("error")}>{err}</div>}
      {done && <div style={s.alert("success")}>{done}</div>}

      {rows && det && <>
        <details style={{ marginBottom: 12 }}>
          <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 700, color: INK }}>Columns read from {file?.name} ({recs.length} {kind === "vendor" ? "vendors" : "customers"}). Fix one if it's wrong.</summary>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 230px), 1fr))", gap: 8, marginTop: 10 }}>
            {Object.keys(FIELD_LABELS).map((f) => (
              <label key={f} style={{ fontSize: 12, color: MUTED }}>{FIELD_LABELS[f]}
                <select style={{ ...s.input, padding: "5px 8px", fontSize: 12, marginTop: 2 }} value={det.map[f] ?? ""} onChange={(e) => setCol(f, e.target.value)}>
                  <option value="">(not in file)</option>{det.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select></label>
            ))}
          </div>
        </details>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          {["add", "update", "same"].map((a) => <span key={a} style={{ ...s.badge(ACTION[a][1], ACTION[a][2]), fontSize: 12 }}>{ACTION[a][0]}: {n(a)}</span>)}
        </div>
        <div style={{ maxHeight: 380, overflow: "auto", border: `1px solid ${BORDER}`, borderRadius: 10 }}>
          {plan.map((p, i) => (
            <div key={i} style={{ display: "flex", gap: 10, padding: "9px 12px", borderTop: i ? `1px solid ${BORDER}` : "none", opacity: skip[i] ? 0.45 : 1, alignItems: "flex-start" }}>
              <input type="checkbox" checked={!skip[i]} disabled={p.action === "same"} onChange={(e) => setSkip({ ...skip, [i]: !e.target.checked })} style={{ marginTop: 3 }} />
              <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b style={{ color: INK }}>{p.rec.qb_name}</b>
                  <span style={s.badge(ACTION[p.action][1], ACTION[p.action][2])}>{ACTION[p.action][0]}</span>
                  {p.match && <span style={{ fontSize: 12, color: FAINT }}>matches {p.match.company || p.match.name} ({p.why})</span>}
                </div>
                {p.action === "add" && <div style={{ color: MUTED, fontSize: 12 }}>{[p.rec.contact_name, p.rec.email, p.rec.phone, [p.rec.city, p.rec.state].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</div>}
                {p.action === "update" && <div style={{ color: MUTED, fontSize: 12 }}>{Object.entries(p.patch).map(([f, v]) => `${FIELD_NAMES[f] || f}: ${p.match[f] ? `${p.match[f]} → ` : ""}${v}`).join(" · ")}</div>}
                {mode === "fill" && p.conflicts?.filter((c) => !(c.f in p.patch)).length > 0 && <div style={{ color: WARN, fontSize: 12 }}>Kept the hub's: {p.conflicts.filter((c) => !(c.f in p.patch)).map((c) => `${FIELD_NAMES[c.f] || c.f} (QuickBooks has "${c.v}")`).join(" · ")}</div>}
              </div>
            </div>
          ))}
          {!plan.length && <div style={{ padding: 20, color: MUTED, textAlign: "center" }}>No customers found in that file.</div>}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={!!busy || !live.length} onClick={apply}>{busy || (live.length ? `Merge ${n("add")} new and ${n("update")} updates` : "Nothing to change")}</button>
        </div>
      </>}
      {!rows && <div style={{ fontSize: 12, color: FAINT, marginTop: 8 }}>Matching, in order: the QuickBooks name the hub already knows, then email, then company or name (ignoring Inc/LLC and punctuation), then phone. A QuickBooks list imported twice changes nothing the second time.</div>}
    </div>
  )
}
