// ─── Brand + company details (one place to change them) ──────────────────────
// Address / phone / email print on T&M work orders and pre-fill customer emails.
// Leave a value "" to hide that line.
export const BRAND = {
  hubName: "Empire Hub",     // the app as a whole (login, home screen, phone icon)
  appName: "TimeCard",       // the time clock tool
  company: "Empire Electric",
  tagline: "& Integrated Technologies",   // matches the logo; footer reads "Empire Electric & Integrated Technologies"
  loginTagline: "Thank you for all that you do!",   // shown on the sign-in screen
  emailDomain: "empireelectricnv.com",
  addr: "19 Glen Carran Circle, Sparks, NV 89431",
  phone: "",
  email: "info@empireelectricnv.com",
  // T&M / job number prefix: EENV + YY + M + DD  (2026-10-31 → EENV261031)
  jobPrefix: "EENV",
}

export const COMPANY = { name: BRAND.company, addr: BRAND.addr, phone: BRAND.phone, email: BRAND.email }
