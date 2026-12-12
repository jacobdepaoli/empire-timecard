// ─── Import hours from a QuickBooks export (CSV or Excel) into hours_imports ─────────────────
// Works with QuickBooks Online "Time Activities by Employee Detail" (employee name as a section row,
// "Total for …" rows, Duration as h:mm) and with flat exports that have an employee column
// (QuickBooks Time, other timesheet apps). Columns are detected automatically and can be changed.
// Imported hours count in Training > Hours log only. They never touch time_logs, timecards or QB Export.
import { useMemo, useState } from "react"
import { supabase } from "../../supabase.js"
import { s, GD, GSOFT, INK, TEXT, MUTED, FAINT, BORDER, PANEL, WARN } from "../../theme.js"
import { Icon, Modal, Avatar } from "../../ui.jsx"

// ─── file reading ──────────────────────────────────────────────────────────────
export function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false
  text = text.replace(/^﻿/, "")
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c; continue }
    if (c === '"') q = true
    else if (c === ",") { row.push(cell); cell = "" }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = "" }
    else cell += c
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row) }
  return rows
}

// Minimal .xlsx reader: unzip with the browser's DecompressionStream, read the first sheet.
async function inflate(bytes) {
  const ds = new DecompressionStream("deflate-raw")
  const out = new Blob([bytes]).stream().pipeThrough(ds)
  return new Uint8Array(await new Response(out).arrayBuffer())
}
async function unzip(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf), files = {}
  let eocd = -1
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error("That Excel file couldn't be read.")
  let p = v.getUint32(eocd + 16, true); const n = v.getUint16(eocd + 10, true)
  for (let k = 0; k < n; k++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), el = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true)
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl))
    files[name] = { method, size, off }
    p += 46 + nl + el + cl
  }
  return async (name) => {
    const f = files[name]; if (!f) return null
    const start = f.off + 30 + v.getUint16(f.off + 26, true) + v.getUint16(f.off + 28, true)
    const raw = u8.subarray(start, start + f.size)
    return new TextDecoder().decode(f.method === 8 ? await inflate(raw) : raw)
  }
}
async function parseXlsx(buf) {
  const get = await unzip(buf)
  const xml = (t) => new DOMParser().parseFromString(t || "<x/>", "application/xml")
  const shared = [...xml(await get("xl/sharedStrings.xml")).getElementsByTagName("si")].map((si) => [...si.getElementsByTagName("t")].map((t) => t.textContent).join(""))
  // First sheet in workbook order.
  const wb = xml(await get("xl/workbook.xml")), rels = xml(await get("xl/_rels/workbook.xml.rels"))
  const first = wb.getElementsByTagName("sheet")[0]
  const rid = first?.getAttribute("r:id") || first?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id")
  const target = [...rels.getElementsByTagName("Relationship")].find((r) => r.getAttribute("Id") === rid)?.getAttribute("Target") || "worksheets/sheet1.xml"
  const sheet = xml(await get("xl/" + target.replace(/^\/?xl\//, "").replace(/^\//, "")))
  const col = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1 }
  const rows = []
  for (const r of sheet.getElementsByTagName("row")) {
    const out = []
    for (const c of r.getElementsByTagName("c")) {
      const t = c.getAttribute("t"), vEl = c.getElementsByTagName("v")[0]
      let val = vEl ? vEl.textContent : ""
      if (t === "s") val = shared[Number(val)] ?? ""
      else if (t === "inlineStr") val = [...c.getElementsByTagName("t")].map((x) => x.textContent).join("")
      out[col(c.getAttribute("r") || "A1")] = val
    }
    rows[Number(r.getAttribute("r")) - 1] = [...out].map((x) => x ?? "")
  }
  return [...rows].map((r) => r || [])
}
export async function readSheet(file) {
  if (/\.xlsx$/i.test(file.name)) return parseXlsx(await file.arrayBuffer())
  if (/\.xls$/i.test(file.name)) throw new Error("That's an old .xls file. In QuickBooks, export to Excel (.xlsx) or CSV instead.")
  return parseCsv(await file.text())
}

// ─── values ────────────────────────────────────────────────────────────────────
const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
export function toDate(v) {
  v = String(v ?? "").trim(); let m
  if (!v) return null
  if (/^\d{4,5}(\.\d+)?$/.test(v)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 864e5); return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) }   // Excel serial
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v))) return iso(m[1], m[2], m[3])
  if ((m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/.exec(v))) { const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]); return iso(y, m[1], m[2]) }
  const d = new Date(v); return isNaN(d) ? null : iso(d.getFullYear(), d.getMonth() + 1, d.getDate())
}
export function toHours(v) {
  v = String(v ?? "").trim().toLowerCase(); let m
  if (!v) return 0
  if ((m = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(v))) return Number(m[1]) + Number(m[2]) / 60 + Number(m[3] || 0) / 3600
  if ((m = /^(?:(\d+(?:\.\d+)?)\s*h(?:rs?|ours?)?)?\s*(?:(\d+)\s*m(?:in)?s?)?$/.exec(v)) && (m[1] || m[2])) return Number(m[1] || 0) + Number(m[2] || 0) / 60
  const n = Number(v.replace(/[^0-9.]/g, "")); return isFinite(n) ? n : 0
}
const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z]/g, "")

// Which column is which, guessed from the header row.
// Each field lists header patterns best-first: "Hours" beats "Time" (which is often a clock range).
const FIELDS = [
  ["date", "Date", [/^(activity|local|work)?date$/, /date/, /^day$/]],
  ["employee", "Employee", [/^employee(name)?$/, /^(full)?name$/, /employee|worker/, /lname|fname/]],
  ["hours", "Hours", [/^(total)?hours?$/, /^duration$/, /hours|duration/, /^qty$|quantity/, /^time$/]],
  ["customer", "Customer / job", [/^customer(job)?$/, /customer|^job|jobcode|project|client/]],
  ["service", "Service / item", [/^(product)?service$/, /product|service|item|task|class/]],
  ["memo", "Memo / notes", [/^(memo|notes?|description)$/, /memo|description|notes?$/]],
]
function guess(header) {
  const map = {}; const used = new Set()
  for (const [k, , list] of FIELDS) {
    for (const re of list) {
      const i = header.findIndex((h, j) => !used.has(j) && re.test(norm(h)))
      if (i >= 0) { map[k] = i; used.add(i); break }
    }
  }
  return map
}

// Turn raw rows into entries. Section rows ("Caleb Biondi" alone on a row) set the employee when
// there's no employee column; "Total for …" rows and blank rows are skipped.
function extract(rows, headerIdx, map) {
  const out = []; let section = ""
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [], filled = r.map((x) => String(x ?? "").trim()).filter(Boolean)
    if (!filled.length) continue
    const firstText = String(r.find((x) => String(x ?? "").trim()) ?? "").trim()
    if (/^total\b/i.test(firstText) || /^total for /i.test(firstText)) continue
    const date = toDate(r[map.date])
    if (!date) { if (filled.length === 1 && !/^\d/.test(firstText)) section = firstText; continue }
    const hours = toHours(r[map.hours])
    if (!(hours > 0)) continue
    out.push({
      row: i, date, hours: Math.round(hours * 100) / 100,
      employee: (map.employee != null ? String(r[map.employee] ?? "").trim() : "") || section,
      customer: map.customer != null ? String(r[map.customer] ?? "").trim() : "",
      service: map.service != null ? String(r[map.service] ?? "").trim() : "",
      memo: map.memo != null ? String(r[map.memo] ?? "").trim() : "",
    })
  }
  return out
}

// "Empire Construction:5605 Riggins" → customer "Empire Construction", job "5605 Riggins"
const splitCustomer = (c) => { const p = String(c || "").split(":").map((x) => x.trim()).filter(Boolean); return { customer: p[0] || "", job: p.length > 1 ? p.slice(1).join(" : ") : p[0] || "" } }
const key = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "")
const fp = (e) => [e.date, e.hours.toFixed(2), key(e.customer), key(e.service), key(e.memo).slice(0, 80)].join("|")

function matchEmployee(name, emps) {
  const n = norm(name); if (!n) return ""
  const exact = emps.find((e) => norm(e.name) === n); if (exact) return exact.id
  // "Biondi, Caleb" or "Caleb B." or first + last in any order
  const parts = String(name).toLowerCase().split(/[\s,.]+/).filter((x) => x.length > 1)
  const hit = emps.filter((e) => { const ep = e.name.toLowerCase().split(/\s+/); return parts.length && parts.every((p) => ep.some((x) => x.startsWith(p))) })
  return hit.length === 1 ? hit[0].id : ""
}

// ─── the modal ─────────────────────────────────────────────────────────────────
export default function QboImport({ user, emps, onlyEmp = null, onClose, onDone }) {
  const [file, setFile] = useState(null); const [rows, setRows] = useState(null); const [err, setErr] = useState("")
  const [headerIdx, setHeaderIdx] = useState(0); const [map, setMap] = useState({}); const [who, setWho] = useState({})
  const [busy, setBusy] = useState(""); const [result, setResult] = useState(null)

  const pick = async (f) => {
    setErr(""); setResult(null); if (!f) return
    try {
      const r = (await readSheet(f)).map((x) => (x || []).map((c) => String(c ?? "")))
      // Header row: the first row with a date column and an hours/duration column.
      let h = r.findIndex((row) => row.some((c) => /date/i.test(c)) && row.some((c) => /duration|hours?|time/i.test(c)))
      if (h < 0) h = 0
      setFile(f); setRows(r); setHeaderIdx(h); setMap(guess(r[h] || [])); setWho({})
    } catch (x) { setErr(x.message || "Couldn't read that file.") }
  }

  const header = rows?.[headerIdx] || []
  const entries = useMemo(() => (rows && map.date != null && map.hours != null ? extract(rows, headerIdx, map) : []), [rows, headerIdx, map])
  const names = useMemo(() => [...new Set(entries.map((e) => e.employee || "(no name)"))], [entries])
  const target = (name) => onlyEmp ? (who[name] ?? (names.length === 1 || matchEmployee(name, [onlyEmp]) ? onlyEmp.id : "")) : (who[name] ?? matchEmployee(name, emps))
  const byName = useMemo(() => names.map((n) => { const list = entries.filter((e) => (e.employee || "(no name)") === n); return { n, list, hours: list.reduce((a, e) => a + e.hours, 0), from: list.reduce((a, e) => (!a || e.date < a ? e.date : a), ""), to: list.reduce((a, e) => (e.date > a ? e.date : a), "") } }), [entries, names])
  const chosen = byName.filter((g) => target(g.n))
  const total = chosen.reduce((a, g) => a + g.hours, 0)

  const run = async () => {
    setBusy("Importing…"); setErr("")
    const batch = crypto.randomUUID(); let added = 0, dupes = 0
    try {
      for (const g of chosen) {
        const emp = target(g.n)
        const rowsIn = g.list.map((e) => { const c = splitCustomer(e.customer); return { employee_id: emp, work_date: e.date, hours: Math.min(24, e.hours), job_name: c.job, customer_name: c.customer, service: e.service, memo: e.memo, batch_id: batch, file_name: file.name, fingerprint: fp(e), created_by: user.id } })
        // The same line twice in one file (two identical entries that day) gets a counter so both count.
        const seen = {}; rowsIn.forEach((r) => { const k = r.fingerprint; seen[k] = (seen[k] || 0) + 1; if (seen[k] > 1) r.fingerprint = `${k}#${seen[k]}` })
        for (let i = 0; i < rowsIn.length; i += 500) {
          setBusy(`Importing ${g.n}… ${Math.min(i + 500, rowsIn.length)} of ${rowsIn.length}`)
          const { data, error } = await supabase.from("hours_imports").upsert(rowsIn.slice(i, i + 500), { onConflict: "employee_id,fingerprint", ignoreDuplicates: true }).select("id")
          if (error) throw error
          added += data?.length || 0; dupes += rowsIn.slice(i, i + 500).length - (data?.length || 0)
        }
      }
      setResult({ added, dupes })
    } catch (x) { setErr(`Import stopped: ${x.message}`) }
    setBusy("")
  }

  const sel = (k) => (
    <select style={{ ...s.input, padding: "6px 8px", fontSize: 13 }} value={map[k] ?? ""} onChange={(e) => setMap({ ...map, [k]: e.target.value === "" ? undefined : Number(e.target.value) })}>
      <option value="">{k === "employee" ? "Section rows (QuickBooks report)" : "(none)"}</option>
      {header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
    </select>
  )

  return (
    <Modal title={onlyEmp ? `Import hours from QuickBooks: ${onlyEmp.name}` : "Import hours from QuickBooks"} onClose={busy ? () => {} : onClose} width={720}>
      {result ? (
        <div>
          <div style={s.alert("success")}>Imported {result.added.toLocaleString()} day entr{result.added === 1 ? "y" : "ies"}{result.dupes ? `. ${result.dupes.toLocaleString()} were already in the hub and were skipped` : ""}.</div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}><button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} onClick={onDone}>Done</button></div>
        </div>
      ) : (<>
        <div style={{ fontSize: 13.5, color: TEXT, lineHeight: 1.55, marginBottom: 12 }}>
          In QuickBooks Online go to <b>Reports → Time Activities by Employee Detail</b>, set the date range to <b>All Dates</b>, then <b>Export → Export to Excel</b> (or CSV). Upload that file here.
          <div style={{ color: MUTED, fontSize: 12.5, marginTop: 4 }}>These hours show in the Hours log and count toward totals. They don't go into TimeCard, timecards or the QB Export. Importing the same file twice won't double anything.</div>
        </div>
        <label style={{ ...s.btnSecondary, display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer", marginBottom: 12 }}><Icon name="upload" size={14} />{file ? `Change file (${file.name})` : "Choose the QuickBooks export"}<input type="file" hidden accept=".csv,.xlsx,text/csv" onChange={(e) => { pick(e.target.files[0]); e.target.value = "" }} /></label>
        {err && <div style={s.alert("error")}>{err}</div>}

        {rows && <>
          <div style={{ fontWeight: 800, color: INK, fontSize: 13, margin: "6px 0" }}>Columns <span style={{ color: FAINT, fontWeight: 600 }}>(found automatically; change if something's off)</span></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 200px), 1fr))", gap: 8, marginBottom: 6 }}>
            {FIELDS.map(([k, label]) => <div key={k}><div style={{ fontSize: 11, fontWeight: 800, color: MUTED, textTransform: "uppercase", letterSpacing: ".5px", marginBottom: 3 }}>{label}{k === "date" || k === "hours" ? " *" : ""}</div>{sel(k)}</div>)}
          </div>
          <div style={{ fontSize: 12, color: FAINT, marginBottom: 12 }}>Header row: <select style={{ fontSize: 12 }} value={headerIdx} onChange={(e) => { const h = Number(e.target.value); setHeaderIdx(h); setMap(guess(rows[h] || [])) }}>{rows.slice(0, 15).map((r, i) => <option key={i} value={i}>Row {i + 1}: {r.filter(Boolean).slice(0, 4).join(" · ").slice(0, 60)}</option>)}</select></div>

          {(map.date == null || map.hours == null) ? <div style={s.alert("warning")}>Pick which column is the date and which is the hours (Duration in QuickBooks).</div> : !entries.length ? <div style={s.alert("warning")}>No rows with a date and hours were found under that header row. First values found: date column {JSON.stringify((rows.slice(headerIdx + 1, headerIdx + 4).map((r) => r[map.date] ?? "")))}, hours column {JSON.stringify((rows.slice(headerIdx + 1, headerIdx + 4).map((r) => r[map.hours] ?? "")))}.</div> : <>
            <div style={{ fontWeight: 800, color: INK, fontSize: 13, margin: "6px 0" }}>People in the file</div>
            <div style={{ border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden", marginBottom: 12 }}>
              {byName.map((g) => (
                <div key={g.n} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", borderTop: `1px solid ${BORDER}`, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 160 }}><b style={{ color: INK }}>{g.n}</b><div style={{ fontSize: 12, color: MUTED }}>{g.list.length.toLocaleString()} entries · {g.from} to {g.to}</div></div>
                  <b style={{ color: GD, width: 90, textAlign: "right" }}>{(Math.round(g.hours * 10) / 10).toLocaleString()} hrs</b>
                  <select style={{ ...s.input, width: 200, padding: "6px 8px", fontSize: 13 }} value={target(g.n)} onChange={(e) => setWho({ ...who, [g.n]: e.target.value })}>
                    <option value="">Skip</option>
                    {(onlyEmp ? [onlyEmp] : emps).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 12, color: FAINT, marginBottom: 6 }}>Sample: {entries.slice(0, 3).map((e) => `${e.date} · ${e.hours} hrs · ${e.customer || "no customer"}${e.memo ? ` · ${e.memo.slice(0, 40)}` : ""}`).join("  |  ")}</div>
          </>}
        </>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
          <button style={s.btnSecondary} onClick={onClose} disabled={!!busy}>Cancel</button>
          <button className="btn-primary" style={{ ...s.btnPrimary, width: "auto", padding: "10px 20px" }} disabled={!chosen.length || !!busy} onClick={run}>{busy || (chosen.length ? `Import ${(Math.round(total * 10) / 10).toLocaleString()} hrs for ${chosen.length} ${chosen.length === 1 ? "person" : "people"}` : "Import")}</button>
        </div>
      </>)}
    </Modal>
  )
}
