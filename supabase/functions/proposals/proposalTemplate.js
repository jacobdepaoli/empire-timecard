// Empire Electric proposal template + pricing engine.
// Shared by the hub's Proposals tool (preview) and the `proposals` Edge Function (PDFs, totals).
// Keep it dependency-free. The Edge Function deploys an identical copy:
//   supabase/functions/proposals/proposalTemplate.js
//
// Pricing rules (Jacob, 2026-12-02):
//   labor     = hours × labor rate ($130/hr), hours = qty × hours-per-unit × difficulty factor
//   materials = Home Depot price + 20%; no Home Depot price → our cost + 30%; or a typed price
//   other     = typed price (permits, rentals, allowances)
// No sales tax on anything.

export const PREPARERS = {
  jacob:   { name: 'Jacob DePaoli', title: 'Director of Electrical & Integrated Technologies', email: 'jacob@empireelectricnv.com' },
  oscar:   { name: 'Oscar Guzman Contreras', title: 'Project Manager / Field Superintendent', email: 'oscar@empireelectricnv.com' },
  candace: { name: 'Candace DePaoli', title: 'Electrical Division Controller', email: 'candace@empireelectricnv.com' },
};

export const DEFAULT_SETTINGS = {
  laborRate: 130,
  depotMarkup: 20,
  costMarkup: 30,
  validDays: 30,
  paymentTerms: 'A 50% deposit is due at acceptance to schedule the work and order materials. The balance is due upon completion.',
  // Commercial proposals (Jacob, 2026-12-04): 25% deposit.
  paymentTermsCommercial: 'A 25% deposit is due at acceptance to schedule the work and order materials. The balance is due upon completion.',
  warranty: 'Our workmanship is warranted for one year from completion. Manufacturer warranties apply to equipment and devices.',
};

export const DIFFICULTY = [
  [1, 'Standard (new work, open framing)'],
  [1.15, 'Moderate (finished space, some fishing)'],
  [1.3, 'Difficult (old work, occupied home, tight access)'],
  [1.5, 'Very difficult (plaster, attic/crawl, heavy fishing)'],
];

// ---------- pricing ----------
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function materialUnitPrice(line, s = DEFAULT_SETTINGS) {
  if (line.basis === 'manual' || (line.price != null && line.price !== '' && !line.depot && !line.cost)) return r2(line.price);
  if (Number(line.depot) > 0) return r2(Number(line.depot) * (1 + Number(s.depotMarkup) / 100));
  if (Number(line.cost) > 0) return r2(Number(line.cost) * (1 + Number(s.costMarkup) / 100));
  return r2(line.price);
}

export function lineHours(line, difficulty = 1) {
  if (line.type !== 'labor') return 0;
  return r2(Number(line.qty || 0) * Number(line.hoursEach || 0) * Number(difficulty || 1));
}

export function lineAmount(line, s = DEFAULT_SETTINGS, difficulty = 1) {
  const qty = Number(line.qty || 0);
  if (line.type === 'labor') return r2(lineHours(line, difficulty) * Number(s.laborRate));
  if (line.type === 'material') return r2(qty * materialUnitPrice(line, s));
  return r2(qty * Number(line.price || 0));
}

// Each price group has a role:
//   included (default)  counts toward the total (toward every choice when the proposal has choices)
//   choice              one of several either/or packages ("Option 1" / "Option 2"); the customer picks one
//                       when signing. group.choice holds the package label; groups with the same label add up.
//   add-on (option)     priced on the proposal but never in a total
// Roles come from the flags. Old drafts with no flags: a name like "Optional ..." / "Add-on ..." / "OPTION: ..."
// is an add-on, and "Option 1: ..." / "Option A - ..." is a choice.
const OPTION_WORD = /^\s*(option(al)?|alt(ernate)?|add[- ]?alt(ernate)?)\b/i;
const CHOICE_NAME = /^\s*(option|alt(ernate)?)\s*#?\s*([0-9]{1,2}|[A-Z])\s*[:\-–—.)]/i;
const ADDON_NAME = /^\s*(optional|add[- ]?on|add[- ]?alt(ernate)?|option\s*[:\-–—])/i;
export const choiceOf = (g) => {
  if (!g || g.option) return '';
  if (g.choice) return String(g.choice).trim();
  if (g.role || g.option === false) return '';
  const m = CHOICE_NAME.exec(String(g.name || ''));
  return m ? `${/^alt/i.test(m[1]) ? 'Alternate' : 'Option'} ${m[3].toUpperCase()}` : '';
};
export const isOption = (g) => !!(g && (g.option || (!g.choice && !g.role && g.option !== false && ADDON_NAME.test(String(g.name || '')))));
export const optionName = (g) => {
  const n = String(g.name || '').trim();
  if (!OPTION_WORD.test(n)) return n || 'Option';
  // "OPTION: LED lighting", "Alt 2 - Generator", "Option A: ..." -> text after the label
  const m = /^\s*(option(al)?|alt(ernate)?|add[- ]?alt(ernate)?)\s*(#?\s*[A-Z0-9]{1,2})?\s*[:\-–—.)]\s*(.+)$/i.exec(n);
  const rest = (m ? m[m.length - 1] : n.replace(OPTION_WORD, '')).trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : n;
};

// Totals for the whole proposal. Group totals are rounded to whole dollars, and the
// grand total is the sum of what the customer sees. Option groups are priced but left out of the total.
export function computeProposal(p) {
  const s = { ...DEFAULT_SETTINGS, ...(p.settings || {}) };
  const diff = Number(p.difficulty || 1);
  const src = p.groups || [];
  const groups = src.map((g) => ({ name: g.name, total: Math.round((g.lines || []).reduce((a, l) => a + lineAmount(l, s, diff), 0)), option: isOption(g), choice: choiceOf(g) }));
  // A single "choice" isn't a choice: it's just included work.
  if (new Set(groups.filter((g) => g.choice).map((g) => g.choice)).size < 2) groups.forEach((g) => { g.choice = ''; });
  const discount = Math.round(Number(p.discount?.amount || 0));
  const shared = groups.reduce((a, g) => a + (g.option || g.choice ? 0 : g.total), 0);
  const options = groups.map((g, i) => [g, i]).filter(([g]) => g.option).map(([g, i]) => ({ name: optionName(src[i]), total: g.total }));
  // Either/or packages, in the order they first appear. Each total = shared groups + its own groups - discount.
  const labels = [...new Set(groups.filter((g) => g.choice).map((g) => g.choice))];
  const choices = labels.map((label) => {
    const own = groups.map((g, i) => [g, i]).filter(([g]) => g.choice === label);
    const sub = shared + own.reduce((a, [g]) => a + g.total, 0);
    return { label, title: choiceTitle(src[own[0][1]] || {}, label), groups: own.map(([, i]) => i), subtotal: sub, total: Math.max(0, sub - discount) };
  });
  const picked = choices.find((x) => x.label === p.choice) || null;
  // With choices and nothing picked yet, the headline total is the lowest choice ("from $X").
  const subtotal = picked ? picked.subtotal : choices.length ? Math.min(...choices.map((x) => x.subtotal)) : shared;
  // Labor/material stats cover what the headline total covers: shared work plus the picked (or cheapest) choice.
  const counted = new Set(groups.map((g, i) => [g, i]).filter(([g]) => !g.option && (!g.choice || g.choice === (picked || choices.find((x) => x.subtotal === subtotal) || {}).label)).map(([, i]) => i));
  let hours = 0, labor = 0, material = 0, other = 0, materialCost = 0;
  src.forEach((g, i) => {
    if (!counted.has(i)) return;
    for (const l of g.lines || []) {
      const a = lineAmount(l, s, diff);
      if (l.type === 'labor') { labor += a; hours += lineHours(l, diff); }
      else if (l.type === 'material') { material += a; materialCost += Number(l.qty || 0) * Number(l.cost || l.depot || 0); }
      else other += a;
    }
  });
  return { groups, options, choices, picked, shared, subtotal, discount, total: Math.max(0, subtotal - discount), hours: r2(hours), labor: r2(labor), material: r2(material), other: r2(other), materialCost: r2(materialCost), settings: s };
}
// "Option 1: Restore 55 fixtures to four lamps" -> "Restore 55 fixtures to four lamps"
function choiceTitle(g, label) {
  const n = String(g.name || '').trim();
  const rest = n.replace(CHOICE_NAME, '').trim();
  return rest || n || label;
}

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const parse = (iso) => { if (!iso) return null; const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
export const longDate = (iso) => { const d = parse(iso); return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}` : ''; };
const shortDate = (iso) => { const d = parse(iso); return d ? `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}` : ''; };
export const money = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
const lines = (arr) => (arr || []).filter((x) => String(x || '').trim());
export function addDaysISO(iso, n) { const d = parse(iso) || new Date(); d.setDate(d.getDate() + Number(n || 0)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function todayISO() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

export function proposalAssets(base = '', signatures = {}) {
  return {
    logo: `${base}/offers/logo.svg`,
    fonts: [400, 600, 700, 800].map((w) => [w, `${base}/proposals/fonts/Inter-${w}.woff2`]),
    signatures,
  };
}

// ---------- page pieces ----------
const SLASHES_BIG = `<svg class="slashes" width="300" height="400" viewBox="0 0 300 400" aria-hidden="true"><polygon points="190,0 230,0 110,400 70,400" class="s1"/><polygon points="250,0 270,0 150,400 130,400" class="s2"/><polygon points="290,0 300,0 300,40 180,400 170,400" class="s3"/></svg>`;
const SLASHES_SMALL = `<svg class="slashes" width="160" height="72" viewBox="0 0 160 72" aria-hidden="true"><polygon points="100,0 124,0 100,72 76,72" class="s1"/><polygon points="138,0 150,0 126,72 114,72" class="s2"/></svg>`;

function footer(n, total, p) {
  return `<div class="foot"><div>Empire Electric &amp; Integrated Technologies<br>19 Glen Carran Circle, Sparks, NV 89431</div><div class="r">info@empireelectricnv.com${p.number ? ' · ' + esc(p.number) : ''}<br>Page <span class="pn">${n}</span> of <span class="pt">${total}</span></div></div>`;
}
function band(a, label) {
  return `<div class="band">${SLASHES_SMALL}<img src="${a.logo}" alt="Empire Electric" class="bandlogo"><div class="bandlabel">${esc(label)}</div></div>`;
}
const bullet = (t) => `<div class="b"><i></i><span>${esc(t)}</span></div>`;
const section = (num, kicker, title) => `<div class="sec"><div class="kick">${String(num).padStart(2, '0')} · ${kicker}</div><h2>${title}</h2></div>`;
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;
// Attachments shown in the proposal: customer files only. Images print inline, other files are listed by name.
// Each one belongs to a price group (by name) or to the general list.
function placedAttachments(list, c, p) {
  const names = (p.groups || []).map((g) => String(g.name || ''));
  const out = new Map();
  for (const a of list || []) {
    if (!a || a.customer === false) continue;
    const gi = a.group ? names.indexOf(String(a.group)) : -1;
    const key = gi >= 0 ? gi : -1;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ ...a, image: IMAGE_TYPES.test(String(a.type || '')) && !!a.url });
  }
  // Price groups in proposal order, then general.
  return [...out.entries()].sort((x, y) => (x[0] < 0) - (y[0] < 0) || x[0] - y[0]).map(([gi, files]) => ({
    gi, files, title: gi < 0 ? 'General' : (c.groups[gi]?.option ? optionName(p.groups[gi]) : String(p.groups[gi].name || '')), option: gi >= 0 && !!c.groups[gi]?.option,
  }));
}

// ---------- main ----------
export function renderProposalHTML(input, a) {
  const p = { ...input };
  const c = computeProposal(p);
  const s = c.settings;
  const date = p.date || todayISO();
  const valid = p.validUntil || addDaysISO(date, s.validDays);
  const prep = PREPARERS[p.preparedBy] || PREPARERS.jacob;
  const cust = p.customer || {};
  const site = p.site && p.site.separate && p.site.address ? p.site : cust;
  const kind = p.kind === 'commercial' ? 'COMMERCIAL PROPOSAL' : 'RESIDENTIAL PROPOSAL';
  const label = p.kind === 'commercial' ? 'COMMERCIAL PROPOSAL' : 'PROPOSAL';
  const scope = lines(p.scope), notes = lines(p.notes), excl = lines(p.exclusions), overview = lines(p.overview);
  const sg = p.signed || null;

  const custBlock = [cust.company, cust.name && cust.name !== cust.company ? (cust.company ? 'Attn: ' : '') + cust.name : '', cust.address, [cust.city, [cust.state, cust.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')]
    .filter(Boolean).map((x, i) => i === 0 ? `<strong>${esc(x)}</strong>` : esc(x)).join('<br>');
  const siteBlock = [site.address, [site.city, [site.state, site.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).map(esc).join('<br>');

  const pages = [];

  // Page 1: cover
  pages.push((n, T) => `<section class="page cover">
    <div class="hero">${SLASHES_BIG}
      <img src="${a.logo}" alt="Empire Electric" class="herologo">
      <div class="grow"></div>
      <div class="kick light">${kind}</div>
      <h1 class="${String(p.title || '').length > 44 ? 'xl' : String(p.title || '').length > 26 ? 'l' : ''}">${esc(p.title || 'Electrical Proposal')}</h1>
      ${p.subtitle ? `<p class="sub">${esc(p.subtitle)}</p>` : ''}
    </div>
    <div class="trio">
      <div><div class="kick">PREPARED FOR</div><div class="v">${custBlock || '&nbsp;'}</div></div>
      <div><div class="kick">PREPARED BY</div><div class="v"><strong>${esc(prep.name)}</strong><br>${esc(prep.title)}</div></div>
      <div><div class="kick">DATE</div><div class="v"><strong>${esc(longDate(date))}</strong><br>Valid through ${esc(longDate(valid))}</div></div>
    </div>
    <div class="duo">
      <div class="price"><div class="kick light">${c.choices.length && !c.picked ? 'CHOOSE ONE OPTION' : 'YOUR INSTALLED PRICE'}</div>
        ${c.choices.length && !c.picked ? `<div class="choices">${c.choices.map((x) => `<div class="ch"><div class="chl">${esc(x.label)}</div><div class="chv">${money(x.total)}</div><div class="cht">${esc(x.title)}</div></div>`).join('')}</div>` : `
        ${c.discount ? `<div class="was">Original price <s>${money(c.subtotal)}</s></div>` : ''}
        <div class="big">${money(c.total)}</div>${c.picked ? `<div class="cht">${esc(c.picked.label)}: ${esc(c.picked.title)}</div>` : ''}`}
        ${c.discount ? `<div class="tag">${esc((p.discount?.label || 'DISCOUNT').toUpperCase())} · SAVE ${money(c.discount)}</div>` : ''}
        <div class="small">${p.permitted === false ? 'Installed' : 'Permitted, installed'}, tested, and cleaned up. No sales tax.${c.options.length ? ` Optional add-on${c.options.length === 1 ? '' : 's'} priced separately.` : ''}</div>
      </div>
      <div class="ov"><div class="kick">PROJECT OVERVIEW</div>
        ${overview.map((t) => `<p>${esc(t)}</p>`).join('') || '<p>&nbsp;</p>'}
        ${siteBlock ? `<div class="kick" style="margin-top:6px">JOB SITE</div><p>${siteBlock}${p.gc ? `<br>General contractor: ${esc(p.gc)}` : ''}</p>` : ''}
      </div>
    </div>
    <div class="grow"></div>${footer(n, T, p)}</section>`);

  // Reference photos and documents, placed under the price group they belong to.
  const refs = placedAttachments(p.attachments, c, p);
  const refFor = (gi) => refs.some((r) => r.gi === gi) ? `<span class="seeref" data-ref="ref-${gi}"> · see photos</span>` : '';
  const scopeHTML = `${section(1, 'SCOPE OF WORK', 'What’s included')}<div class="bullets">${scope.map(bullet).join('')}</div>`;
  const row = (gi, i, prefix = '') => `<tr class="${i % 2 ? 'alt' : ''}"><td>${esc(c.groups[gi].option ? optionName(p.groups[gi]) : c.groups[gi].choice ? choiceTitle(p.groups[gi], c.groups[gi].choice) : c.groups[gi].name)}${refFor(gi)}</td><td class="r">${prefix}${money(c.groups[gi].total)}</td></tr>`;
  const sharedIdx = c.groups.map((g, gi) => [g, gi]).filter(([g]) => !g.option && !g.choice).map(([, gi]) => gi);
  const discountRows = (sub) => c.discount ? `<tr class="sub"><td>Subtotal</td><td class="r">${money(sub)}</td></tr><tr><td class="green">${esc(p.discount?.label || 'Discount')}</td><td class="r green">−${money(c.discount)}</td></tr>` : '';
  const addonHTML = c.options.length ? `<table class="tbl opt"><thead><tr><th>OPTIONAL ADD-ONS (NOT IN ANY TOTAL)</th><th class="r">ADD</th></tr></thead><tbody>
    ${c.groups.map((g, gi) => [g, gi]).filter(([g]) => g.option).map(([, gi], i) => row(gi, i, '+')).join('')}</tbody></table>` : '';
  const notesHTML = notes.length ? `<div class="note">${notes.map((t) => `<p>${esc(t)}</p>`).join('')}</div>` : '';
  const priceHTML = !c.choices.length ? `${section(2, 'INVESTMENT', 'Price breakdown')}
    <table class="tbl"><thead><tr><th>INCLUDED SCOPE</th><th class="r">PRICE</th></tr></thead><tbody>
    ${sharedIdx.map((gi, i) => row(gi, i)).join('')}
    ${discountRows(c.subtotal)}
    <tr class="tot"><td>Total installed price</td><td class="r">${money(c.total)}</td></tr></tbody></table>
    ${addonHTML}${notesHTML}` : `${section(2, 'INVESTMENT', c.picked ? 'Price breakdown' : 'Your options')}
    ${!c.picked ? `<p class="lead">This proposal has ${c.choices.length} options. Choose one when you accept${sharedIdx.length ? '; the work listed first is included in every option' : ''}.</p>` : ''}
    ${sharedIdx.length ? `<table class="tbl"><thead><tr><th>INCLUDED IN EVERY OPTION</th><th class="r">PRICE</th></tr></thead><tbody>
    ${sharedIdx.map((gi, i) => row(gi, i)).join('')}</tbody></table>` : ''}
    ${(c.picked ? [c.picked] : c.choices).map((x) => `<table class="tbl choice"><thead><tr><th>${esc(x.label.toUpperCase())}${c.picked ? ' · SELECTED' : ''}</th><th class="r">PRICE</th></tr></thead><tbody>
    ${x.groups.map((gi, i) => row(gi, i)).join('')}
    ${sharedIdx.length ? `<tr><td class="muted">Included in every option</td><td class="r">${money(c.shared)}</td></tr>` : ''}
    ${discountRows(x.subtotal)}
    <tr class="tot"><td>${esc(x.label)} total</td><td class="r">${money(x.total)}</td></tr></tbody></table>`).join('')}
    ${addonHTML}${notesHTML}`;

  const refHTML = refs.length ? `${section(3, 'REFERENCE', 'Photos and documents')}
    ${refs.map((r) => `<div class="subk kick" id="ref-${r.gi}">${esc(r.title.toUpperCase())}${r.option ? ' · OPTIONAL ADD-ON' : ''}</div>
    ${r.files.map((f) => f.image
      ? `<figure class="fig"><img src="${esc(f.url)}" alt=""><figcaption>${esc(f.caption || f.name)}</figcaption></figure>`
      : `<div class="attline"><i></i><span><b>${esc(f.name)}</b>${f.caption ? ' · ' + esc(f.caption) : ''} <em>(attached to the proposal email)</em></span></div>`).join('')}`).join('')}` : '';

  // Everything after the cover flows as one document; paginateProposal() breaks it into pages where they're full.
  // Jacob signs for the company on every proposal (he gives final approval on all of them).
  const signer = a.signatures?.jacob;
  pages.push((n, T) => `<section class="page flow">${band(a, label)}
    ${scopeHTML}
    ${priceHTML}
    ${refHTML}
    ${section(refs.length ? 4 : 3, 'TERMS', 'Details and exclusions')}
    ${excl.length ? `<div class="subk kick">NOT INCLUDED</div><div class="bullets excl">${excl.map(bullet).join('')}</div>` : ''}
    <div class="terms3">
      <div><div class="kick">PAYMENT</div><p>${esc(p.kind === 'commercial' && s.paymentTermsCommercial ? s.paymentTermsCommercial : s.paymentTerms)}</p></div>
      <div><div class="kick">WARRANTY</div><p>${esc(s.warranty)}</p></div>
      <div><div class="kick">VALIDITY</div><p>This proposal is valid through ${esc(longDate(valid))}. Changes to the scope after acceptance are priced as a written change order before the work is done.</p></div>
    </div>
    <div class="accblock">
    ${section(refs.length ? 5 : 4, 'ACCEPTANCE', 'Let’s get it scheduled')}
    <p class="acc">${c.choices.length && !c.picked
      ? `By signing below, the customer accepts the option selected below, at that option's total, including the scope, exclusions, and terms above, and authorizes Empire Electric &amp; Integrated Technologies to schedule the work.`
      : `By signing below, the customer accepts this proposal${c.picked ? ` (${esc(c.picked.label)})` : ''} for ${money(c.total)}, including the scope, exclusions, and terms above, and authorizes Empire Electric &amp; Integrated Technologies to schedule the work.`}${c.options.length ? ' Optional add-ons are not included unless added in writing.' : ''}</p>
    ${c.choices.length ? `<div class="pick">${c.choices.map((x) => `<div class="pk${c.picked && c.picked.label === x.label ? ' on' : ''}"><span class="box">${c.picked && c.picked.label === x.label ? '✓' : ''}</span><b>${esc(x.label)}</b> · ${esc(x.title)} · ${money(x.total)}</div>`).join('')}</div>` : ''}
    <div class="sigs">
      <div class="sig">${sg ? `<img src="${sg.signature}" alt="">` : ''}<div class="ln"></div><div class="cap">Customer signature${sg ? ' · ' + esc(sg.name) : cust.name ? ' · ' + esc(cust.name) : ''}</div></div>
      <div class="sig"><div class="dv">${sg ? esc(shortDate(sg.date)) : ''}</div><div class="ln"></div><div class="cap">Date</div></div>
      <div class="sig">${signer ? `<img src="${signer}" alt="">` : ''}<div class="ln"></div><div class="cap">Empire Electric · ${esc(PREPARERS.jacob.name)}</div></div>
      <div class="sig"><div class="dv">${p.sentDate ? esc(shortDate(p.sentDate)) : ''}</div><div class="ln"></div><div class="cap">Date</div></div>
    </div>
    ${sg ? `<div class="audit">Accepted electronically by ${esc(sg.name)}${sg.email ? ' (' + esc(sg.email) + ')' : ''} on ${esc(sg.atText || longDate(sg.date))}${sg.ip ? ', IP ' + esc(sg.ip) : ''}, through Empire Hub.${sg.jobNumber ? ' Job ' + esc(sg.jobNumber) + '.' : ''}</div>` : ''}
    </div>
    <div class="grow"></div>${footer(n, T, p)}</section>`);

  const T = pages.length;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(p.number ? p.number + ' · ' : '')}${esc(p.title || 'Proposal')}</title><style>${css(a)}</style></head><body>${pages.map((f, i) => f(i + 1, T)).join('')}<script>(${paginateProposal.toString()})(document)</script></body></html>`;
}

// ---------- pagination ----------
// Pages are fixed Letter size, so text that doesn't fit used to be cut off. This measures each page in the
// browser and moves whatever doesn't fit to a continuation page (same header band and footer), splitting
// bullet lists, tables, and note boxes row by row. Runs once per document, after the fonts load.
// Must stay self-contained: it's also inlined into the HTML as a script for the PDF service.
export function paginateProposal(doc) {
  if (!doc || !doc.body || doc.body.getAttribute('data-paged')) return Promise.resolve();
  const run = () => {
    if (doc.body.getAttribute('data-paged')) return;
    doc.body.setAttribute('data-paged', '1');
    const FIXED = ['band', 'grow', 'foot', 'hero', 'trio'];
    const isFixed = (el) => FIXED.some((c) => el.classList.contains(c));
    const fits = (page) => {
      const foot = page.querySelector(':scope > .foot');
      if (!foot) return true;
      const limit = foot.getBoundingClientRect().top - 6;
      for (const el of page.children) {
        if (el === foot || el.classList.contains('grow')) continue;
        if (el.getBoundingClientRect().bottom > limit + 0.5) return false;
      }
      return page.scrollHeight <= page.clientHeight + 1;
    };
    const content = (page) => [...page.children].filter((el) => !isFixed(el));
    const newPage = (after) => {
      const pg = doc.createElement('section');
      pg.className = 'page';
      const band = doc.querySelector('.page > .band');
      if (band) pg.appendChild(band.cloneNode(true));
      const grow = doc.createElement('div'); grow.className = 'grow'; pg.appendChild(grow);
      pg.appendChild(after.querySelector(':scope > .foot').cloneNode(true));
      after.after(pg);
      return pg;
    };
    // Put a block at the top of the next page's content area.
    const toNext = (page, el, next) => {
      const first = content(next)[0] || next.querySelector(':scope > .grow');
      next.insertBefore(el, first);
    };
    // Try to split a block: move its last part into a copy on the next page. Returns true if anything moved.
    const split = (el, next) => {
      let box, items;
      if (el.matches('table')) { box = el.querySelector('tbody'); items = [...box.children]; }
      else if (el.matches('.bullets, .note')) { box = el; items = [...el.children]; }
      else return false;
      if (items.length < 2) return false;
      let copy = next.__splitOf === el ? next.__splitCopy : null;
      if (!copy) {
        copy = el.cloneNode(true);
        const cbox = copy.matches('table') ? copy.querySelector('tbody') : copy;
        cbox.innerHTML = '';
        copy.classList.add('contd');
        toNext(null, copy, next);
        next.__splitOf = el; next.__splitCopy = copy;
      }
      const cbox = copy.matches('table') ? copy.querySelector('tbody') : copy;
      const last = items[items.length - 1];
      cbox.insertBefore(last, cbox.firstChild);
      return true;
    };
    let guard = 0;
    for (let i = 0; i < doc.querySelectorAll('.page').length && guard < 400; i++) {
      const page = doc.querySelectorAll('.page')[i];
      if (page.classList.contains('cover')) {
        // Cover: shrink the title, then the overview text, then move overview paragraphs to page 2.
        const hero = page.querySelector('.hero'), h1 = hero.querySelector('h1');
        const heroFull = () => { const last = hero.querySelector('.sub') || h1; return last.getBoundingClientRect().bottom > hero.getBoundingClientRect().bottom - 30; };
        for (let fs = parseFloat(getComputedStyle(h1).fontSize); heroFull() && fs > 26; fs -= 2) h1.style.fontSize = fs - 2 + 'px';
        const sub = hero.querySelector('.sub');
        for (let fs = 16; sub && heroFull() && fs > 13; fs -= 1) sub.style.fontSize = fs - 1 + 'px';
        const ov = page.querySelector('.ov');
        for (let fs = 14.5; !fits(page) && fs > 12.5; fs -= 0.5) ov.style.fontSize = fs - 0.5 + 'px', ov.querySelectorAll('p').forEach((x) => (x.style.fontSize = fs - 0.5 + 'px'));
        if (!fits(page) && ov) {
          const next = newPage(page);
          next.classList.add('ovpage');
          const holder = doc.createElement('div'); holder.className = 'ov cont';
          holder.innerHTML = '<div class="kick">PROJECT OVERVIEW (CONTINUED)</div>';
          toNext(page, holder, next);
          while (!fits(page) && ov.children.length > 2 && guard++ < 400) holder.insertBefore(ov.lastElementChild, holder.children[1] || null);
        }
        continue;
      }
      let next = null;
      while (!fits(page) && guard++ < 400) {
        const blocks = content(page);
        if (!blocks.length) break;
        next = next || newPage(page);
        let last = blocks[blocks.length - 1];
        const heading = (el) => el.classList.contains('sec') || el.classList.contains('subk');
        // A heading stays with what follows it.
        if (heading(last) && blocks.length > 1) { toNext(page, last, next); continue; }
        // Split a list, table or note box row by row, but keep at least two rows with its heading.
        const rows = (el) => el.matches('table') ? el.querySelector('tbody').children.length : el.children.length;
        if (last.matches('table, .bullets, .note') && rows(last) > 2 && split(last, next)) continue;
        if (blocks.length === 1) break; // one block that can't be split: leave it (better clipped than lost)
        if (next.__splitOf === last) {
          // Already split onto the next page: merge what's left into that copy instead of making a second box.
          const copy = next.__splitCopy, cbox = copy.matches('table') ? copy.querySelector('tbody') : copy, box = last.matches('table') ? last.querySelector('tbody') : last;
          [...box.children].reverse().forEach((r) => cbox.insertBefore(r, cbox.firstChild));
          copy.classList.remove('contd'); last.replaceWith(copy); toNext(page, copy, next);
        } else toNext(page, last, next);
        // A heading left at the bottom goes too.
        for (let b2 = content(page); b2.length > 1 && heading(b2[b2.length - 1]); b2 = content(page)) toNext(page, b2[b2.length - 1], next);
      }
    }
    const pages = doc.querySelectorAll('.page');
    // "see photos" in the price table points to the page the photos landed on.
    const pageOf = (el) => [...pages].indexOf(el.closest('.page')) + 1;
    doc.querySelectorAll('.seeref').forEach((s) => { const target = doc.getElementById(s.getAttribute('data-ref')); if (target) s.textContent = ` · see photos, page ${pageOf(target)}`; });
    pages.forEach((pg, i) => { pg.querySelectorAll('.pn').forEach((x) => (x.textContent = String(i + 1))); pg.querySelectorAll('.pt').forEach((x) => (x.textContent = String(pages.length))); });
  };
  // Measure only after the real font and every image have loaded; measuring with a fallback font and
  // then swapping to Inter is what used to leave text cut off at the bottom of a page.
  const fonts = doc.fonts ? Promise.all(['400', '600', '700', '800'].map((w) => doc.fonts.load(`${w} 16px Inter`).catch(() => null))).then(() => doc.fonts.ready) : Promise.resolve();
  const images = Promise.all([...doc.images].map((im) => im.complete ? null : new Promise((r) => { im.addEventListener('load', r, { once: true }); im.addEventListener('error', r, { once: true }); })));
  const timeout = new Promise((r) => setTimeout(r, 10000));
  return Promise.race([Promise.all([fonts, images]), timeout]).then(run, run);
}

export function previewProposalHTML(html) {
  return html.replace('</head>', '<style>@media screen{html,body{background:#d9dcd6}body{padding:16px 0}.page{margin:0 auto 16px;box-shadow:0 4px 18px rgba(0,0,0,.18)}}</style></head>');
}

function css(a) {
  const G = '#4aa04a', GD = '#2f7d33', INK = '#1c1b17';
  return `${a.fonts.map(([w, u]) => `@font-face{font-family:'Inter';font-weight:${w};src:url(${u})}`).join('')}
@page{size:letter;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{font-family:Inter,Arial,Helvetica,sans-serif;color:${INK};-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:816px;height:1056px;padding:0 56px 40px;display:flex;flex-direction:column;overflow:hidden;position:relative;background:#fff;page-break-after:always;break-after:page}
.page:last-child{page-break-after:auto;break-after:auto}
.grow{flex-grow:1}
.kick{font-size:12px;font-weight:700;letter-spacing:.22em;color:${GD}}
.kick.light{color:${G}}
.slashes{position:absolute;right:0;top:0}.s1{fill:${G};opacity:.9}.s2{fill:${G};opacity:.45}.s3{fill:${G};opacity:.2}
.cover{padding:0 0 40px}
.hero{position:relative;height:400px;flex-shrink:0;background:${INK};border-bottom:8px solid ${G};padding:40px 56px 44px;display:flex;flex-direction:column;overflow:hidden}
.herologo{position:relative;width:190px;height:auto;flex-shrink:0}
.hero .grow{min-height:14px}
.hero h1{position:relative;margin:14px 0 0;font-size:44px;line-height:1.08;font-weight:800;letter-spacing:-.02em;color:#fff;max-width:560px;overflow-wrap:anywhere}
.hero h1.l{font-size:38px}.hero h1.xl{font-size:32px}
.hero .sub{position:relative;margin:12px 0 0;font-size:16px;line-height:1.45;color:#c9c8c2;max-width:540px}
.hero .kick{position:relative;letter-spacing:.28em}
.trio{padding:36px 56px 0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:28px}
.trio>div{display:flex;flex-direction:column;gap:8px;padding-top:14px;border-top:3px solid ${G}}
.v{font-size:14.5px;line-height:1.5}
.duo{padding:32px 56px 0;display:grid;grid-template-columns:280px minmax(0,1fr);gap:32px;align-items:stretch}
.price{background:${INK};padding:28px 28px 26px;display:flex;flex-direction:column;gap:6px;border-top:6px solid ${G}}
.price .was{font-size:15px;color:#c9c8c2;margin-top:4px}
.price .big{font-size:52px;font-weight:800;line-height:1.05;letter-spacing:-.02em;color:#fff;margin-top:4px}
.price .tag{align-self:flex-start;margin-top:6px;background:${G};color:${INK};font-size:12px;font-weight:700;letter-spacing:.06em;padding:5px 10px}
.price .small{font-size:13px;line-height:1.5;color:#c9c8c2;margin-top:8px}
.ov{display:flex;flex-direction:column;gap:10px}
.ov p{margin:0;font-size:14.5px;line-height:1.6;color:#34332e}
.foot{flex-shrink:0;margin-top:0;padding-top:16px;border-top:1px solid #dadcd6;display:flex;justify-content:space-between;align-items:center;gap:24px;font-size:12px;line-height:1.5;color:#6e6c66}
.cover .foot{margin:0 56px}
.foot .r{text-align:right}
.band{position:relative;margin:0 -56px;height:72px;flex-shrink:0;background:${INK};border-bottom:5px solid ${G};padding:0 56px;display:flex;justify-content:space-between;align-items:center;overflow:hidden}
.bandlogo{position:relative;height:40px;width:auto}
.bandlabel{position:relative;font-size:12px;font-weight:600;letter-spacing:.18em;color:#c9c8c2;margin-right:110px}
.sec{margin-top:30px;display:flex;flex-direction:column;gap:6px}
.sec h2{margin:0;font-size:26px;font-weight:800;letter-spacing:-.01em}
.bullets{margin-top:16px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:28px;row-gap:10px}
.b{display:flex;gap:12px;align-items:flex-start;font-size:13px;line-height:1.5;color:#34332e;margin-bottom:6px}
.bullets .b{margin:0}
.b i{width:10px;height:10px;background:${G};margin-top:5px;flex-shrink:0;transform:skewX(-18deg)}
.tbl{margin-top:16px;width:100%;border-collapse:collapse;font-size:14px}
.tbl th{background:${INK};color:#fff;text-align:left;padding:12px 16px;font-size:12px;font-weight:700;letter-spacing:.16em}
.tbl td{padding:11px 16px;border-bottom:1px solid #dadcd6}
.tbl .r{text-align:right;font-variant-numeric:tabular-nums;width:160px}
.tbl tr.alt td{background:#f6f7f4}
.tbl tr.sub td{border-top:2px solid ${INK};font-weight:700}
.tbl .green{color:${GD};font-weight:700}
.tbl tr.tot td{border-top:3px solid ${G};background:#f6f7f4;padding:16px;font-size:16px;font-weight:800}
.tbl tr.tot td.r{font-size:22px;color:${GD}}
.tbl.choice{margin-top:18px}.tbl td.muted{color:#6e6c66;font-style:italic}
.lead{margin:12px 0 0;font-size:13.5px;line-height:1.55;color:#34332e}
.choices{display:flex;flex-direction:column;gap:12px;margin-top:6px}
.ch{border-top:1px solid #3a3933;padding-top:10px}.ch:first-child{border-top:0;padding-top:0}
.chl{font-size:12px;font-weight:700;letter-spacing:.14em;color:#4aa04a;text-transform:uppercase}
.chv{font-size:34px;font-weight:800;line-height:1.1;color:#fff;letter-spacing:-.02em}
.cht{font-size:12.5px;line-height:1.4;color:#c9c8c2}
.pick{margin-top:16px;display:flex;flex-direction:column;gap:8px}
.pk{display:flex;align-items:center;gap:10px;font-size:13.5px;color:#34332e}
.pk .box{width:16px;height:16px;border:1.5px solid #1c1b17;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;flex-shrink:0}
.pk.on{color:#1c1b17}.pk.on .box{background:#4aa04a;border-color:#4aa04a;color:#fff}
.tbl.opt{margin-top:18px}.tbl.opt th{background:#4a4944}.tbl.opt td.r{color:${GD};font-weight:700}
.ov.cont{margin-top:30px}.ov.cont p{font-size:14.5px;line-height:1.6;margin:0 0 10px;color:#34332e}
.note{margin-top:18px;background:#f6f7f4;border-top:3px solid ${G};padding:12px 20px;font-size:13px;line-height:1.6;color:#34332e}
.note p{margin:0 0 4px}
.subk{margin-top:18px}
.seeref{font-size:12px;color:#2f7d33;font-weight:600;white-space:nowrap}
.fig{margin:10px 0 4px;display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.fig img{max-width:100%;max-height:430px;object-fit:contain;border:1px solid #dadcd6}
.fig figcaption{font-size:12px;color:#6e6c66;line-height:1.4}
.attline{display:flex;gap:12px;align-items:flex-start;font-size:13px;line-height:1.5;color:#34332e;margin-top:8px}
.attline i{width:10px;height:10px;background:#4aa04a;margin-top:5px;flex-shrink:0;transform:skewX(-18deg)}
.attline em{color:#6e6c66;font-style:normal}
.bullets.excl{margin-top:10px;row-gap:6px}
.terms3{margin-top:22px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px}
.terms3 p{margin:6px 0 0;font-size:12.5px;line-height:1.55;color:#34332e}
.terms p{margin:6px 0 14px;font-size:13px;line-height:1.55;color:#34332e}
.terms .kick{margin-bottom:8px}
.acc{margin:14px 0 0;font-size:13.5px;line-height:1.6;color:#34332e}
.sigs{margin-top:30px;display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);column-gap:40px;row-gap:34px}
.sig{position:relative;display:flex;flex-direction:column;gap:8px;padding-top:42px}
.sig img{position:absolute;left:6px;bottom:30px;max-height:52px;max-width:220px}
.sig .dv{position:absolute;left:6px;bottom:32px;font-size:14px}
.sig .ln{border-bottom:1px solid ${INK}}
.sig .cap{font-size:12px;color:#6e6c66}
.audit{margin-top:16px;font-size:10px;line-height:1.4;color:#6e6c66}
`;
}
