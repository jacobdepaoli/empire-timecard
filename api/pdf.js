// HTML → PDF renderer (Vercel Function). Used by the `offers` Edge Function to make
// sent and signed offer-letter PDFs. Stateless: it never touches the database.
// Protected by a shared key in header x-pdf-key. The key lives only in Supabase (app_secrets.pdf_key);
// this function checks it with the public RPC check_pdf_key, so nothing secret is stored on Vercel.
// (If an OFFER_PDF_KEY env var is ever set on Vercel, it's accepted too.)
//   POST { html } → application/pdf (US Letter, backgrounds on)
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || "https://rtwcsballappgddiklsh.supabase.co"
const PUBLIC_KEY = process.env.VITE_SUPABASE_ANON_KEY || "sb_publishable_Y8NQWhegyeavLEJoF7wVyA_dmvknIuc"

async function keyOk(k) {
  if (k.length < 32) return false
  if (process.env.OFFER_PDF_KEY) return k === process.env.OFFER_PDF_KEY
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/check_pdf_key`, {
      method: "POST", headers: { apikey: PUBLIC_KEY, Authorization: `Bearer ${PUBLIC_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ k }),
    })
    return r.ok && (await r.json()) === true
  } catch { return false }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." })
  const given = String(req.headers["x-pdf-key"] || "")
  if (!(await keyOk(given))) return res.status(401).json({ error: "Unauthorized." })

  const html = req.body && req.body.html
  if (typeof html !== "string" || html.length < 50) return res.status(400).json({ error: "Missing html." })

  const chromium = (await import("@sparticuz/chromium")).default
  const puppeteer = (await import("puppeteer-core")).default
  let browser
  try {
    browser = await puppeteer.launch({
      args: chromium.args,
      executablePath: await chromium.executablePath(),
      headless: true,
      defaultViewport: { width: 816, height: 1056 },
    })
    const page = await browser.newPage()
    await page.setContent(html, { waitUntil: "networkidle0", timeout: 30000 })
    await page.evaluate(() => document.fonts.ready)
    // Proposals measure and paginate themselves once fonts load (paginateProposal); wait for that to finish.
    await page.waitForFunction(() => !document.querySelector(".page") || !document.querySelector("script") || document.body.getAttribute("data-paged"), { timeout: 8000 }).catch(() => {})
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, width: "8.5in", height: "11in" })
    res.setHeader("Content-Type", "application/pdf")
    res.setHeader("Cache-Control", "no-store")
    return res.status(200).send(Buffer.from(pdf))
  } catch (e) {
    console.error("pdf render failed", e)
    return res.status(500).json({ error: "PDF render failed." })
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}
