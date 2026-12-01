// Maverick Expeditions — trip feedback relay (Vercel serverless function, served at /api/feedback)
//
// The browser posts the feedback form here (same origin). This function checks it again,
// adds the shared secret (kept in the Vercel environment variable FEEDBACK_SECRET, never
// sent to visitors) and forwards it to the Google Apps Script web app, which appends a row
// to the "Responses" sheet.

const ENDPOINT = process.env.FEEDBACK_ENDPOINT ||
  'https://script.google.com/macros/s/AKfycbzC8zdvJTkuJAlVvW67hRRZbFfzptN1bJVXDCURJ07b5q0Abzg1Csv73jq3b3xG6qIb/exec';

const PACKAGES = ['Islands & International', 'Student Tours', 'Family & Honeymoon', 'Pilgrimage Circuits', 'Industrial Visits', 'Corporate Offsites', 'Other'];
const NEEDS_DETAIL = new Set(['Student Tours', 'Industrial Visits', 'Corporate Offsites', 'Other']);
const RATINGS = ['Poor', 'Fair', 'Good', 'Very Good', 'Excellent'];
const ALLOWED_HOSTS = /^(www\.)?maverickexpeditions\.in$|^maverick-expeditions(-[a-z0-9-]+)?\.vercel\.app$|^localhost(:\d+)?$/i;

const HAS_MARKUP = /[<>]|&#|&[a-z]+;|javascript:|data:|vbscript:|\bon\w+\s*=|\{\{|\$\{/i;
const HAS_LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|in|io|xyz|ru|cn|top|info|biz|link|click|app|me)\b|bit\.ly|t\.me\/|wa\.me\/)/i;
const NAME_OK = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,59}$/u;
// Any provider or company domain, incl. .co.in / .ac.in, subdomains and Indian-script domains (.भारत)
const EMAIL_OK = /^[A-Za-z0-9._%+-]{1,64}@(?=.{4,253}$)(?:[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.)+(?:\p{L}[\p{L}\p{M}]{1,23}|xn--[a-z0-9-]{1,59})$/iu;

function clean(v, max, keepNewlines) {
  let s = String(v == null ? '' : v).normalize('NFKC');
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
  s = keepNewlines ? s.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
                   : s.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ');
  return s.trim().slice(0, max);
}
// Stop spreadsheet formula injection (=, +, -, @ at the start would run as a formula in Sheets)
const sheetSafe = (s) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s);

// One line per submission in Vercel's runtime logs: result only, never names, numbers or emails.
function logResult(result, extra) {
  console.log(JSON.stringify(Object.assign({ feedback: result, at: new Date().toISOString() }, extra || {})));
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body != null) return typeof req.body === 'string' ? req.body : (Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body));
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 8192) throw new Error('too-large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

function istTimestamp(d = new Date()) {
  // e.g. 30/11/2026 21:44:05 (India time)
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d).replace(',', '');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { ok: false, error: 'Method not allowed' }); }

  // Only accept posts from Maverick's own pages
  const origin = req.headers.origin;
  if (origin) { let host = ''; try { host = new URL(origin).host; } catch (_) {} if (!ALLOWED_HOSTS.test(host)) { logResult('forbidden-origin', { host }); return send(res, 403, { ok: false, error: 'Forbidden' }); } }
  if (Number(req.headers['content-length'] || 0) > 8192) return send(res, 413, { ok: false, error: 'Too large' });

  let b;
  try { b = JSON.parse(await readBody(req)); } catch (_) { logResult('bad-json'); return send(res, 400, { ok: false, error: 'Bad request' }); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return send(res, 400, { ok: false, error: 'Bad request' });

  // Bot trap: the hidden "website" field must be empty (pretend success so bots learn nothing)
  if (b.website) { logResult('bot-trap'); return send(res, 200, { ok: true }); }

  const name = clean(b.name, 60);
  const email = clean(b.email, 254);
  const mobile = clean(b.mobile, 20).replace(/\s/g, '');
  const pkg = clean(b.package, 40);
  const detail = clean(b.package_detail, 80);
  const rating = clean(b.overall_rating, 20);
  const nps = clean(b.nps, 2);
  const suggestions = clean(b.suggestions, 600, true);

  const bad = [];
  if (!NAME_OK.test(name) || HAS_MARKUP.test(name) || HAS_LINK.test(name)) bad.push('name');
  if (email && (!EMAIL_OK.test(email) || HAS_MARKUP.test(email))) bad.push('email');
  if (mobile && !/^\d{10}$/.test(mobile)) bad.push('mobile');
  if (!email && !mobile) bad.push('contact');
  if (!PACKAGES.includes(pkg)) bad.push('package');
  if (NEEDS_DETAIL.has(pkg) && (detail.length < 2 || HAS_MARKUP.test(detail) || HAS_LINK.test(detail))) bad.push('package_detail');
  if (!RATINGS.includes(rating)) bad.push('overall_rating');
  if (!/^(10|[1-9])$/.test(nps)) bad.push('nps');
  if (HAS_MARKUP.test(suggestions) || HAS_LINK.test(suggestions)) bad.push('suggestions');
  if (bad.length) { logResult('invalid', { fields: bad }); return send(res, 400, { ok: false, error: 'Invalid fields', fields: bad }); }

  const secret = process.env.FEEDBACK_SECRET;
  if (!secret) { console.error('FEEDBACK_SECRET is not set'); return send(res, 500, { ok: false, error: 'Not configured' }); }

  const payload = {
    secret,
    submitted_at: istTimestamp(),
    name: sheetSafe(name),
    email: sheetSafe(email),
    mobile,
    package: pkg,
    package_detail: NEEDS_DETAIL.has(pkg) ? sheetSafe(detail) : '',
    overall_rating: rating,
    nps,
    suggestions: sheetSafe(suggestions),
  };

  try {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
    const r = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow', signal: ctrl.signal });
    clearTimeout(t);
    let data = null; try { data = await r.json(); } catch (_) {}
    if (r.ok && data && data.ok === true) { logResult('saved', { package: pkg, hasMobile: !!mobile, hasEmail: !!email }); return send(res, 200, { ok: true }); }
    if (data && data.error === 'duplicate') { logResult('duplicate', { field: data.field }); return send(res, 200, { ok: false, error: 'duplicate', field: data.field === 'email' ? 'email' : 'mobile' }); }
    console.error('Apps Script rejected feedback:', r.status, data && data.error);
    return send(res, 502, { ok: false, error: 'Could not save feedback' });
  } catch (err) {
    console.error('Apps Script request failed:', String(err));
    return send(res, 502, { ok: false, error: 'Could not save feedback' });
  }
};
