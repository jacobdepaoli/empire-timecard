// QuickBooks <-> Empire Hub customer lists, by file (works with QuickBooks Online and Desktop).
//   Export: a CSV laid out like QuickBooks' customer / vendor import template.
//   Import: QuickBooks' customer or vendor list export (.xlsx or .csv), matched to hub records so
//           nothing is duplicated: same QuickBooks name, then email, then company/name, then phone.
// No dependencies: .xlsx is read with the browser's own unzip (DecompressionStream).

// ---------- reading files ----------
export async function readTable(file) {
  const name = String(file.name || "").toLowerCase()
  if (/\.xls$/.test(name)) throw new Error("That's an old .xls file. In QuickBooks or Excel, save it as .xlsx or .csv and try again.")
  if (/\.xlsx$/.test(name) || file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return readXlsx(new Uint8Array(await file.arrayBuffer()))
  return parseCsv(await file.text())
}

export function parseCsv(text) {
  text = String(text).replace(/^﻿/, "")
  const delim = (text.split("\n")[0].match(/\t/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? "\t" : ","
  const rows = []; let row = [], cell = "", q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false }
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === delim) { row.push(cell); cell = "" }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = "" }
    else cell += ch
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""))
}

// Minimal .xlsx reader: first worksheet, shared + inline strings, numbers as text.
export async function readXlsx(bytes) {
  const files = await unzip(bytes, (n) => /^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/sheet\d+\.xml)$/.test(n))
  const dec = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, "&")
  const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => dec(m[1])).join("")
  const shared = files["xl/sharedStrings.xml"] ? [...files["xl/sharedStrings.xml"].matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1])) : []
  // First sheet in workbook order.
  let sheetPath = Object.keys(files).filter((n) => /worksheets\/sheet\d+\.xml$/.test(n)).sort()[0]
  const wb = files["xl/workbook.xml"], rels = files["xl/_rels/workbook.xml.rels"]
  const firstId = wb && /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb)?.[1]
  const target = firstId && rels && new RegExp(`<Relationship\\b[^>]*Id="${firstId}"[^>]*Target="([^"]+)"`).exec(rels)?.[1]
  if (target) { const p = "xl/" + target.replace(/^\/?xl\//, "").replace(/^\//, ""); if (files[p]) sheetPath = p }
  const xml = files[sheetPath]
  if (!xml) throw new Error("That workbook has no sheet I can read.")
  const col = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1 }
  const rows = []
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = []
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || ""
      const ref = /r="([A-Z]+)\d+"/.exec(attrs)?.[1]
      const t = /t="([^"]+)"/.exec(attrs)?.[1]
      let v = ""
      if (t === "s") v = shared[+(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] || 0)] ?? ""
      else if (t === "inlineStr") v = textOf(inner)
      else v = dec(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "")
      row[ref ? col(ref) : row.length] = v
    }
    rows.push(Array.from(row, (x) => x ?? ""))
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""))
}

async function unzip(bytes, want) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error("That file isn't a valid .xlsx workbook.")
  const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true)
  const out = {}, td = new TextDecoder()
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true)
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true)
    const name = td.decode(bytes.subarray(p + 46, p + 46 + nlen))
    p += 46 + nlen + xlen + clen
    if (!want(name)) continue
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true)
    const data = bytes.subarray(start, start + csize)
    let raw
    if (method === 0) raw = data
    else if (method === 8) raw = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer())
    else throw new Error("That workbook uses a compression I can't read. Save it as .csv and try again.")
    out[name] = td.decode(raw)
  }
  return out
}

// ---------- understanding QuickBooks columns ----------
const norm = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
// Hub field -> header names QuickBooks Online / Desktop use (first match wins, in this order).
const FIELDS = {
  qb_name: ["customer full name", "display name as", "display name", "customer", "customer name", "vendor", "vendor name", "name", "job"],
  company: ["company name", "company"],
  first: ["first name", "given name"],
  last: ["last name", "family name"],
  contact: ["primary contact", "contact", "full name", "contact name"],
  email: ["main email", "email", "email address", "e mail", "primary email"],
  phone: ["main phone", "phone", "phone numbers", "work phone", "business phone", "telephone", "mobile", "mobile phone", "alt phone"],
  website: ["website", "web site", "url"],
  street: ["billing street", "billing address street", "bill to street", "street", "street address", "address", "address 1", "billing address line 1"],
  street2: ["address 2", "billing address line 2"],
  addr_block: ["billing address", "bill to", "bill from", "address block"],
  city: ["billing city", "billing address city", "bill to city", "city"],
  state: ["billing state", "billing address state", "bill to state", "state", "province", "state province"],
  zip: ["billing zip", "billing address postal code", "bill to zip", "zip", "zip code", "postal code"],
  terms: ["terms", "payment terms"],
  notes: ["notes", "note", "memo"],
  active: ["active status", "status", "active"],
  tax_exempt: ["taxable", "tax exempt", "sales tax code"],
}
export const FIELD_LABELS = { qb_name: "QuickBooks name", company: "Company", first: "First name", last: "Last name", contact: "Contact", email: "Email", phone: "Phone", website: "Website", street: "Street", street2: "Street line 2", addr_block: "Billing address (one block)", city: "City", state: "State", zip: "ZIP", terms: "Terms", notes: "Notes", active: "Active status", tax_exempt: "Taxable / tax code" }

// Find the header row (QuickBooks reports put a title and blank rows above it) and map columns.
export function detectColumns(rows) {
  let best = { row: 0, score: -1, map: {} }
  for (let r = 0; r < Math.min(rows.length, 12); r++) {
    const heads = rows[r].map(norm), map = {}
    for (const [field, names] of Object.entries(FIELDS)) {
      for (const n of names) { const i = heads.indexOf(n); if (i >= 0 && !Object.values(map).includes(i)) { map[field] = i; break } }
    }
    // QuickBooks Desktop: "Bill to 1".."Bill to 5" are address lines (often name, street, "City, ST ZIP").
    const billLines = heads.map((h, i) => /^bill to \d$/.test(h) ? i : -1).filter((i) => i >= 0)
    if (billLines.length) map.billLines = billLines
    const score = Object.keys(map).length
    if (score > best.score) best = { row: r, score, map }
  }
  return { headerRow: best.row, headers: rows[best.row] || [], map: best.map }
}

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim()
const STATES = /\b(A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/
// "123 Main St\nSuite 4\nReno, NV 89501" (or on one line) -> parts
export function splitAddress(block) {
  const lines = String(block || "").split(/\r?\n|\s{2,}/).map(clean).filter(Boolean)
  if (!lines.length) return {}
  const last = lines[lines.length - 1]
  const tail = /^(.*?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/.exec(last) || /^(.*?),\s*([A-Z]{2})$/.exec(last)
  if (!tail || !STATES.test(tail[2])) return { street: lines.join(", ") }
  let street = lines.slice(0, -1).join(", "), city = tail[1].replace(/,$/, "").trim()
  // Street and city on the same line ("123 Main St Reno, NV 89501"): split after the street suffix / unit.
  if (/\d/.test(city)) {
    const sm = /^(.*?\b(?:st|street|ave|avenue|rd|road|dr|drive|blvd|boulevard|way|ln|lane|ct|court|cir|circle|pkwy|parkway|hwy|highway|pl|place|ter|terrace|trl|trail|loop|sq|plaza)\.?(?:,?\s+(?:#|ste\.?|suite|unit|apt\.?|bldg\.?)\s*[\w-]+)?),?\s+([A-Za-z .'-]+)$/i.exec(city)
    if (sm) { street = [street, sm[1]].filter(Boolean).join(", "); city = sm[2].trim() }
    else { const w = city.split(" "); street = [street, w.slice(0, -1).join(" ")].filter(Boolean).join(", "); city = w[w.length - 1] }
  }
  return { street, city, state: tail[2], zip: tail[3] || "" }
}

// Rows -> hub-shaped records (blank fields left out).
export function toRecords(rows, { headerRow, map }, kind = "customer") {
  const get = (r, f) => map[f] != null ? clean(r[map[f]]) : ""
  const seen = new Map(), out = []
  for (const r of rows.slice(headerRow + 1)) {
    const qb = get(r, "qb_name").replace(/^\s*[-•]\s*/, "")
    const company = get(r, "company")
    const contact = get(r, "contact") || [get(r, "first"), get(r, "last")].filter(Boolean).join(" ")
    // Skip totals, sub-jobs written as "Parent:Job", and empty rows.
    if (!qb && !company && !contact) continue
    if (/^total\b/i.test(qb)) continue
    if (/:/.test(qb) && kind !== "vendor") continue
    let addr = get(r, "addr_block") ? splitAddress(r[map.addr_block]) : {}
    if (map.billLines) {
      // Drop the leading name line(s) that repeat the customer, company or contact.
      const names = [qb, company, contact].filter(Boolean).map(keyOf)
      const ls = map.billLines.map((i) => clean(r[i])).filter(Boolean).filter((l, i) => !(i < 2 && names.includes(keyOf(l))) && !(i === 0 && !/\d/.test(l)))
      if (ls.length) addr = { ...splitAddress(ls.join("\n")), ...addr }
    }
    const street = [get(r, "street"), get(r, "street2")].filter(Boolean).join(", ") || addr.street || ""
    const status = get(r, "active").toLowerCase()
    const rec = {
      qb_name: qb || company || contact,
      company: company || (qb && qb !== contact ? qb : ""),
      contact_name: contact,
      email: (get(r, "email").split(/[;,\s]+/)[0] || "").toLowerCase(),
      phone: get(r, "phone").replace(/^(?:phone|mobile|main)\s*:\s*/i, "").split(/\s*[,;]\s*/)[0],
      website: get(r, "website"),
      address: street,
      city: get(r, "city") || addr.city || "",
      state: (get(r, "state") || addr.state || "").toUpperCase().slice(0, 2),
      zip: get(r, "zip") || addr.zip || "",
      payment_terms: get(r, "terms"),
      notes: get(r, "notes"),
      ...(status ? { active: !/inactive|false|no/.test(status) } : {}),
      ...(map.tax_exempt != null && get(r, "tax_exempt") ? { tax_exempt: /^(non|no|exempt|false)/i.test(get(r, "tax_exempt")) } : {}),
    }
    rec.name = rec.company || rec.qb_name || rec.contact_name
    for (const k of Object.keys(rec)) if (rec[k] === "") delete rec[k]
    // Same customer twice in the file (QuickBooks can list a customer and its jobs): keep the first, fill blanks.
    const key = keyOf(rec.qb_name)
    if (seen.has(key)) { const prev = seen.get(key); for (const [k, v] of Object.entries(rec)) if (prev[k] == null) prev[k] = v; continue }
    seen.set(key, rec); out.push(rec)
  }
  return out
}

// ---------- matching and merging ----------
const SUFFIX = /\b(llc|l l c|inc|incorporated|co|corp|corporation|company|ltd|the|pllc|lp|llp)\b/g
export const keyOf = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(SUFFIX, " ").replace(/\s+/g, "")
const digits = (s) => String(s || "").replace(/\D/g, "").replace(/^1(\d{10})$/, "$1")

export function findMatch(rec, hub) {
  const qb = keyOf(rec.qb_name)
  const by = (test, why) => { const m = hub.find(test); return m ? { row: m, why } : null }
  return (qb && by((h) => keyOf(h.qb_name) === qb, "same QuickBooks name"))
    || (rec.email && by((h) => (h.email || "").toLowerCase() === rec.email || (h.billing_email || "").toLowerCase() === rec.email, "same email"))
    || (qb && by((h) => [h.company, h.name].some((x) => x && keyOf(x) === qb), "same name"))
    || (rec.company && by((h) => [h.company, h.name].some((x) => x && keyOf(x) === keyOf(rec.company)), "same company"))
    || (digits(rec.phone).length === 10 && by((h) => digits(h.phone) === digits(rec.phone) && (keyOf(h.company || h.name).slice(0, 4) === keyOf(rec.name).slice(0, 4)), "same phone and name"))
    || null
}

// Two values that only differ in formatting are the same (phone punctuation, "Inc"/"LLC", case, spacing).
function sameValue(f, a, b) {
  if (f === "phone") return digits(a) === digits(b)
  if (["qb_name", "company", "name", "contact_name"].includes(f)) return keyOf(a) === keyOf(b)
  if (f === "website") return String(a).toLowerCase().replace(/^https?:\/\/(www\.)?|\/$/g, "") === String(b).toLowerCase().replace(/^https?:\/\/(www\.)?|\/$/g, "")
  return String(a).trim().replace(/\s+/g, " ").toLowerCase() === String(b).trim().replace(/\s+/g, " ").toLowerCase()
}
const MERGE_FIELDS = ["qb_name", "company", "name", "contact_name", "email", "phone", "website", "address", "city", "state", "zip", "payment_terms", "notes"]
// Plan the import. mode "fill": only fill hub fields that are empty. mode "qb": QuickBooks values win.
export function planImport(records, hub, { kind = "customer", mode = "fill" } = {}) {
  const used = new Set(), plan = []
  for (const rec of records) {
    const m = findMatch(rec, hub.filter((h) => !used.has(h.id)))
    if (!m) { plan.push({ action: "add", rec, row: { kind, active: true, state: "NV", ...rec } }); continue }
    used.add(m.row.id)
    const patch = {}, conflicts = []
    for (const f of MERGE_FIELDS) {
      const v = rec[f]; if (v == null || v === "") continue
      const cur = m.row[f]
      if (cur == null || String(cur).trim() === "") patch[f] = v
      else if (!sameValue(f, cur, v)) {
        if (f === "notes") { if (!String(cur).includes(v)) conflicts.push({ f, cur, v }) }
        else conflicts.push({ f, cur, v })
        if (mode === "qb" || f === "qb_name") patch[f] = f === "notes" ? `${cur}\n${v}` : v
      }
    }
    if (rec.active === false && m.row.active !== false && mode === "qb") patch.active = false
    plan.push({ action: Object.keys(patch).length ? "update" : "same", rec, match: m.row, why: m.why, patch, conflicts })
  }
  return plan
}

// ---------- export ----------
const csvCell = (v) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
// QuickBooks Online's import template columns (QuickBooks Desktop maps the same names). Names must be unique in QuickBooks.
export function exportCsv(rows) {
  const head = ["Name", "Company", "First Name", "Last Name", "Email", "Phone", "Website", "Street", "City", "State", "ZIP", "Country", "Terms", "Notes"]
  const names = new Set()
  const lines = rows.map((c) => {
    let name = c.qb_name || c.company || c.name || c.contact_name || "Customer"
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${c.qb_name || c.company || c.name} (${n})`
    names.add(name.toLowerCase()); c.__qbName = name
    const [first, ...rest] = String(c.contact_name || "").split(" ")
    const ph = digits(c.phone)
    return [name, c.company || "", first || "", rest.join(" "), c.billing_email || c.email || "", ph.length === 10 ? `(${ph.slice(0, 3)}) ${ph.slice(3, 6)}-${ph.slice(6)}` : c.phone || "", c.website || "", c.address || "", c.city || "", c.state || "", c.zip || "", "USA", c.payment_terms || "", c.notes || ""]
  })
  return "﻿" + [head, ...lines].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n"
}
