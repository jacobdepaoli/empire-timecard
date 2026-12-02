// Empire Electric & Integrated Technologies: employment offer letter template.
// renderOfferHTML(offer, assets) -> complete HTML document (4 letter-size pages).
// Shared by the hub's Offers tool (live preview) and the `offers` Edge Function (sent + signed PDFs).
// Keep this file dependency-free: the Edge Function deploys a copy of it.
// Copy for the Edge Function: supabase/functions/offers/offerTemplate.js (identical file).

// Fonts and logo are public files on the hub's site; signatures are passed in as data URLs.
export function assetsFor(base = '', signatures = {}) {
  return {
    logo: `${base}/offers/logo.svg`,
    fonts: { headBold: `${base}/offers/fonts/Carlito-Bold.woff2`, body: `${base}/offers/fonts/LiberationSans-Regular.woff2`, bodyBold: `${base}/offers/fonts/LiberationSans-Bold.woff2` },
    signatures,
  }
}

export const ROLES = {
  apprentice: { title: 'Electrical Apprentice', article: 'an' },
  journeyman: { title: 'Journeyman Electrician', article: 'a' },
};

export const SIGNERS = {
  jacob:   { name: 'Jacob J. DePaoli',        first: 'Jacob',   title: 'Director of Electrical & Integrated Technologies' },
  candace: { name: 'Candace V. DePaoli',      first: 'Candace', title: 'Electrical Division Controller' },
  oscar:   { name: 'Oscar Guzman Contreras',  first: 'Oscar',   title: 'Project Manager / Field Superintendent' },
};

export const DEFAULTS = {
  role: 'apprentice',
  firstName: '', lastName: '',
  employmentType: 'Full-time',
  payType: 'hourly',          // hourly | salary
  payRate: 28,                // $/hr if hourly, $/yr if salary
  hoursPerWeek: 40,
  sentDate: null,             // set automatically on send (ISO yyyy-mm-dd)
  acceptBy: '',
  startMode: 'window',        // fixed | window
  startDate: '',              // fixed: first day. window: earliest available date
  startWindowEnd: '',         // window: latest date they may pick
  reportTime: '',             // optional, fixed mode only, e.g. "7:00 AM"
  relocating: false,
  probationDays: 90,
  insurance: 'afterProbation', // afterProbation | firstOfMonth | date | none
  insuranceDays: 90,           // waiting period used by afterProbation / firstOfMonth
  insuranceDate: '',
  premiumPct: 100,
  ptoHours: 80,
  ptoAfterDays: 90,
  transport: 'rideAlong',     // rideAlong | own | companyVehicle
  extendedBy: 'jacob',
  coSigner: 'candace',        // or '' for none
};

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const parse = (iso) => { if (!iso) return null; const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const longDate = (iso) => { const d = parse(iso); return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}` : '________'; };
const dayDate = (iso) => { const d = parse(iso); return d ? `${DAYS[d.getDay()]}, ${longDate(iso)}` : '________'; };
const shortDate = (iso) => { const d = parse(iso); return d ? `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}` : ''; };
const money = (n, cents = true) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
const possessive = (name) => `${name}’${/s$/i.test(name) ? '' : 's'}`;
const hoursWeeks = (h, perWeek) => { const w = h / perWeek; return Number.isInteger(w) && w > 0 ? `${w === 1 ? 'one week' : ['', '', 'two', 'three', 'four'][w] ? ['', '', 'two', 'three', 'four'][w] + ' weeks' : w + ' weeks'} (${h} hours)` : `${h} hours`; };
const orList = (arr) => arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' or ' + arr[arr.length - 1];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

// Plain-language warnings the hub shows before sending (not printed on the letter).
export function checkOffer(o) {
  const w = [];
  if (!o.firstName || !o.lastName) w.push('Employee name is missing.');
  if (!o.acceptBy) w.push('Acceptance deadline is missing.');
  if (!o.startDate) w.push(o.startMode === 'window' ? 'Earliest start date is missing.' : 'Start date is missing.');
  if (o.startMode === 'window' && !o.startWindowEnd) w.push('Latest start date is missing.');
  if (o.insurance === 'afterProbation' && o.insuranceDays > 90) w.push('Health coverage waiting periods over 90 days are generally not allowed for group health plans.');
  if (o.insurance === 'firstOfMonth' && o.insuranceDays > 60) w.push('"First of the month after 90 days" can push coverage past the 90-day waiting-period limit. Use 60 days or fewer with this option, or check with the insurance broker.');
  if ([o.extendedBy, o.coSigner].includes('oscar')) w.push('Oscar’s signature is still a placeholder.');
  return w;
}

// ---------- role-specific copy ----------
const COPY = {
  apprentice: {
    welcome: 'We look forward to helping you develop your skills, take pride in your work, and build a lasting career with a team that cares about you and your family.',
    p2Title: 'A place to learn and belong.',
    probation: 'are an introductory, probationary period for training, feedback, and making sure expectations are clear. We will support your learning and discuss progress as you grow into the role.',
    returnAsk: 'In return, we ask for dependable attendance, honest communication, respect for others, and a willingness to learn. Ask questions, speak up when something is unclear, and never feel that you must guess to keep up. We want you to finish each day safely and go home proud of the work you helped complete.',
    reviewBasis: 'your performance, skill development, reliability, safety, and quality of work',
    closing: 'we are excited about what you can bring to this team and the opportunity to help you grow.',
    roleIntro: 'You will work under the direction of a journeyman or designated supervisor. Duties will grow with your training and demonstrated ability. You are not expected to perform unfamiliar, unsafe, or unauthorized work independently.',
    duties: [
      ['Safety and readiness.', 'Follow jobsite rules, use required PPE, participate in safety meetings, and report hazards, injuries, near misses, and damaged equipment promptly. Follow instructed lockout/tagout procedures. Stop and ask if conditions are unsafe or outside your training; do not perform energized electrical work independently.'],
      ['Daily preparation.', 'Arrive at the assigned reporting location on time and ready for the scheduled workday. Review the day’s plan, help load and unload tools and materials, check needed supplies, and communicate shortages before they delay the crew.'],
      ['Layout and installation.', 'Assist with measurements, layout, conduit bending and installation, boxes, supports, raceways, cable routing, wire pulling, lighting, receptacles, switches, equipment connections, and grounding and bonding as assigned and supervised.'],
      ['Integrated technologies.', 'Assist with structured cabling, CAT6/data and communications wiring, device mounting, cable management, keystones, patch panels, and other low-voltage systems within your training and the project scope.'],
      ['Testing and troubleshooting.', 'Assist with circuit identification, labeling, inspections, testing, and troubleshooting under supervision. Use meters and test equipment only as trained and authorized. Report findings and request review before circuits are energized or work is concealed.'],
      ['Plans and workmanship.', 'Learn to read drawings, specifications, circuit schedules, and manufacturer instructions. Develop knowledge of applicable electrical codes. Keep installations straight, supported, protected, accurately labeled, and consistent with company standards.'],
      ['Tools and materials.', 'Use and maintain hand and power tools safely. Keep company tools, vehicles, and storage areas organized; protect equipment from loss and damage. Track materials, save usable surplus, and report damaged or missing items.'],
      ['Site care and physical work.', 'Protect finished surfaces and customer property. Help with setup, cleanup, material handling, and removal of debris. Work may involve standing, bending, kneeling, overhead work, ladders, and indoor or outdoor conditions. Use lifting aids or team assistance when needed. Essential duties are performed with or without reasonable accommodation.'],
      ['Records and communication.', 'Submit accurate time and job records, including all work and required travel. Share progress, questions, delays, and errors promptly. Be courteous with customers and other trades, protect private customer information, and refer scope or pricing changes to your supervisor.'],
      ['Training and teamwork.', 'Participate in assigned training and applicable apprenticeship requirements, maintain required training records or credentials, accept coaching, and apply feedback. Assist the crew with other reasonable duties consistent with your role, qualifications, and safety training.'],
    ],
  },
  journeyman: {
    welcome: 'We look forward to the skill and leadership you will bring to our crews, and to building a lasting career with a team that cares about you and your family.',
    p2Title: 'A place to lead and belong.',
    probation: 'are an introductory, probationary period for getting to know our standards, systems, crews, and customers, and for making sure expectations are clear on both sides. We will check in regularly and discuss how things are going.',
    returnAsk: 'In return, we ask for dependable attendance, honest communication, respect for others, and leadership by example. Share what you know with the people working beside you, speak up when something is unclear or unsafe, and hold the work to a standard you are proud to put your name on. We want every member of your crew to finish each day safely.',
    reviewBasis: 'your performance, workmanship, leadership, reliability, safety, and quality of work',
    closing: 'we are excited about the experience and leadership you will bring to this team and the crews you will help develop.',
    roleIntro: 'You will plan, lead, and perform electrical and integrated-technology work under the direction of the project manager and the company’s license qualifier. You are responsible for the safety, quality, and productivity of your assigned work and for guiding the apprentices assigned to you.',
    duties: [
      ['Safety leadership.', 'Follow and enforce jobsite rules and required PPE, and lead or take part in safety meetings. Establish an electrically safe work condition with lockout/tagout before work begins. Perform energized work only when it is justified, authorized, and done under the company’s electrical safety program. Stop work when conditions are unsafe and report hazards, injuries, and near misses promptly.'],
      ['Crew leadership and apprentice development.', 'Direct and supervise assigned apprentices, give them tasks within their training, demonstrate correct methods, check their work, and give honest feedback. Never leave an apprentice to perform work beyond their training or energized work alone. Support required apprenticeship records.'],
      ['Planning and coordination.', 'Review drawings, scope, and schedule with the project manager before work starts. Plan the day’s tasks, crew, tools, and materials; coordinate with the general contractor and other trades; and raise conflicts, shortages, and delays early.'],
      ['Installation.', 'Lay out and install services, panels, feeders and branch circuits, conduit and raceway systems, boxes, wiring devices, lighting and controls, equipment connections, and grounding and bonding on residential and commercial projects.'],
      ['Integrated technologies.', 'Install, terminate, label, and test structured cabling, CAT6/data, communications, access control, audio/video, and other low-voltage systems to project scope and industry standards.'],
      ['Code, inspections, and workmanship.', 'Install work to the electrical code as adopted locally, manufacturer instructions, and company standards. Prepare work for rough and final inspections, attend when requested, and correct deficiencies promptly. Bring code interpretations and design questions to the license qualifier. Keep installations straight, supported, protected, and accurately labeled.'],
      ['Testing, troubleshooting, and service.', 'Diagnose and repair electrical and low-voltage problems using meters and test equipment safely. Verify circuits before energizing and before work is concealed. Handle service calls professionally, including complete T&M records.'],
      ['Tools, vehicles, and materials.', 'Care for company tools, test equipment, and any assigned vehicle. Check materials out to the correct job, save usable surplus, keep storage organized, and report damaged or missing items. Work may involve standing, kneeling, overhead work, ladders, and indoor or outdoor conditions; essential duties are performed with or without reasonable accommodation.'],
      ['Records and communication.', 'Submit accurate time, T&M, and job records, including notes and photos. Be courteous with customers and other trades, protect private customer information, and refer scope or pricing changes to the project manager.'],
      ['Credentials and training.', 'Maintain any electrical certifications or cards required where we work, along with required safety training. Take part in company training and keep current with code changes.'],
    ],
  },
};

// ---------- text builders ----------
function payBits(o) {
  const hourly = o.payType !== 'salary';
  const rate = hourly ? `${money(o.payRate)} per hour` : `${money(o.payRate, false)} per year`;
  const kind = `${o.employmentType}, ${hourly ? 'hourly' : 'salaried'}, nonexempt`;
  const firstPara = hourly
    ? `Your starting rate is ${rate}, subject to normal payroll withholdings.`
    : `Your starting salary is ${rate}, paid in equal installments on the regular payroll schedule and subject to normal payroll withholdings. Your salary covers a regular ${o.hoursPerWeek}-hour workweek, and this position is classified as nonexempt.`;
  return { rate, kind, firstPara };
}

function startBits(o, first, contacts, sg) {
  const s = parse(o.startDate), e = parse(o.startWindowEnd);
  if (o.startMode === 'fixed') {
    const when = dayDate(o.startDate);
    const time = o.reportTime ? ` at ${esc(o.reportTime)}` : '';
    return {
      box: longDate(o.startDate),
      heading: 'Your first day',
      body: `Your first scheduled workday is ${when}. Please report to the shop at 19 Glen Carran Circle${time} unless we arrange a different reporting location with you in advance. ${o.relocating ? 'We know a move takes planning; if anything changes, please let ' + contacts + ' know as early as you can.' : 'If anything comes up before then, please let ' + contacts + ' know as early as you can.'}`,
      fillIn: '',
      acceptLine: `Please sign and return this offer by ${longDate(o.acceptBy)}, and before your first day of work.`,
    };
  }
  const sameMonth = s && e && s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear();
  const monthName = s ? MONTHS[s.getMonth()] : '';
  const fill = sameMonth ? `${s.getMonth() + 1} / ______ / ${String(s.getFullYear()).slice(2)}` : '______ / ______ / ______';
  return {
    box: sameMonth ? `${monthName} ${s.getDate()}–${e.getDate()}, ${s.getFullYear()}` : `${longDate(o.startDate)} – ${longDate(o.startWindowEnd)}`,
    heading: sameMonth ? `A ${monthName} start that gives you room to settle in` : 'A start date that gives you room to settle in',
    body: `You shared that you are available beginning ${longDate(o.startDate)}. As a welcome courtesy, you may select a later start date, up to ${longDate(o.startWindowEnd)}, if you would like additional time to ${o.relocating ? 'settle into your new home' : 'wrap things up before your first day'}. Please complete the ${sameMonth ? 'day' : 'date'} and initial below, then coordinate your first scheduled workday with ${contacts} before starting.`,
    fillIn: sg
      ? `<div class="fill"><span>Selected start date:&nbsp; <u>${longDate(sg.startDate)}</u></span><span>${esc(possessive(first))} initials: <u>${esc(sg.initials)}</u></span></div>`
      : `<div class="fill"><span>Selected start date:&nbsp; ${fill}</span><span>${esc(possessive(first))} initials: __________</span></div>`,
    acceptLine: `Please sign and return this offer by ${longDate(o.acceptBy)}, and before your first day of work. Complete and initial the ${sameMonth ? monthName + ' ' : ''}start-date field on page 1 and coordinate that date with ${contacts}. ${o.relocating ? `If your move requires a date ${sameMonth ? 'outside ' + monthName : 'outside that window'}, contact us so we can confirm a revised date in writing.` : 'If you need a different date, contact us so we can confirm it in writing.'}`,
  };
}

function insuranceText(o) {
  if (o.insurance === 'none') return '';
  let when;
  if (o.insurance === 'date') when = `Your coverage is scheduled to become effective on ${longDate(o.insuranceDate)}, provided enrollment is completed on time`;
  else if (o.insurance === 'firstOfMonth') when = `Coverage becomes effective on the first day of the month after you complete ${o.insuranceDays} days of employment`;
  else when = `After completing ${o.insuranceDays} days of employment, you will be eligible for coverage`;
  const pct = Number(o.premiumPct) >= 100 ? '100% of the premiums' : `${o.premiumPct}% of the premiums`;
  return `<p><b>Medical, dental, and vision:</b> ${when}. The company pays ${pct} for your employee-only coverage. Eligible family/dependent coverage may be elected at your expense. Plan terms, covered services, deductibles, copays, and enrollment requirements apply; company-paid premiums do not mean all medical expenses are covered.</p>`;
}

function ptoText(o) {
  if (!Number(o.ptoHours)) return '';
  const when = Number(o.ptoAfterDays) > 0 ? `Upon completion of your first ${o.ptoAfterDays} calendar days, you will receive` : 'Beginning on your first day, you will have'
  return `<p><b>Paid time off:</b> ${when} ${hoursWeeks(Number(o.ptoHours), Number(o.hoursPerWeek))} of PTO, available for use rather than earned gradually through accrual. Your annual PTO benefit is ${o.ptoHours} hours, based on a ${o.hoursPerWeek}-hour workweek. Scheduling, annual renewal, carryover, and other administration follow the company’s written policy and applicable law.</p>`;
}

function transportText(o) {
  const intro = 'Our usual starting location is the shop at 19 Glen Carran Circle, Sparks, NV 89431.';
  const paid = 'Ordinary travel between home and the assigned reporting location is generally your commute. Required shop duties, travel from the shop to the jobsite after reporting for work, travel between jobsites, and a required return to the shop are recorded and paid as work time.';
  if (o.transport === 'companyVehicle') {
    return `<p>${intro} Some assignments will require you to report directly to the jobsite. When a company vehicle is assigned to you, it is for company business under the company vehicle policy, and you are responsible for its safe operation, keeping it stocked and organized, and reporting damage or maintenance needs promptly.</p><p>${paid}</p>`;
  }
  const ride = o.transport === 'rideAlong' ? ' When scheduling, vehicle space, and project conditions allow, you will ride from the shop with a journeyman.' : '';
  const help = o.transport === 'rideAlong' ? ' If transportation assistance is needed, let us know early; we will try to help when arrangements are available, but a daily ride or company vehicle is not guaranteed.' : '';
  return `<p>${intro}${ride} Some assignments will require you to report directly to the jobsite.</p><p>You are responsible for reliable transportation from home to the assigned reporting location and back home.${help}</p><p>${paid} Any required use of a personal vehicle for company business will be coordinated in advance.</p>`;
}

// ---------- page shell ----------
function page(n, footerName, assets, kicker, title, body) {
  return `<section class="page">
  <header><img class="logo" src="${assets.logo}" alt="Empire Electric">
    <div class="addr"><b>EMPIRE ELECTRIC<br>&amp; INTEGRATED TECHNOLOGIES</b><br>19 Glen Carran Circle<br>Sparks, NV 89431</div></header>
  <main><div class="kicker">${kicker}</div><h1>${title}</h1>${body}</main>
  <footer><span class="tag">PEOPLE FIRST.&nbsp; PRIDE IN THE WORK.</span><span class="pg">${esc(footerName.toUpperCase())}&nbsp; / &nbsp;<b>${n}</b></span></footer>
</section>`;
}

function sigBlock(key, dateISO, assets) {
  const s = SIGNERS[key];
  const img = assets.signatures?.[key]
    ? `<img class="sig" src="${assets.signatures[key]}" alt="">`
    : `<div class="sig-ph">Signature on file (pending)</div>`;
  return `<div class="signer">${img}<div class="line"></div><div class="nm">${s.name}</div><div class="ttl">${s.title}</div><div class="dt">Date: <span>${shortDate(dateISO)}</span></div></div>`;
}

// ---------- main ----------
export function renderOfferHTML(input, assets) {
  const o = { ...DEFAULTS, ...input };
  const role = ROLES[o.role];
  const c = COPY[o.role];
  const first = (o.firstName || 'Employee').trim();
  const full = `${first} ${(o.lastName || '').trim()}`.trim();
  const sent = o.sentDate || today();
  const signerKeys = [o.extendedBy, o.coSigner].filter((k, i, a) => k && SIGNERS[k] && a.indexOf(k) === i);
  const contacts = orList(signerKeys.map((k) => SIGNERS[k].first));
  const pay = payBits(o);
  const sg = o.signed || null;   // { signature, name, initials, startDate, date, at, email, ip }
  const start = startBits(o, first, contacts, sg);
  const relocate = o.relocating
    ? 'We know that relocating is a big step. This written offer confirms the position and the terms below so you can plan your move with confidence. We want you to have time to get settled and feel ready for your first day.'
    : 'This written offer confirms the position and the terms below so you can plan ahead with confidence. We want you to feel informed and ready for your first day.';

  const p1 = page(1, full, assets, esc(role.title.toUpperCase()), 'Offer of employment.', `
    <p class="prep"><b>Prepared for ${esc(full)}</b></p>
    <p>${esc(first)},</p>
    <p>We are pleased to offer you ${o.employmentType === 'Full-time' ? 'a full-time' : 'a part-time'} position as ${role.article} ${role.title} with Empire Electric &amp; Integrated Technologies. ${c.welcome}</p>
    <p>${relocate}</p>
    <div class="box">
      <div><label>STARTING PAY</label><strong>${pay.rate}</strong></div>
      <div><label>EMPLOYMENT</label><strong>${pay.kind}</strong></div>
      <div><label>REGULAR SCHEDULE</label><strong>${o.hoursPerWeek} hours per week</strong></div>
      <div><label>${o.startMode === 'window' ? 'START DATE WINDOW' : 'START DATE'}</label><strong>${start.box}</strong></div>
      <div><label>INTRODUCTORY PERIOD</label><strong>${o.probationDays} calendar days</strong></div>
      <div><label>ACCEPTANCE DEADLINE</label><strong>${longDate(o.acceptBy)}</strong></div>
    </div>
    <h2>${start.heading}</h2>
    <p>${start.body}</p>
    ${start.fillIn}
    <h2>Pay, overtime, and opportunities to grow</h2>
    <p>${pay.firstPara} Overtime may be available based on project needs but is not guaranteed. Overtime must be approved in advance; all hours worked must be recorded and will be paid. Overtime is paid at 1.5 times your regular rate for hours worked over 40 in a workweek, or as otherwise required by law.</p>
    <p>Performance and compensation reviews are planned at approximately ${o.probationDays} days and one year. A pay increase may be awarded based on ${c.reviewBasis}. A review does not guarantee a raise or a particular increase.</p>`);

  const p2 = page(2, full, assets, 'SUPPORT, BENEFITS &amp; THE WORKDAY', c.p2Title, `
    <h2>Your first ${o.probationDays} days and benefits</h2>
    <p>Your first ${o.probationDays} calendar days ${c.probation}</p>
    ${insuranceText(o)}
    ${ptoText(o)}
    <p>Candace will provide enrollment information and confirm your ${o.insurance === 'none' ? '' : 'coverage effective date and '}PTO details. Any benefits or leave required by law remain available on the applicable legal schedule.</p>
    <h2>Reporting location and transportation</h2>
    ${transportText(o)}
    <h2>Family, communication, and respect</h2>
    <p>We believe good work starts with people who feel supported. Family responsibilities matter here. Communicate scheduling needs and unexpected situations as early as you reasonably can so we can work together on practical arrangements while meeting our commitments to customers and the crew.</p>
    <p>${c.returnAsk}</p>`);

  const p3 = page(3, full, assets, esc(role.title.toUpperCase()), 'Your role and responsibilities.', `
    <p class="lead">${c.roleIntro}</p>
    ${c.duties.map(([h, t]) => `<p class="duty"><b>${h}</b> ${t}</p>`).join('\n')}`);

  const p4 = page(4, full, assets, 'WELCOME TO EMPIRE', 'Let’s make it official.', `
    <p class="lead">${esc(first)}, ${c.closing} ${o.relocating ? 'We value the trust involved in moving for a new job, and we' : 'We'} look forward to welcoming you to Empire.</p>
    <h2>Employment understanding</h2>
    <p>Employment is at will. You or the company may end the employment relationship at any time, with or without cause or advance notice, subject to applicable law. This offer does not establish a fixed term of employment. Completion of the introductory period does not change the at-will relationship.</p>
    <p>You will be expected to follow company safety standards and workplace policies and complete required employment eligibility and payroll documentation. The responsibilities in this offer describe the role and may reasonably evolve with ${o.role === 'apprentice' ? 'training' : 'experience'} and project needs.</p>
    <h2>Accepting your offer</h2>
    <p>${start.acceptLine}</p>
    <p>By signing below, I accept the ${role.title} position with Empire Electric &amp; Integrated Technologies under the terms described in this offer, including the pay, benefits, work expectations, and at-will employment relationship.</p>
    <div class="emp">${sg ? `<img class="esig" src="${sg.signature}" alt="">` : ''}<div class="line"></div><div class="nm">${esc(full)}</div><div class="dt">Date: <span>${sg ? shortDate(sg.date) : ''}</span></div></div>
    <h2 class="for">For Empire Electric &amp; Integrated Technologies</h2>
    <div class="signers">${signerKeys.map((k) => sigBlock(k, sent, assets)).join('')}</div>
    ${sg ? `<div class="audit">Electronically signed by ${esc(sg.name)}${sg.email ? ' (' + esc(sg.email) + ')' : ''} on ${esc(sg.atText || longDate(sg.date))}${sg.ip ? ', IP ' + esc(sg.ip) : ''}, through Empire Hub. ${sg.ref ? 'Ref. ' + esc(sg.ref) + '.' : ''}</div>` : ''}`);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Employment Offer - ${esc(full)}</title><style>${css(assets)}</style></head><body>${p1}${p2}${p3}${p4}</body></html>`;
}

function css(a) {
  return `
@font-face{font-family:'EE Head';font-weight:700;src:url(${a.fonts.headBold})}
@font-face{font-family:'EE Body';font-weight:400;src:url(${a.fonts.body})}
@font-face{font-family:'EE Body';font-weight:700;src:url(${a.fonts.bodyBold})}
@page{size:letter;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{font-family:'EE Body',Arial,sans-serif;color:#202624;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:612pt;height:792pt;position:relative;overflow:hidden;page-break-after:always;break-after:page;background:#fff}
.page:last-child{page-break-after:auto;break-after:auto}
header{position:absolute;left:0;top:0;width:612pt;height:117pt;background:#000}
header .logo{position:absolute;left:61pt;top:17pt;width:184pt;height:83pt}
header .addr{position:absolute;right:58pt;top:29pt;text-align:right;color:#fff;font-size:9pt;line-height:11pt}
header .addr b{color:#65BF3D;font-size:8.5pt;letter-spacing:.1pt}
header .addr::after{content:'';position:absolute;right:0;top:53pt;width:244pt;height:1.75pt;background:#65BF3D}
footer{position:absolute;left:0;bottom:0;width:612pt;height:41pt;background:#000;display:flex;justify-content:space-between;align-items:center;padding:0 58pt 0 58pt}
footer .tag{color:#65BF3D;font-weight:700;font-size:8pt;white-space:pre}
footer .pg{color:#fff;font-size:7pt}
footer .pg b{font-weight:400;font-size:8pt}
main{position:absolute;left:50.5pt;right:50pt;top:126pt;bottom:52pt;font-size:10.5pt;line-height:13.1pt}
.kicker{color:#34731E;font-weight:700;font-size:9pt;line-height:12pt}
h1{font-family:'EE Head',Calibri,sans-serif;font-weight:700;font-size:27pt;line-height:30pt;margin:3pt 0 14pt;color:#202624}
h2{font-family:'EE Head',Calibri,sans-serif;font-weight:700;font-size:12pt;line-height:15pt;color:#34731E;margin:12pt 0 6pt}
p{margin:0 0 7pt}
.prep{margin-bottom:8pt}
.lead{margin-bottom:9pt}
.duty{margin-bottom:8pt}
.box{display:grid;grid-template-columns:1fr 1fr;background:#F0F5ED;padding:4pt 9pt 3pt;margin:9pt 0 4pt}
.box div{padding:4pt 0 5pt}
.box label{display:block;color:#34731E;font-weight:700;font-size:8pt;line-height:10pt}
.box strong{display:block;font-size:11pt;line-height:14pt}
.fill{display:flex;gap:24pt;font-weight:700;margin:9pt 0 4pt}
.emp{width:206pt;margin:44pt 0 0 14pt;position:relative}
.emp .esig{position:absolute;left:4pt;bottom:calc(100% - 5pt);max-width:170pt;max-height:42pt}
.fill u{text-decoration:none;border-bottom:1pt solid #202624;padding:0 4pt;font-weight:700}
.audit{position:absolute;left:0;right:0;bottom:0;font-size:7pt;line-height:9pt;color:#6b736f}
.line{border-top:1.6pt solid #000;height:0}
.nm{font-weight:700;margin:10pt 0 0 4pt}
.ttl{font-size:8pt;line-height:10pt;color:#5b6360;margin:1pt 0 0 4pt}
.dt{font-size:9pt;margin:7pt 0 0 4pt;display:flex;align-items:flex-end;gap:6pt}
.dt span{flex:1;border-bottom:1.6pt solid #000;font-size:10pt;padding:0 0 1pt 8pt;min-height:13pt}
.emp .dt span{margin-left:12pt}
h2.for{margin-top:14pt}
.signers{display:flex;gap:49pt;margin:4pt 0 0 14pt}
.signer{width:192pt;position:relative;padding-top:48pt}
.signer .sig{position:absolute;left:4pt;bottom:calc(100% - 51pt);max-width:160pt;max-height:50pt}
.signer .sig-ph{position:absolute;left:0;top:6pt;width:190pt;height:38pt;border:1pt dashed #9aa39e;color:#7b847f;font-size:8pt;display:flex;align-items:center;justify-content:center}
`;
}

// For on-screen previews: gray background with a gap and shadow between pages.
export function previewHTML(html) {
  return html.replace('</head>', '<style>@media screen{html,body{background:#d9dcd6}body{padding:16px 0}.page{margin:0 auto 16px;box-shadow:0 4px 18px rgba(0,0,0,.18)}}</style></head>')
}
