// Phone app that needs no laptop. Its address, updates and sign-ins are its own.
// Sign-ins are kept only in this phone's storage; the published files contain none.
(() => {
  const engine = window.__engine, VERSION = '3f0feaccfd';
  const $1 = (s) => document.querySelector(s);
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } };
  const icon = () => Boolean(window.navigator.standalone) || matchMedia('(display-mode: standalone)').matches;

  /* ----- Connection code: everything this phone needs, in one text ----- */
  const enc = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  const dec = (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  function myCode() {
    const s = read('dhSecrets');
    return 'DA1.' + enc([s.airtableToken, s.googleClientId, s.googleClientSecret, s.googleRefreshToken, read('dhStore').googleEmail || '', localStorage.getItem('teamSheet') || '', localStorage.getItem('teamBase') || '']);
  }
  function useCode(text) {
    const m = /DA1\.([\w-]+)/.exec(String(text).replace(/\s+/g, ''));
    let v; try { v = dec(m[1]); } catch { throw new Error('That is not a complete connection code. Copy it again.'); }
    if (!Array.isArray(v) || !v[0] || !v[3]) throw new Error('That connection code is not complete. Copy it again.');
    engine.load({ airtableToken: v[0], googleClientId: v[1], googleClientSecret: v[2], googleRefreshToken: v[3], googleEmail: v[4] });
    if (v[5]) localStorage.setItem('teamSheet', v[5]);
    if (v[6]) localStorage.setItem('teamBase', v[6]);
  }
  const saveSecrets = (part) => localStorage.setItem('dhSecrets', JSON.stringify({ ...read('dhSecrets'), ...part }));

  // Arrived from the QR code: take the code out of the address at once.
  let justConnected = false, startError = '';
  const hash = /[#&]c=([\w.-]+)/.exec(location.hash);
  if (hash) {
    history.replaceState(null, '', location.pathname);
    try { useCode(hash[1]); justConnected = true; } catch (e) { startError = e.message; }
  }

  /* ----- Google sign-in on the phone itself ----- */
  const REDIRECT = 'http://127.0.0.1:8765';
  const SCOPES = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly openid email';
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  // Prepared before the tap, because an iPhone only opens a page directly from a tap.
  // Kept in storage too: iPhone may reload the app while the Google page is in front.
  async function googleLink() {
    let g = read('soloGoogle');
    if (!g.verifier || Date.now() - g.at > 1800000) {
      g = { verifier: b64(crypto.getRandomValues(new Uint8Array(48))), state: b64(crypto.getRandomValues(new Uint8Array(16))), at: Date.now() };
      localStorage.setItem('soloGoogle', JSON.stringify(g));
    }
    const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(g.verifier)));
    return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: read('dhSecrets').googleClientId || '', redirect_uri: REDIRECT, response_type: 'code', scope: SCOPES, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent select_account', state: g.state })}`;
  }
  async function googleFinish(address) {
    const g = read('soloGoogle'), s = read('dhSecrets');
    let q; try { q = new URL(String(address).trim().replace(/^(127\.0\.0\.1|localhost)/, 'http://$1')).searchParams; } catch { throw new Error('Paste the whole address. It starts with 127.0.0.1 and has "code=" in it.'); }
    if (q.get('error')) throw new Error('Google sign-in was cancelled. Try again.');
    if (!q.get('code')) throw new Error('That address has no code in it. Copy the address of the page that did not open.');
    if (!g.state || q.get('state') !== g.state) throw new Error('That address is from an older try. Tap Open Google sign-in again.');
    const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: q.get('code'), client_id: s.googleClientId, client_secret: s.googleClientSecret, redirect_uri: REDIRECT, grant_type: 'authorization_code', code_verifier: g.verifier }) });
    const d = await res.json();
    if (!res.ok || !d.refresh_token) throw new Error(`Google said no: ${d.error_description || d.error || 'try again'}`);
    let email = ''; try { email = JSON.parse(atob(d.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || ''; } catch { /* optional */ }
    saveSecrets({ googleRefreshToken: d.refresh_token });
    localStorage.setItem('dhStore', JSON.stringify({ ...read('dhStore'), googleEmail: email }));
    localStorage.removeItem('soloGoogle');
  }

  /* ----- Phone setup screen ----- */
  function h(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v === true) n.setAttribute(k, ''); else if (v !== false && v != null) n.setAttribute(k, v); }
    n.append(...kids.filter((x) => x != null)); return n;
  }
  const field = (id, label, type = 'text', ph = '') => h('label', { class: 'solo-f' }, label, h('input', { id, type, placeholder: ph, autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false' }));
  function setup(why = '') {
    $1('#solo')?.remove();
    const ready = engine.ready(), s = read('dhSecrets'), note = h('p', { class: 'solo-note', id: 'solo-note', role: 'status' }, why);
    const say = (t, good) => { note.textContent = t; note.classList.toggle('good', Boolean(good)); note.scrollIntoView({ block: 'nearest' }); };
    const act = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (err) { say(err.message); } finally { b.disabled = false; } };
    const val = (id) => $1(`#${id}`).value.trim();
    const go = () => location.reload();
    const card = (title, ...kids) => h('section', { class: 'solo-card' }, h('h3', {}, title), ...kids);

    const copyCard = ready && !icon() ? card('Put it on your Home Screen',
      h('ol', {}, h('li', {}, 'Tap Copy connection below.'), h('li', {}, 'In Safari tap Share, then Add to Home Screen.'), h('li', {}, 'Open the new icon and paste.')),
      h('button', { class: 'btn primary', type: 'button', id: 'solo-copy', onclick: act(async () => { await copyText(myCode()); say('Copied. Now add the icon, open it and paste. Do not send this code to anyone.', true); }) }, 'Copy connection')) : null;
    const pasteCard = !ready ? card('Paste your connection',
      h('p', {}, 'Paste the connection you copied in Safari.'),
      field('solo-code', 'Connection code', 'password', 'DA1.…'),
      h('button', { class: 'btn primary', type: 'button', id: 'solo-use', onclick: act(async () => { useCode(val('solo-code')); go(); }) }, 'Connect')) : null;

    const link = h('a', { class: 'btn primary', id: 'solo-gopen', target: '_blank', rel: 'noopener' }, 'Open Google sign-in');
    const hasClient = Boolean(s.googleClientId && s.googleClientSecret);
    if (hasClient) googleLink().then((u) => { link.href = u; });
    const googleCard = hasClient ? card('Google sign-in',
      h('p', {}, ready ? 'Only needed if Google asks you to sign in again.' : 'Sign in to finish.'),
      h('ol', {}, h('li', {}, 'Tap Open Google sign-in, pick your account and allow access.'), h('li', {}, 'A page that cannot open appears. That is expected. Copy its address.'), h('li', {}, 'Come back here, paste it and tap Finish.')),
      link, field('solo-gaddr', 'Address of that page', 'text', '127.0.0.1:8765/?…'),
      h('button', { class: 'btn', type: 'button', id: 'solo-gdone', onclick: act(async () => { say('Checking with Google…', true); await googleFinish(val('solo-gaddr')); go(); }) }, 'Finish')) : null;

    const manual = h('details', { class: 'solo-card' }, h('summary', {}, ready ? 'Change the Airtable token or sheet' : 'Set up without a code'),
      field('solo-at', 'Airtable token', 'password', 'pat…'),
      field('solo-cid', 'Google Client ID', 'text', '….apps.googleusercontent.com'),
      field('solo-csec', 'Google Client secret', 'password', 'GOCSPX-…'),
      field('solo-sheet', 'Google Sheets link', 'text', 'https://docs.google.com/spreadsheets/…'),
      h('p', {}, 'Empty boxes stay as they are.'),
      h('button', { class: 'btn', type: 'button', id: 'solo-save', onclick: act(async () => {
        const part = {}; if (val('solo-at')) part.airtableToken = val('solo-at'); if (val('solo-cid')) part.googleClientId = val('solo-cid'); if (val('solo-csec')) part.googleClientSecret = val('solo-csec');
        if (val('solo-sheet')) { const m = /\/d\/([\w-]{20,})/.exec(val('solo-sheet')); if (!m) throw new Error('That is not a Google Sheets link.'); localStorage.setItem('teamSheet', m[1]); }
        saveSecrets(part);
        if (engine.ready()) return go();
        setup('Saved. Now sign in to Google.'); $1('#solo-note').classList.add('good'); return null;
      }) }, 'Save'));

    const erase = Object.keys(s).length ? h('button', { class: 'btn', type: 'button', id: 'solo-erase', onclick: (e) => {
      const b = e.currentTarget;
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to erase the sign-ins from this phone'; return; }
      ['dhSecrets', 'dhStore', 'dhHandoff', 'teamSheet', 'teamBase', 'soloGoogle'].forEach((k) => localStorage.removeItem(k)); go();
    } }, 'Erase sign-ins from this phone') : null;

    document.body.append(h('div', { id: 'solo', role: 'dialog', 'aria-label': 'Phone setup' }, h('div', { class: 'solo-in' },
      h('div', { class: 'solo-head' }, h('h2', {}, ready ? 'Phone setup' : 'Connect this phone'), ready ? h('button', { class: 'btn', type: 'button', id: 'solo-close', onclick: () => $1('#solo').remove() }, 'Close') : null),
      note, copyCard, pasteCard, googleCard, manual, erase, h('p', { class: 'solo-ver' }, `Version ${VERSION}`))));
  }

  /* ----- Things the phone does itself ----- */
  function copyText(text) {
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.className = 'solo-copybox';
    document.body.append(t); t.focus(); t.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy'); t.remove();
    if (!ok && navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true);
    return Promise.resolve(true);
  }
  function saveFile(text, name) {
    const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = name || 'export.csv';
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    return Promise.resolve(true);
  }
  const local = {
    'app.copy': (text) => copyText(String(text)), 'app.saveCsv': (text, name) => saveFile(String(text), name),
    'open.external': (url) => { if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener'); return Promise.resolve(true); },
    'app.flash': () => Promise.resolve(true), 'app.focus': () => Promise.resolve(true),
  };

  // First opening in a new month: both jobs move to that month's tab, once it is in the sheet.
  function newMonth(info) {
    const now = new Date(), stamp = `${now.getFullYear()}-${now.getMonth() + 1}`, name = now.toLocaleString('en-US', { month: 'long' }).toLowerCase();
    if (!info?.tabs || info.id !== localStorage.getItem('teamSheet') || localStorage.getItem('soloMonth') === stamp) return;
    if (!info.tabs.some((t) => t.title.trim().toLowerCase() === name)) return;
    localStorage.setItem('soloMonth', stamp);
    let moved = false;
    for (const k of ['job.j1', 'job.j2']) { const c = read(k); if (c.tab && c.tab.trim().toLowerCase() !== name) { delete c.tab; localStorage.setItem(k, JSON.stringify(c)); moved = true; } }
    if (moved) location.reload();
  }

  let asked = false;
  window.hub = {
    phone: true,
    onProgress: (cb) => engine.onProgress(cb),
    call: async (name, ...args) => {
      if (local[name]) return local[name](...args);
      if (!engine.ready() && name !== 'settings.status') throw new Error('Connect this phone first.');
      const fn = engine.handlers[name];
      if (!fn) throw new Error('This is not available on the phone.');
      try {
        const out = await fn(...args);
        if (name === 'sheets.open') newMonth(out);
        return out;
      } catch (e) {
        if (/sign-in expired/i.test(e.message) && !asked) { asked = true; setup('Google asks you to sign in again. Use Google sign-in below.'); }
        throw e;
      }
    },
  };

  /* ----- Updates: newest version at each opening, and when coming back to the app ----- */
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.storage?.persist?.().catch(() => {});
  let checked = Date.now();
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || Date.now() - checked < 600000) return;
    checked = Date.now();
    try {
      const v = (await (await fetch('version.txt', { cache: 'no-store' })).text()).trim();
      const busy = $1('#stack')?.classList.contains('running') || $1('#solo') || document.activeElement?.matches('input, textarea, select') || $1('.btn.busy');
      if (/^[\w.-]{6,40}$/.test(v) && v !== VERSION && !busy) location.reload();
    } catch { /* no internet */ }
  });

  document.addEventListener('DOMContentLoaded', () => {
    $1('#view-copy').append(h('button', { class: 'btn solo-open', type: 'button', id: 'solo-open', onclick: () => setup() }, 'Phone setup'));
    if (justConnected) { setup('Connected.'); $1('#solo-note').classList.add('good'); } else if (!engine.ready()) setup(startError);
  });
})();
