/* Maverick Expeditions — trip feedback page.
   DOM is built with safe methods only (no innerHTML); CSP + Trusted Types enforced. */
const $ = (id) => document.getElementById(id);
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

function clean(str, keepNewlines) {
  let s = String(str || '').normalize('NFKC');
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
  s = keepNewlines ? s.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '') : s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = keepNewlines ? s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  return s.trim();
}
const HAS_MARKUP = /[<>]|&#|&[a-z]+;|javascript:|data:|vbscript:|\bon\w+\s*=|\{\{|\$\{|<\/?script/i;
const HAS_LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|in|io|xyz|ru|cn|top|info|biz|link|click|app|me)\b|bit\.ly|t\.me\/|wa\.me\/)/i;
const NAME_OK = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,59}$/u;
// Any provider or company domain, incl. .co.in / .ac.in, subdomains and Indian-script domains (.भारत)
const EMAIL_OK = /^[A-Za-z0-9._%+-]{1,64}@(?=.{4,253}$)(?:[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.)+(?:\p{L}[\p{L}\p{M}]{1,23}|xn--[a-z0-9-]{1,59})$/iu;

/* =====================================================================
   TRIP FEEDBACK PAGE (/feedback) → /api/feedback → Maverick's Google Apps Script
   Same field names as the survey at expedition-feedback-survey.vercel.app/tourism
   ===================================================================== */
(() => {
  // Same-origin relay (api/feedback.js) adds the secret server-side and forwards to Maverick's Google Apps Script.
  const FEEDBACK_ENDPOINT = '/api/feedback';
  const SURVEY_URL = 'https://expedition-feedback-survey.vercel.app/tourism';
  const form = $('fbForm'); if (!form) return;


  const PACKAGES = ['Islands & International', 'Student Tours', 'Family & Honeymoon', 'Pilgrimage Circuits', 'Industrial Visits', 'Corporate Offsites', 'Other'];
  const DETAIL_Q = { 'Student Tours': 'Which school or college?', 'Industrial Visits': 'Which company / industry?', 'Corporate Offsites': 'Which company?', 'Other': 'Please specify' };
  const RATINGS = ['Poor', 'Fair', 'Good', 'Very Good', 'Excellent'];

  // 1–10 recommendation buttons (built safely with the DOM)
  const npsBox = $('fbNps');
  for (let n = 1; n <= 10; n++) {
    const input = h('input', { class: 'peer sr-only', type: 'radio', name: 'nps', value: String(n), 'aria-label': `${n} out of 10` });
    const face = h('span', { class: 'peer-checked:border-accent peer-checked:bg-accent peer-checked:text-ink peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-accent', text: String(n) });
    npsBox.append(h('label', { class: 'fbpill fbnps' }, input, face));
  }

  // Follow-up question for some packages
  const pkg = $('fbPackage'), detailWrap = $('fbDetailWrap'), detail = $('fbDetail');
  pkg.addEventListener('change', () => {
    const q = DETAIL_Q[pkg.value];
    detailWrap.hidden = !q; detail.required = !!q;
    if (q) $('fbDetailLabel').textContent = q; else detail.value = '';
  });
  $('fbMobile').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/[^\d\s]/g, '').slice(0, 14); });

  const loaded = Date.now();
  const RL = 'mvx_fb_times';
  function limited() {
    let t = []; try { t = JSON.parse(sessionStorage.getItem(RL) || '[]').filter(x => typeof x === 'number'); } catch (_) {}
    const now = Date.now(); t = t.filter(x => now - x < 60 * 60 * 1000);
    if (t.length && now - t[t.length - 1] < 60 * 1000) return 'Thanks — we already have your feedback. Please wait a minute before sending again.';
    if (t.length >= 3) return 'You have sent feedback several times already. Thank you!';
    return '';
  }
  function remember() { let t = []; try { t = JSON.parse(sessionStorage.getItem(RL) || '[]'); } catch (_) {} t.push(Date.now()); try { sessionStorage.setItem(RL, JSON.stringify(t)); } catch (_) {} }

  const err = (id, msg) => { const el = $(id + 'Err'); if (el) el.textContent = msg || ''; const inp = $(id); if (inp && inp.setAttribute) inp.setAttribute('aria-invalid', msg ? 'true' : 'false'); return !msg; };
  const done = $('fbDone'), btn = $('fbSend');
  const show = (kind, parts, home) => {
    done.className = 'fbdone sm:col-span-2 ' + kind;
    done.replaceChildren(...parts, ...(home ? [' ', h('a', { href: '/', class: 'font-bold underline', text: 'Back to home' })] : []));
    done.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // Bots fill hidden fields instantly. Real people never see this box; if a phone's autofill
    // filled it, ignore that. Anything else is still sent, and the server logs and drops it.
    const hp = $('fbWebsite'); let hpVal = hp.value;
    for (const sel of [':autofill', ':-webkit-autofill']) { try { if (hp.matches(sel)) hpVal = ''; } catch (_) {} }
    if (Date.now() - loaded < 2000) { show('bad', ['Please check your answers, then press Submit again.']); return; }

    const name = clean($('fbName').value), mobileRaw = clean($('fbMobile').value), mobile = mobileRaw.replace(/\s/g, '');
    const email = clean($('fbEmail').value).slice(0, 254);
    const pk = pkg.value, det = clean(detail.value), sug = clean($('fbSuggest').value, true);
    const rating = (form.querySelector('input[name="overall_rating"]:checked') || {}).value || '';
    const nps = (form.querySelector('input[name="nps"]:checked') || {}).value || '';
    const bad = [];

    if (name.length < 2) { err('fbName', 'Please enter your name.'); bad.push('fbName'); }
    else if (HAS_MARKUP.test(name) || HAS_LINK.test(name) || !NAME_OK.test(name)) { err('fbName', 'Please use letters only.'); bad.push('fbName'); }
    else err('fbName');
    if (mobile && !/^\d{10}$/.test(mobile)) { err('fbMobile', 'The mobile number must be exactly 10 digits.'); bad.push('fbMobile'); } else err('fbMobile');
    if (email && (!EMAIL_OK.test(email) || HAS_MARKUP.test(email))) { err('fbEmail', 'Please enter a valid email address, like name@company.com.'); bad.push('fbEmail'); } else err('fbEmail');
    if (!email && !mobile) { err('fbMobile', 'Please enter your mobile number or email.'); err('fbEmail', 'Please enter your mobile number or email.'); bad.push('fbMobile'); }
    if (!PACKAGES.includes(pk)) { err('fbPackage', 'Please choose the package you travelled with.'); bad.push('fbPackage'); } else err('fbPackage');
    if (DETAIL_Q[pk]) {
      if (det.length < 2) { err('fbDetail', 'Please fill this in.'); bad.push('fbDetail'); }
      else if (HAS_MARKUP.test(det) || HAS_LINK.test(det)) { err('fbDetail', 'Please remove links or symbols like < and >.'); bad.push('fbDetail'); }
      else err('fbDetail');
    } else err('fbDetail');
    if (!RATINGS.includes(rating)) { $('fbRatingErr').textContent = 'Please choose a rating.'; bad.push('fbRating'); } else $('fbRatingErr').textContent = '';
    if (!/^(10|[1-9])$/.test(nps)) { $('fbNpsErr').textContent = 'Please choose a number from 1 to 10.'; bad.push('fbNps'); } else $('fbNpsErr').textContent = '';
    if (sug.length > 600) { err('fbSuggest', 'Please keep this under 600 characters.'); bad.push('fbSuggest'); }
    else if (HAS_MARKUP.test(sug)) { err('fbSuggest', 'Please remove code or symbols like < and >.'); bad.push('fbSuggest'); }
    else if (HAS_LINK.test(sug)) { err('fbSuggest', 'Please don’t include website links.'); bad.push('fbSuggest'); }
    else err('fbSuggest');

    if (bad.length) { const first = $(bad[0]); if (first) (first.querySelector ? (first.querySelector('input') || first) : first).focus(); return; }
    const lim = limited(); if (lim) { show('ok', [lim]); return; }

    const payload = { name, email, mobile, package: pk, package_detail: DETAIL_Q[pk] ? det : '', overall_rating: rating, nps, suggestions: sug, source: 'website-feedback-page', page: location.hostname || 'website', website: hpVal };
    btn.disabled = true; btn.textContent = 'Submitting…';
    try {
      const res = await fetch(FEEDBACK_ENDPOINT, { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin' });
      let data = null; try { data = await res.json(); } catch (_) {}
      if (res.ok && data && data.error === 'duplicate') {
        const what = data.field === 'email' ? 'this email address' : 'this mobile number';
        show('ok', [h('b', { text: 'Thank you!' }), ` We already have your feedback from ${what}. To add anything, message us on `, h('a', { href: 'https://wa.me/918110849375', target: '_blank', rel: 'noopener noreferrer', class: 'font-bold underline', text: 'WhatsApp' }), '.'], true);
        return;
      }
      if (!res.ok || !data || data.ok !== true) throw new Error((data && typeof data.error === 'string' ? data.error : '').slice(0, 140) || 'not-ok');
      remember();
      show('ok', [h('b', { text: `Thank you, ${name.split(' ')[0]}!` }), ' Your feedback has been received — it helps us plan the next itinerary.'], true);
      form.reset(); detailWrap.hidden = true;
    } catch (ex) {
      console.warn('Feedback not sent:', ex && ex.message);
      const link = h('a', { href: SURVEY_URL, target: '_blank', rel: 'noopener noreferrer', class: 'font-bold underline', text: 'online survey' });
      show('bad', ['We couldn’t send your feedback just now. Please try again in a moment, or use our ', link, '.']);
    } finally { btn.disabled = false; btn.textContent = 'Submit feedback'; }
  });
})();
