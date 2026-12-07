// QuickBooks <-> Empire Hub customer lists, by file (works with QuickBooks Online and Desktop).
//   Export: a CSV laid out like QuickBooks' customer / vendor import template.
//   Import: QuickBooks' customer or vendor list export (.xlsx or .csv), matched to hub records so
//           nothing is duplicated: same QuickBooks name, then email, then company/name, then phone.
// No dependencies: .xlsx is read with the browser's own unzip (DecompressionStream).

// ---------- reading files ----------
// Goes by what's inside the file, not its name: QuickBooks ".xls" exports are sometimes real Excel 97
// workbooks, sometimes .xlsx, and sometimes an HTML or XML table with an .xls name.
export async function readTable(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes)                       // PK: .xlsx
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return readXls(bytes)  // Excel 97-2003
  const text = decodeText(bytes)
  if (/^\s*</.test(text) && /<(table|Workbook|ss:Workbook)\b/i.test(text)) return readMarkupTable(text)
  return parseCsv(text)
}
function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2))
  const utf8 = new TextDecoder("utf-8").decode(bytes)
  return utf8.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(bytes) : utf8
}

// HTML table or Excel 2003 XML ("SpreadsheetML") saved with an .xls name.
function readMarkupTable(text) {
  const dec = (s) => String(s).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, "&")
  const rows = []
  if (/<(ss:)?Workbook\b/i.test(text)) {
    const sheet = /<(?:ss:)?Worksheet\b[\s\S]*?<\/(?:ss:)?Worksheet>/i.exec(text)?.[0] || text
    for (const rm of sheet.matchAll(/<(?:ss:)?Row\b[^>]*>([\s\S]*?)<\/(?:ss:)?Row>/gi)) {
      const row = []
      for (const cm of rm[1].matchAll(/<(?:ss:)?Cell\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Cell>|<(?:ss:)?Cell\b([^>]*)\/>/gi)) {
        const attrs = cm[1] || cm[3] || "", idx = /(?:ss:)?Index="(\d+)"/i.exec(attrs)?.[1]
        if (idx) while (row.length < +idx - 1) row.push("")
        row.push(dec(/<(?:ss:)?Data\b[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/i.exec(cm[2] || "")?.[1] ?? ""))
      }
      rows.push(row)
    }
  } else {
    for (const rm of text.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const row = []
      for (const cm of rm[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
        row.push(dec(cm[2]).trim())
        const span = +(/colspan="?(\d+)/i.exec(cm[1])?.[1] || 1)
        for (let k = 1; k < span; k++) row.push("")
      }
      rows.push(row)
    }
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""))
}

// Excel 97-2003 (.xls, BIFF8): compound file -> Workbook stream -> first worksheet's cells.
export function readXls(bytes) {
  const wb = cfbStream(bytes, /^(Workbook|Book)$/)
  if (!wb) throw new Error("That .xls file has no workbook inside. Save it as .xlsx or .csv and try again.")
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength)
  // Records, with CONTINUE (0x003C) pieces kept separate so the string table can be read across them.
  const recs = []
  for (let p = 0; p + 4 <= wb.length;) {
    const type = dv.getUint16(p, true), len = dv.getUint16(p + 2, true)
    recs.push({ type, data: wb.subarray(p + 4, p + 4 + len) })
    p += 4 + len
  }
  // Shared string table: SST (0x00FC) plus its CONTINUE records.
  const sst = []
  const si = recs.findIndex((r) => r.type === 0x00fc)
  if (si >= 0) {
    const parts = [recs[si].data]
    for (let k = si + 1; k < recs.length && recs[k].type === 0x003c; k++) parts.push(recs[k].data)
    let part = 0, buf = parts[0], pos = 8
    const total = new DataView(buf.buffer, buf.byteOffset).getUint32(4, true)
    const need = (n) => { if (pos + n > buf.length && part + 1 < parts.length) { buf = parts[++part]; pos = 0 } }
    const u8 = () => { need(1); return buf[pos++] }
    const u16 = () => { need(2); const v = buf[pos] | (buf[pos + 1] << 8); pos += 2; return v }
    const u32 = () => { need(4); const v = (buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16)) + buf[pos + 3] * 16777216; pos += 4; return v }
    for (let n = 0; n < total && part < parts.length; n++) {
      const cch = u16(); let flags = u8()
      const runs = flags & 0x08 ? u16() : 0, ext = flags & 0x04 ? u32() : 0
      let s = "", left = cch
      while (left > 0) {
        if (pos >= buf.length) { if (part + 1 >= parts.length) break; buf = parts[++part]; pos = 0; flags = buf[pos++] }  // a string split across CONTINUE restarts with a flags byte
        const wide = flags & 0x01, avail = Math.floor((buf.length - pos) / (wide ? 2 : 1)), take = Math.min(left, avail)
        for (let i = 0; i < take; i++) s += String.fromCharCode(wide ? buf[pos + 2 * i] | (buf[pos + 2 * i + 1] << 8) : buf[pos + i])
        pos += take * (wide ? 2 : 1); left -= take
        if (take === 0 && left > 0) { if (part + 1 >= parts.length) break; buf = parts[++part]; pos = 0; flags = buf[pos++] }
      }
      let skip = runs * 4 + ext
      while (skip > 0) { const step = Math.min(skip, buf.length - pos); pos += step; skip -= step; if (skip > 0) { if (part + 1 >= parts.length) break; buf = parts[++part]; pos = 0 } }
      sst.push(s)
    }
  }
  // First worksheet: the second BOF (0x0809) with substream type 0x0010.
  let start = -1
  for (let k = 0, seen = 0; k < recs.length; k++) if (recs[k].type === 0x0809) {
    const dt = recs[k].data[2] | (recs[k].data[3] << 8)
    if (seen++ > 0 && dt === 0x0010) { start = k; break }
  }
  if (start < 0) throw new Error("That .xls file has no worksheet I can read.")
  const rk = (v) => {
    let n
    if (v & 2) n = v >> 2
    else { const b = new DataView(new ArrayBuffer(8)); b.setUint32(4, v & 0xfffffffc, true); n = b.getFloat64(0, true) }
    return v & 1 ? n / 100 : n
  }
  const num = (n) => Number.isInteger(n) ? String(n) : String(Math.round(n * 1e6) / 1e6)
  const grid = [], put = (r, c, v) => { (grid[r] ||= [])[c] = v }
  let pendingFormula = null
  for (let k = start + 1; k < recs.length && recs[k].type !== 0x000a; k++) {
    const { type, data } = recs[k], d = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const row = data.length >= 4 ? d.getUint16(0, true) : 0, col = data.length >= 4 ? d.getUint16(2, true) : 0
    if (type === 0x00fd) put(row, col, sst[d.getUint32(6, true)] ?? "")
    else if (type === 0x0203) put(row, col, num(d.getFloat64(6, true)))
    else if (type === 0x027e) put(row, col, num(rk(d.getInt32(6, true))))
    else if (type === 0x00bd) { const last = d.getUint16(data.length - 2, true); for (let c = col, o = 4; c <= last; c++, o += 6) put(row, c, num(rk(d.getInt32(o + 2, true)))) }
    else if (type === 0x0204 || type === 0x00d6) {  // LABEL / RSTRING
      const cch = d.getUint16(6, true), wide = data[8] & 1; let s = ""
      for (let i = 0; i < cch; i++) s += String.fromCharCode(wide ? d.getUint16(9 + 2 * i, true) : data[9 + i])
      put(row, col, s)
    } else if (type === 0x0006) {  // FORMULA: number result, or the text comes in the next STRING record
      if (d.getUint16(12, true) === 0xffff) { if (data[6] === 0) pendingFormula = [row, col]; else if (data[6] === 1) put(row, col, data[8] ? "TRUE" : "FALSE") }
      else put(row, col, num(d.getFloat64(6, true)))
    } else if (type === 0x0207 && pendingFormula) {
      const cch = d.getUint16(0, true), wide = data[2] & 1; let s = ""
      for (let i = 0; i < cch; i++) s += String.fromCharCode(wide ? d.getUint16(3 + 2 * i, true) : data[3 + i])
      put(pendingFormula[0], pendingFormula[1], s); pendingFormula = null
    }
  }
  return Array.from(grid, (r) => Array.from(r || [], (x) => x ?? "")).filter((r) => r.some((c) => String(c).trim() !== ""))
}

// Compound File Binary (OLE2) reader: returns the bytes of the first stream whose name matches.
function cfbStream(bytes, nameRe) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ss = 1 << dv.getUint16(30, true), mss = 1 << dv.getUint16(32, true)
  const nFat = dv.getUint32(44, true), dirStart = dv.getUint32(48, true), cutoff = dv.getUint32(56, true)
  const miniFatStart = dv.getUint32(60, true), difStart = dv.getUint32(68, true)
  const sec = (n) => 512 + n * ss
  const fatSecs = []
  for (let i = 0; i < 109 && fatSecs.length < nFat; i++) fatSecs.push(dv.getUint32(76 + i * 4, true))
  for (let d = difStart; fatSecs.length < nFat && d < 0xfffffffa;) {
    for (let i = 0; i < ss / 4 - 1 && fatSecs.length < nFat; i++) fatSecs.push(dv.getUint32(sec(d) + i * 4, true))
    d = dv.getUint32(sec(d) + ss - 4, true)
  }
  const fat = []
  for (const f of fatSecs) for (let i = 0; i < ss / 4; i++) fat.push(dv.getUint32(sec(f) + i * 4, true))
  const chain = (s, table) => { const out = []; for (let n = 0; s < 0xfffffffa && n < 1e6; n++) { out.push(s); s = table[s] } return out }
  const read = (s, size) => { const out = new Uint8Array(chain(s, fat).length * ss); chain(s, fat).forEach((c, i) => out.set(bytes.subarray(sec(c), sec(c) + ss), i * ss)); return size == null ? out : out.subarray(0, size) }
  const dir = read(dirStart), ddv = new DataView(dir.buffer)
  const entries = []
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nl = ddv.getUint16(o + 64, true); let name = ""
    for (let i = 0; i < Math.max(0, nl / 2 - 1); i++) name += String.fromCharCode(ddv.getUint16(o + i * 2, true))
    entries.push({ name, type: dir[o + 66], start: ddv.getUint32(o + 116, true), size: ddv.getUint32(o + 120, true) })
  }
  const e = entries.find((x) => x.type === 2 && nameRe.test(x.name))
  if (!e) return null
  if (e.size >= cutoff) return read(e.start, e.size)
  // Small streams live in the mini stream (root entry's data), indexed by the mini FAT.
  const root = entries.find((x) => x.type === 5), mini = read(root.start, root.size)
  const mfRaw = miniFatStart < 0xfffffffa ? read(miniFatStart) : new Uint8Array(0), mfdv = new DataView(mfRaw.buffer)
  const mfat = []; for (let i = 0; i + 4 <= mfRaw.length; i += 4) mfat.push(mfdv.getUint32(i, true))
  const cs = chain(e.start, mfat), out = new Uint8Array(cs.length * mss)
  cs.forEach((c, i) => out.set(mini.subarray(c * mss, c * mss + mss), i * mss))
  return out.subarray(0, e.size)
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
