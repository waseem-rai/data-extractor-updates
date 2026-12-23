/* Data Hub — page logic. All API calls go through window.hub.call (main process). */
const $ = (sel) => document.querySelector(sel);
const call = (name, ...args) => window.hub.call(name, ...args);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c != null) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), isErr ? 6000 : 2500);
}
const fail = (err) => toast(err.message || String(err), true);

function setOptions(select, items, placeholder) {
  select.replaceChildren(el('option', { value: '' }, placeholder), ...items.map((i) => el('option', { value: i.value }, i.label)));
}

/* ---------- navigation ---------- */
const loaded = {};
let keysChanged = false;
function showView(name) {
  // After a key is saved, reload once so every screen starts fresh with it.
  if (keysChanged && name !== 'settings') {
    sessionStorage.setItem('startView', name);
    location.reload();
    return;
  }
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (!loaded[name]) {
    loaded[name] = true;
    ({ copy: initCopy, spotlights: initJob3, airtable: initAirtable, sheets: initSheets, settings: refreshSettings, team: initTeam, revisions: rvWire })[name]?.();
  }
  if (name === 'revisions') rvOpen();
}
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (a) { e.preventDefault(); call('open.external', a.href); }
});

/* ---------- inline cell editor (shared) ---------- */
// kind: text | long | number | date | select. onSave(newValue) returns a promise.
function editCell(td, kind, value, choices, onSave) {
  if (td.querySelector('.edit')) return;
  const cell = td.querySelector('.cell');
  let editor;
  if (kind === 'select') {
    editor = el('select', { class: 'edit' }, el('option', { value: '' }, '—'), ...(choices || []).map((c) => el('option', { value: c }, c)));
    editor.value = value ?? '';
  } else if (kind === 'long') {
    editor = el('textarea', { class: 'edit', rows: 4 });
    editor.value = value ?? '';
  } else {
    editor = el('input', { class: 'edit', type: kind === 'date' ? 'date' : 'text' });
    editor.value = value ?? '';
  }
  cell.style.display = 'none';
  td.append(editor);
  editor.focus();
  if (editor.select && kind !== 'select') editor.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const newVal = editor.value;
    editor.remove();
    cell.style.display = '';
    if (!save || newVal === String(value ?? '')) return;
    td.classList.add('saving');
    try {
      await onSave(newVal);
      td.classList.remove('saving');
      td.classList.add('saved');
      setTimeout(() => td.classList.remove('saved'), 900);
    } catch (err) {
      td.classList.remove('saving');
      fail(err);
    }
  };
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') finish(false);
    if (e.key === 'Enter' && !(kind === 'long' && e.shiftKey)) { e.preventDefault(); finish(true); }
  });
  editor.addEventListener('blur', () => finish(true));
  if (kind === 'select') editor.addEventListener('change', () => editor.blur());
}

/* ---------- Airtable ---------- */
const at = { bases: [], tables: [], table: null, records: [], baseId: '', tableId: '' };
const AT_EDITABLE = {
  singleLineText: 'text', email: 'text', url: 'text', phoneNumber: 'text', dateTime: 'text',
  multilineText: 'long', richText: 'long',
  number: 'number', currency: 'number', percent: 'number', rating: 'number', duration: 'number',
  date: 'date', singleSelect: 'select', multipleSelects: 'text', checkbox: 'checkbox',
};

function atDisplay(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(atDisplay).join(', ');
  if (typeof v === 'object') return v.name || v.filename || v.email || v.label || v.text || JSON.stringify(v);
  return String(v);
}

// The "Master Interface → Video Editing" page: these columns, Production Status = Video Edit, grouped by Pub Date.
const VE_COLUMNS = [
  ['Show'], ['Vid Code'], ['Content Doc Link'], ['Final Video Link'], ['Production Status'],
  ['Editor Assigned'], ['Manager Assignee'], ['Creative Director'], ['Pub Date'], ['Spotlights Link', 'Spotlight Link', 'Spotlight Links'],
];
const VE_STATUS = 'Video Edit';
const lc = (s) => String(s || '').trim().toLowerCase();

async function initAirtable() {
  if (!at.wired) wireAirtable();
  await atLoadVideoEditing();
}

function wireAirtable() {
  at.wired = true;
  $('#at-search').addEventListener('input', atRender);
  $('#at-editor').addEventListener('change', atRender);
  $('#at-manager').addEventListener('change', atRender);
  $('#at-range').addEventListener('change', atRender);
  $('#at-refresh').addEventListener('click', atLoadVideoEditing);
}

// Finds the Snapchat base and the table that holds Vid Code + Production Status.
async function atLocate() {
  if (at.table) return;
  const bases = await call('airtable.bases');
  const base = bases.find((b) => b.id === (localStorage.getItem('teamBase') || '')) || bases.find((b) => /snapchat/i.test(b.name)) || bases[0];
  if (!base) throw new Error('No Airtable base found. Check the token in Settings.');
  const tables = await call('airtable.tables', base.id);
  const has = (t, n) => t.fields.some((f) => lc(f.name) === lc(n));
  const table = tables.find((t) => /^videos?$/i.test(t.name) && has(t, 'Vid Code'))
    || tables.find((t) => has(t, 'Vid Code') && has(t, 'Production Status'));
  if (!table) throw new Error(`No table with "Vid Code" and "Production Status" in ${base.name}.`);
  at.baseId = base.id;
  at.tableId = table.id;
  at.table = table;
  at.fields = VE_COLUMNS.map((names) => table.fields.find((f) => names.some((n) => lc(f.name) === lc(n)))).filter(Boolean);
  $('#at-sub').textContent = `${base.name} · ${table.name} — videos in ${VE_STATUS}, grouped by Pub Date, same as the Airtable interface.`;
}

async function atLoadVideoEditing() {
  $('#at-grid').replaceChildren(el('div', { class: 'empty' }, 'Loading…'));
  try {
    await atLocate();
    // "Default" sort in the interface = the table's main (first) view order, so ask for that view.
    const { records } = await call('airtable.records', at.baseId, at.tableId, 5000, {
      view: at.table.views?.[0]?.id,
      fields: at.fields.map((f) => f.name),
      formula: `TRIM({Production Status}&'') = '${VE_STATUS}'`,
      asText: true,
    });
    at.records = records;
    const names = (col) => [...new Set(records.map((r) => atDisplay(r.fields[col]).trim()).filter(Boolean))].sort();
    const keep = (sel) => sel.value;
    const ed = keep($('#at-editor')), mg = keep($('#at-manager'));
    setOptions($('#at-editor'), names('Editor Assigned').map((n) => ({ value: n, label: n })), 'All editors');
    setOptions($('#at-manager'), names('Manager Assignee').map((n) => ({ value: n, label: n })), 'All managers');
    $('#at-editor').value = ed; $('#at-manager').value = mg;
    atRender();
  } catch (err) {
    $('#at-grid').replaceChildren(el('div', { class: 'empty' }, err.message));
  }
}

const atWhen = (s) => { const t = new Date(s).getTime(); return Number.isNaN(t) ? Infinity : t; };
const atPretty = (s) => { const d = new Date(s); return Number.isNaN(d.getTime()) || !s ? (s || 'No Pub Date') : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }); };

function atRender() {
  if (!at.table) return;
  const fields = at.fields;
  const q = $('#at-search').value.trim().toLowerCase();
  const ed = $('#at-editor').value, mg = $('#at-manager').value;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const upcoming = $('#at-range').value !== 'all';
  const rows = at.records.filter((r) =>
    (!upcoming || atWhen(atDisplay(r.fields['Pub Date'])) >= today.getTime())
    &&
    (!q || fields.some((f) => atDisplay(r.fields[f.name]).toLowerCase().includes(q)))
    && (!ed || atDisplay(r.fields['Editor Assigned']).trim() === ed)
    && (!mg || atDisplay(r.fields['Manager Assignee']).trim() === mg));
  $('#at-count').textContent = `${rows.length} video${rows.length === 1 ? '' : 's'}`;

  // Group by Pub Date (oldest first), Airtable's own order inside each group — like the interface.
  const groups = new Map();
  for (const r of rows) {
    const k = atDisplay(r.fields['Pub Date']).trim();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const ordered = [...groups.entries()].sort((a, b) => atWhen(a[0]) - atWhen(b[0]));

  const head = el('tr', {}, el('th', { class: 'rownum' }, '#'),
    fields.map((f) => el('th', {}, f.name, el('span', { class: 'type' }, AT_EDITABLE[f.type] ? '' : '🔒'))));
  let n = 0;
  const body = [];
  for (const [date, recs] of ordered) {
    body.push(el('tr', { class: 'group-row' }, el('td', { colspan: fields.length + 1 },
      el('span', { class: 'group-label' }, 'PUB DATE'), el('strong', {}, atPretty(date)), el('span', { class: 'group-count' }, recs.length))));
    // No re-sorting: the interface's sort is "Default", i.e. Airtable's own order.
    for (const rec of recs) body.push(el('tr', {}, el('td', { class: 'rownum' }, ++n), fields.map((f) => atCell(rec, f))));
  }

  $('#at-grid').replaceChildren(rows.length
    ? el('table', { class: 'grid' }, el('thead', {}, head), el('tbody', {}, body))
    : el('div', { class: 'empty' }, at.records.length ? 'No videos match.' : `No videos in ${VE_STATUS} right now.`));
}

function atCell(rec, f) {
  // Rows come as display text; only plain text/link fields are safe to edit here.
  const kind = ['url', 'singleLineText', 'multilineText', 'email'].includes(f.type) ? AT_EDITABLE[f.type] : (f.type === 'checkbox' ? 'checkbox' : null);
  let value = rec.fields[f.name];
  if (f.type === 'date' || f.type === 'dateTime') value = value ? atPretty(value) : '';
  if (f.type === 'url' && value) {
    return el('td', { class: 'link-cell' }, el('div', { class: 'cell' },
      el('a', { href: '#', onclick: (e) => { e.preventDefault(); call('open.external', value); } }, value)),
      el('button', { class: 'btn small', title: 'Edit link', onclick: (e) => { e.stopPropagation(); editCell(e.target.closest('td'), 'text', value, null, (raw) => atSave(rec, f, raw.trim() || null)); } }, '✎'));
  }
  if (kind === 'checkbox') {
    const box = el('input', { type: 'checkbox' });
    box.checked = Boolean(value);
    const td = el('td', {}, box);
    box.addEventListener('change', async () => {
      try { await atSave(rec, f, box.checked); } catch (err) { box.checked = !box.checked; fail(err); }
    });
    return td;
  }
  // Pills like the interface: Show, Production Status, and the people columns.
  const text = atDisplay(value);
  const pill = !text ? null
    : f.name === 'Show' ? 'pill-show'
    : f.name === 'Production Status' ? 'pill-status'
    : /^(Editor Assigned|Manager Assignee)$/.test(f.name) ? 'pill-person' : null;
  const td = el('td', { class: kind ? '' : 'ro' }, el('div', { class: 'cell' }, pill ? el('span', { class: `pill ${pill}` }, text) : text));
  if (kind) {
    td.addEventListener('click', () => editCell(td, kind, atDisplay(value), f.choices, async (raw) => {
      let v = raw;
      if (kind === 'number') v = raw.trim() === '' ? null : Number(raw.replace(/[, %$]/g, ''));
      if (kind === 'number' && Number.isNaN(v)) throw new Error('Please enter a number.');
      if (f.type === 'multipleSelects') v = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (v === '') v = null;
      await atSave(rec, f, v);
    }));
  }
  return td;
}

async function atSave(rec, f, value) {
  await call('airtable.update', at.baseId, at.tableId, rec.id, { [f.name]: value });
  rec.fields[f.name] = value ?? '';
  atRender();
  toast(`Saved ${f.name}.`);
}

async function atAddRow() {
  try {
    const rec = await call('airtable.create', at.baseId, at.tableId, {});
    at.records.push(rec);
    $('#at-search').value = '';
    atRender();
    $('#at-grid').scrollTop = $('#at-grid').scrollHeight;
    toast('Row added. Click a cell to fill it in.');
  } catch (err) { fail(err); }
}

async function atDelete(rec) {
  const name = atDisplay(rec.fields[at.table.fields.find((f) => f.id === at.table.primaryFieldId)?.name]) || 'this row';
  if (!confirm(`Delete "${name}" from Airtable? It goes to the base's trash for 7 days.`)) return;
  try {
    await call('airtable.delete', at.baseId, at.tableId, rec.id);
    at.records = at.records.filter((r) => r !== rec);
    atRender();
    toast('Row deleted.');
  } catch (err) { fail(err); }
}

/* ---------- Revisions: Master Interface → Video Revision ---------- */
// Checked every minute. A revision you haven't looked at yet makes the red light blink;
// opening this tab marks them all as seen.
const RV_STATUS = 'Video Revision';
const RV_COLUMNS = [['Vid Code'], ['Show'], ['Final Video Link'], ['Manager Assignee'], ['Editor Assigned'], ['Production Status'], ['Pub Date']];
const RV_EVERY = 60 * 1000;
// Side panel shows only these (Airtable's "Core Information" on the record page).
const RV_CORE = [['Show'], ['Master Status'], ['Deadline'], ['Publist Date', 'Publish Date', 'Pub Date'], ['Video Duration'], ['Creative Director'], ['Title'], ['Tiles']];
const rv = { records: [], fields: [], fresh: new Set(), timer: 0, busy: false, wired: false,
  comments: new Map(), cmError: '', full: new Map(), openId: '', shown: [] };
const rvSeen = {
  get() { try { return new Set(JSON.parse(localStorage.getItem('rv.seen')) || []); } catch { return new Set(); } },
  set(ids) { localStorage.setItem('rv.seen', JSON.stringify([...ids])); },
};
const rvActive = () => $('#view-revisions').classList.contains('active');

async function rvFetch() {
  await atLocate();
  rv.fields = RV_COLUMNS.map((names) => at.table.fields.find((f) => names.some((n) => lc(f.name) === lc(n)))).filter(Boolean);
  const { records } = await call('airtable.records', at.baseId, at.tableId, 5000, {
    view: at.table.views?.[0]?.id,
    fields: rv.fields.map((f) => f.name),
    formula: `TRIM({Production Status}&'') = '${RV_STATUS}'`,
    asText: true,
  });
  return records;
}

async function rvCheck() {
  if (rv.busy) return;
  rv.busy = true;
  try {
    const records = await rvFetch();
    const seen = rvSeen.get();
    const ids = new Set(records.map((r) => r.id));
    // Forget videos that left Video Revision, so a second revision of the same video counts as new.
    for (const id of [...seen]) if (!ids.has(id)) seen.delete(id);
    const unseen = records.filter((r) => !seen.has(r.id));
    const before = new Set(rv.records.map((r) => r.id));
    const arrived = unseen.filter((r) => !before.has(r.id));
    rv.records = records;
    if (rvActive() && document.hasFocus()) {
      unseen.forEach((r) => { seen.add(r.id); rv.fresh.add(r.id); });
      if (arrived.length && rv.checkedOnce) {
        bellHold = true; setTimeout(() => { bellHold = false; }, 10000);
        bellSay(arrived.length === 1 ? 'New revision' : 'New revisions', rvText(arrived));
        bellRing();
      }
    } else if (arrived.length && rv.checkedOnce) {
      rvNotify(arrived);
    } else if (arrived.length) {
      bellSay(`${arrived.length} revision${arrived.length === 1 ? '' : 's'} to look at`, 'Click to open Revisions'); // came in while the app was closed
      bellRing();
    }
    rvSeen.set(seen);
    rv.checkedOnce = true;
    rvLight(records.length, records.some((r) => !seen.has(r.id)));
    $('#rv-checked').textContent = `Checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    if (rvActive()) { rvRender(); rvLoadComments(); }
  } catch (err) {
    if (rvActive()) $('#rv-grid').replaceChildren(el('div', { class: 'empty' }, err.message));
  } finally { rv.busy = false; }
}

function rvLight(count, blink) {
  bellShow(count, blink);
  $('#rv-dot').classList.toggle('blink', blink);
  $('#rv-count').textContent = count ? String(count) : '';
  $('#nav-rev').title = blink ? 'New revision — open to see it' : `${count} video${count === 1 ? '' : 's'} in Video Revision`;
}

// The bell (always top right, on every tab) shows how many videos are in Video Revision.
// It rings only when a new one comes in, until it is opened.
let bellTimer = 0;
function bellShow(count, ring) {
  const bell = $('#bell'), text = `${count || 'No'} video${count === 1 ? '' : 's'} in Video Revision`;
  const more = count > (Number($('#bell-n').textContent) || 0);
  bell.title = text;
  bell.setAttribute('aria-label', ring ? `New revision. ${text}` : text);
  $('#bell-n').textContent = count || '';
  bell.classList.toggle('ring', Boolean(count && ring));
  if (ring && more) { bell.classList.remove('pop'); void bell.offsetWidth; bell.classList.add('pop'); }
  if (!ring && !bellHold) bellHush();
}
let bellHold = false; // a new one came in while Revisions is on screen: let it ring out once
function bellSay(title, text) {
  const pop = $('#bell-pop');
  $('#bell-title').textContent = title;
  $('#bell-text').textContent = text;
  pop.hidden = true; void pop.offsetWidth; pop.hidden = false; // plays the pop again
  clearTimeout(bellTimer);
  bellTimer = setTimeout(bellHush, 10000);
}
function bellHush() { clearTimeout(bellTimer); bellQuiet(); $('#bell-pop').hidden = true; }

// The sound of a small brass bell, made here (no sound file): each strike is a set of tones that a
// real bell gives off, the high ones fading first. Strikes follow the swing on screen (.bell.ring).
const BELL_TONES = [[0.5, 0.16, 2.6], [1, 0.34, 2.1], [1.19, 0.2, 1.6], [1.5, 0.12, 1.2], [2, 0.26, 1.3], [2.52, 0.12, 0.8], [3.01, 0.12, 0.6], [4.17, 0.08, 0.35], [5.43, 0.05, 0.2]]; // [pitch, loudness, seconds]
const BELL_SWINGS = [0.13, 0.32, 0.51, 0.7, 0.9, 1.09]; // seconds into each swing of the bell
const BELL_ROUND = 3.2, BELL_ROUNDS = 3;
let bellAudio = null, bellOut = null;
function bellStrikes(ctx, out, start) {
  for (let round = 0; round < BELL_ROUNDS; round++) BELL_SWINGS.forEach((s, i) => {
    const at = start + round * BELL_ROUND + s, hit = (i % 2 ? 0.8 : 1) * (1 - i * 0.09); // the swing dies down
    for (const [pitch, loud, secs] of BELL_TONES) {
      const osc = ctx.createOscillator(), vol = ctx.createGain();
      osc.frequency.value = 1046 * pitch * (i % 2 ? 1.003 : 1); // each side of the bell differs slightly
      vol.gain.setValueAtTime(0, at);
      vol.gain.linearRampToValueAtTime(loud * hit, at + 0.003);
      vol.gain.exponentialRampToValueAtTime(0.0001, at + secs);
      osc.connect(vol).connect(out);
      osc.start(at); osc.stop(at + secs + 0.02);
    }
  });
}
function bellRing() {
  try {
    bellQuiet();
    bellAudio = bellAudio || new AudioContext();
    if (bellAudio.state !== 'running') bellAudio.resume().catch(() => {});
    bellOut = bellAudio.createGain();
    bellOut.gain.value = 0.32;
    const limit = bellAudio.createDynamicsCompressor(); // strikes overlap: keeps the sound clean
    bellOut.connect(limit).connect(bellAudio.destination);
    bellStrikes(bellAudio, bellOut, bellAudio.currentTime + 0.3); // the swing starts after 0.3 s
  } catch { /* no sound device */ }
}
function bellQuiet() {
  if (!bellOut) return;
  bellOut.gain.setTargetAtTime(0, bellAudio.currentTime, 0.05);
  const old = bellOut; bellOut = null;
  setTimeout(() => old.disconnect(), 400);
}
// An iPhone allows sound only after the first tap on the page.
document.addEventListener('pointerdown', () => { try { bellAudio = bellAudio || new AudioContext(); bellAudio.resume().catch(() => {}); } catch { /* no sound */ } }, { once: true });
['#bell', '#bell-pop'].forEach((x) => $(x).addEventListener('click', () => { bellHold = false; bellHush(); showView('revisions'); }));

function rvText(arrived) {
  const first = arrived[0].fields;
  return arrived.length === 1
    ? `${atDisplay(first['Vid Code'])} · ${atDisplay(first['Show'])} — ${atDisplay(first['Editor Assigned']) || 'no editor'}`
    : `${arrived.length} new videos in Video Revision`;
}
function rvNotify(arrived) {
  const body = rvText(arrived);
  bellRing();
  bellSay(arrived.length === 1 ? 'New revision' : 'New revisions', body);
  try {
    const n = new Notification('New revision', { body, silent: true });
    n.onclick = () => { call('app.focus'); showView('revisions'); };
  } catch { /* notifications off */ }
  call('app.flash').catch(() => {});
}

function rvStartWatching() {
  if (rv.timer) return;
  rvCheck();
  rv.timer = setInterval(rvCheck, RV_EVERY);
  // Back in the app on the Revisions tab: what's on screen now counts as seen.
  window.addEventListener('focus', () => { if (rvActive()) rvMarkSeen(); });
}

function rvMarkSeen() {
  const seen = rvSeen.get();
  rv.records.forEach((r) => { if (!seen.has(r.id)) { seen.add(r.id); rv.fresh.add(r.id); } });
  rvSeen.set(seen);
  rvLight(rv.records.length, false);
}

function rvWire() {
  if (rv.wired) return;
  rv.wired = true;
  $('#rv-search').addEventListener('input', rvRender);
  $('#rv-editor').addEventListener('change', rvRender);
  $('#rv-refresh').addEventListener('click', async () => { rv.full.clear(); $('#rv-grid').replaceChildren(el('div', { class: 'empty' }, 'Loading…')); await rvCheck(); rvRender(); });
  $('#rv-close').addEventListener('click', rvClose);
  $('#rv-prev').addEventListener('click', () => rvStep(-1));
  $('#rv-next').addEventListener('click', () => rvStep(1));
  $('#rv-open-at').addEventListener('click', () => { if (rv.openId) call('open.external', `https://airtable.com/${at.baseId}/${at.tableId}/${rv.openId}`); });
  // Click anywhere outside the panel closes it (clicking another video row opens that one instead).
  document.addEventListener('mousedown', (e) => {
    if ($('#rv-panel').hidden) return;
    if (e.target.closest('#rv-panel') || e.target.closest('#rv-grid tbody tr')) return;
    rvClose();
  });
  document.addEventListener('keydown', (e) => {
    if ($('#rv-panel').hidden || !rvActive()) return;
    if (e.key === 'Escape') rvClose();
    if (e.key === 'ArrowUp' && !e.target.closest('input,select,textarea')) { e.preventDefault(); rvStep(-1); }
    if (e.key === 'ArrowDown' && !e.target.closest('input,select,textarea')) { e.preventDefault(); rvStep(1); }
  });
}

// Comments for every video in revision (one small request each), so each row shows its count.
let rvCmRun = 0;
async function rvLoadComments() {
  const run = ++rvCmRun;
  for (const r of [...rv.records]) {
    if (run !== rvCmRun) return; // a newer load started
    try {
      rv.comments.set(r.id, await call('airtable.comments', at.baseId, at.tableId, r.id));
      rv.cmError = '';
    } catch (err) { rv.cmError = err.message; break; }
  }
  if (run !== rvCmRun || !rvActive()) return;
  rvRender();
  if (rv.openId) rvShow(rv.openId, true);
}

const CM_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" stroke-linejoin="round"/></svg>';
function cmBubble(id) {
  const list = rv.comments.get(id);
  const b = el('span', { class: `cm-bubble${list && list.length ? ' has' : ''}`, title: list ? `${list.length} comment${list.length === 1 ? '' : 's'}` : '' });
  b.innerHTML = CM_ICON;
  if (list && list.length) b.append(String(list.length));
  return b;
}

const timeAgo = (iso) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
// Text with web links made clickable.
function linkify(text) {
  return String(text || '').split(/(https?:\/\/[^\s]+)/g).map((part, i) => (i % 2 ? el('a', { href: part }, part) : part));
}

function rvClose() {
  rv.openId = '';
  $('#rv-panel').hidden = true;
  document.querySelectorAll('#rv-grid tr.open').forEach((tr) => tr.classList.remove('open'));
}
function rvStep(dir) {
  const i = rv.shown.findIndex((r) => r.id === rv.openId);
  const next = rv.shown[i + dir];
  if (next) rvShow(next.id);
}

// Side panel: the video's details and its comments, like opening a record in Airtable.
async function rvShow(id, quiet) {
  const rec = rv.records.find((r) => r.id === id);
  if (!rec) return rvClose();
  rv.openId = id;
  $('#rv-panel').hidden = false;
  document.querySelectorAll('#rv-grid tbody tr').forEach((tr) => tr.classList.toggle('open', tr.dataset.id === id));
  const fill = () => {
    if (rv.openId !== id) return;
    const src = rv.full.get(id) || rec.fields;
    // Only the "Core Information" fields, like the Airtable record page.
    const info = RV_CORE.map((names) => names.map((n) => at.table.fields.find((f) => lc(f.name) === lc(n))).find(Boolean)).filter(Boolean).flatMap((f) => {
      const raw = src[f.name];
      const v = (f.type === 'date' || f.type === 'dateTime') && raw ? atPretty(raw) : atDisplay(raw);
      const body = !String(v).trim() ? el('span', { class: 'muted' }, '—')
        : /^show$/i.test(f.name) ? el('span', { class: 'pill pill-show' }, v)
        : /master\s*status/i.test(f.name) ? el('span', { class: 'pill pill-master' }, v)
        : linkify(v);
      return [el('dt', {}, f.name), el('dd', {}, body)];
    });
    const list = rv.comments.get(id);
    const comments = list
      ? (list.length
        ? el('div', { class: 'cm-list' }, list.map((c) => el('div', { class: 'cm' },
          el('div', { class: 'cm-av' }, (c.author[0] || '?').toUpperCase()),
          el('div', {}, el('div', { class: 'cm-head' }, el('b', {}, c.author), 'commented', el('span', { class: 'when', title: new Date(c.createdTime).toLocaleString() }, timeAgo(c.createdTime))),
            el('div', { class: 'cm-text' }, linkify(c.text))))))
        : el('p', { class: 'muted small' }, 'No comments yet.'))
      : el('p', { class: 'muted small' }, rv.cmError || 'Loading comments…');
    $('#rv-panel-body').replaceChildren(
      el('h2', {}, atDisplay(rec.fields['Vid Code']) || 'Video'),
      el('h3', {}, 'Core Information'),
      el('dl', { class: 'rv-info' }, info),
      el('h3', {}, `Comments${list ? ` (${list.length})` : ''}`),
      comments);
  };
  fill();
  if (quiet) return;
  // Every filled-in field of the video, and fresh comments.
  const jobs = [];
  if (!rv.full.has(id)) {
    jobs.push(call('airtable.records', at.baseId, at.tableId, 1, { formula: `RECORD_ID()='${id}'`, asText: true })
      .then(({ records }) => { if (records[0]) rv.full.set(id, records[0].fields); }).catch(() => {}));
  }
  jobs.push(call('airtable.comments', at.baseId, at.tableId, id)
    .then((list) => { rv.comments.set(id, list); rv.cmError = ''; })
    .catch((err) => { rv.cmError = err.message; }));
  await Promise.all(jobs);
  fill();
  rvRender();
}

async function rvOpen() {
  rvStartWatching();
  if (!rv.checkedOnce) { $('#rv-grid').replaceChildren(el('div', { class: 'empty' }, 'Loading…')); await rvCheck(); }
  rv.fresh.clear(); // "NEW" marks only what came in since you last looked
  rvMarkSeen();
  rvRender();
  rvLoadComments();
}

function rvRender() {
  if (!at.table) return;
  const names = [...new Set(rv.records.map((r) => atDisplay(r.fields['Editor Assigned']).trim()).filter(Boolean))].sort();
  const ed = $('#rv-editor').value;
  setOptions($('#rv-editor'), names.map((n) => ({ value: n, label: n })), 'All editors');
  $('#rv-editor').value = names.includes(ed) ? ed : '';
  const q = $('#rv-search').value.trim().toLowerCase();
  const pick = $('#rv-editor').value;
  // Default order, then by Pub Date (earliest first) like the interface.
  const rows = rv.records.map((r, i) => ({ r, i }))
    .filter(({ r }) => (!q || rv.fields.some((f) => atDisplay(r.fields[f.name]).toLowerCase().includes(q)))
      && (!pick || atDisplay(r.fields['Editor Assigned']).trim() === pick))
    .sort((a, b) => atWhen(atDisplay(a.r.fields['Pub Date'])) - atWhen(atDisplay(b.r.fields['Pub Date'])) || a.i - b.i)
    .map((x) => x.r);
  $('#rv-total').textContent = `${rows.length} video${rows.length === 1 ? '' : 's'}`;

  const head = el('tr', {}, el('th', { class: 'rownum' }, '#'), rv.fields.map((f) => el('th', {}, f.name)));
  rv.shown = rows;
  const body = rows.map((rec, n) => el('tr', { class: `${rv.fresh.has(rec.id) ? 'is-new' : ''}${rec.id === rv.openId ? ' open' : ''}`, 'data-id': rec.id,
    onclick: (e) => { if (!e.target.closest('a')) rvShow(rec.id); } },
    el('td', { class: 'rownum' }, el('span', { class: 'nowrap' }, n + 1, cmBubble(rec.id))),
    rv.fields.map((f, j) => {
      let v = rec.fields[f.name];
      if (f.type === 'date' || f.type === 'dateTime') v = v ? atPretty(v) : '';
      const text = atDisplay(v);
      if (f.type === 'url' && text) {
        return el('td', { class: 'link-cell' }, el('div', { class: 'cell' }, el('a', { href: text }, text)));
      }
      const pill = !text ? null
        : f.name === 'Show' ? 'pill-show'
        : f.name === 'Production Status' ? 'pill-rev'
        : /^(Editor Assigned|Manager Assignee)$/.test(f.name) ? 'pill-person' : null;
      return el('td', {}, el('div', { class: 'cell' }, pill ? el('span', { class: `pill ${pill}` }, text) : text,
        j === 0 && rv.fresh.has(rec.id) ? el('span', { class: 'new-tag' }, 'NEW') : null));
    })));
  $('#rv-grid').replaceChildren(rows.length
    ? el('table', { class: 'grid' }, el('thead', {}, head), el('tbody', {}, body))
    : el('div', { class: 'empty' }, rv.records.length ? 'No revisions match.' : 'No videos in Video Revision right now.'));
}

/* ---------- Google Sheets: Snapchat Editing 2026, shown block by block ---------- */
const GS_SHEET = (localStorage.getItem('teamSheet') || '');
const gs = { info: null, tab: null, values: [], bg: null, blocks: [] };
const GS_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function colName(n) {
  let s = '';
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

async function initSheets() {
  if (!gs.wired) {
    gs.wired = true;
    $('#gs-tab').addEventListener('change', (e) => gsLoad(e.target.value));
    $('#gs-block').addEventListener('change', gsRender);
    $('#gs-editor').addEventListener('change', gsRender);
    $('#gs-search').addEventListener('input', gsRender);
    $('#gs-refresh').addEventListener('click', () => gs.tab && gsLoad(gs.tab.title, true));
    $('#gs-openweb').addEventListener('click', () => call('open.external',
      `https://docs.google.com/spreadsheets/d/${GS_SHEET}/edit${gs.tab ? `#gid=${gs.tab.sheetId}` : ''}`));
  }
  if (gs.info) return;
  $('#gs-grid').replaceChildren(el('div', { class: 'empty' }, 'Opening Snapchat Editing 2026…'));
  try {
    gs.info = await call('sheets.open', GS_SHEET);
    const titles = gs.info.tabs.map((t) => t.title);
    // Months first in calendar order, then any other tabs (e.g. "sample").
    const order = (t) => { const i = GS_MONTHS.findIndex((m) => m.toLowerCase() === t.trim().toLowerCase()); return i < 0 ? 99 : i; };
    setOptions($('#gs-tab'), [...titles].sort((a, b) => order(a) - order(b)).map((t) => ({ value: t, label: t })), 'Month…');
    $('#gs-tab').disabled = false;
    const now = GS_MONTHS[new Date().getMonth()].toLowerCase();
    const pick = titles.find((t) => t.trim().toLowerCase() === now) || titles[0];
    $('#gs-tab').value = pick;
    await gsLoad(pick);
  } catch (err) {
    gs.info = null;
    $('#gs-grid').replaceChildren(el('div', { class: 'empty' }, err.message));
  }
}

const gsFilled = (r) => (r || []).filter((c) => String(c).trim()).length;
const gsIsDefaultHeader = (r) => (r || []).filter((c) => String(c).trim()).every((c) => /^column\s*\d+$/i.test(String(c).trim()));

// Splits the tab into blocks: heading ("14 December") → header row → videos.
function gsParse() {
  const blocks = [];
  let title = '', cur = null;
  gs.values.forEach((row, i) => {
    const n = gsFilled(row);
    if (!n) return;
    if (n <= 2 && !gsIsDefaultHeader(row)) { title = row.map((c) => String(c).trim()).filter(Boolean).pop(); return; }
    if (gsIsDefaultHeader(row)) { cur = null; return; }
    if (row.some((c) => /^video\s*code$/i.test(String(c).trim()))) {
      let width = row.length;
      while (width > 0 && (!String(row[width - 1]).trim() || /^column\s*\d+$/i.test(String(row[width - 1]).trim()))) width--;
      cur = { title: title || `Block at row ${i + 1}`, header: row.slice(0, width), headerRow: i, rows: [] };
      cur.editorCol = cur.header.findIndex((h) => /editor/i.test(h));
      blocks.push(cur);
      title = '';
      return;
    }
    if (cur && n >= 3) cur.rows.push(i);
  });
  gs.blocks = blocks;
}

async function gsLoad(tabTitle, keepFilters) {
  gs.tab = gs.info.tabs.find((t) => t.title === tabTitle);
  if (!gs.tab) return;
  $('#gs-grid').replaceChildren(el('div', { class: 'empty' }, `Reading "${tabTitle}"…`));
  try {
    // Plain values only: the cell colors are the editors' own and are not shown here.
    gs.values = (await call('sheets.read', GS_SHEET, tabTitle)) || [];
    gs.bg = null;
    gsParse();
    const blockSel = $('#gs-block'), edSel = $('#gs-editor');
    const prevBlock = blockSel.value, prevEd = edSel.value;
    setOptions(blockSel, gs.blocks.map((b, i) => ({ value: String(i), label: `${b.title} · ${b.rows.length}` })).reverse(), 'All blocks');
    const editors = new Set();
    for (const b of gs.blocks) if (b.editorCol >= 0) for (const r of b.rows) { const v = String(gs.values[r][b.editorCol] || '').trim(); if (v) editors.add(v); }
    setOptions(edSel, [...editors].sort().map((e) => ({ value: e, label: e })), 'All editors');
    // Newest block first by default; keep the user's picks on Refresh.
    blockSel.value = keepFilters && [...blockSel.options].some((o) => o.value === prevBlock) ? prevBlock : (gs.blocks.length ? String(gs.blocks.length - 1) : '');
    edSel.value = keepFilters ? prevEd : '';
    gsRender();
  } catch (err) {
    $('#gs-grid').replaceChildren(el('div', { class: 'empty' }, err.message));
  }
}

// Sheet colors are light; on the dark app show them as a tint plus a solid left edge.
function gsTint(hex) {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex) || /^#ffffff$/i.test(hex)) return null;
  return hex;
}

function gsRender() {
  const q = $('#gs-search').value.trim().toLowerCase();
  const pickBlock = $('#gs-block').value, ed = $('#gs-editor').value;
  const shown = pickBlock === '' ? gs.blocks : [gs.blocks[Number(pickBlock)]].filter(Boolean);
  if (!gs.blocks.length) {
    $('#gs-count').textContent = '';
    $('#gs-grid').replaceChildren(el('div', { class: 'empty' }, `No blocks with a "Video Code" header in "${gs.tab.title}" yet.`));
    return;
  }
  const header = shown.length ? shown[shown.length - 1].header : gs.blocks[gs.blocks.length - 1].header;
  const width = header.length;
  let total = 0;
  const body = [];
  for (const b of [...shown].reverse()) {
    const rows = b.rows.filter((r) => {
      const row = gs.values[r];
      return (!ed || String(row[b.editorCol] || '').trim() === ed)
        && (!q || row.some((v) => String(v).toLowerCase().includes(q)));
    });
    if (!rows.length && (ed || q)) continue;
    total += rows.length;
    body.push(el('tr', { class: 'group-row' }, el('td', { colspan: width + 1 },
      el('span', { class: 'group-label' }, 'ASSIGNED'), el('strong', {}, b.title), el('span', { class: 'group-count' }, rows.length))));
    for (const r of rows) {
      const tint = gs.bg ? gsTint(gs.bg[r] && gs.bg[r][1]) : null;
      const tr = el('tr', { class: tint ? 'tinted' : '' }, el('td', { class: 'rownum' }, r + 1),
        Array.from({ length: width }, (_, c) => gsCell(r, c, c === b.editorCol, tint)));
      if (tint) tr.style.setProperty('--tint', tint);
      body.push(tr);
    }
  }
  $('#gs-count').textContent = `${total} video${total === 1 ? '' : 's'}`;
  const head = el('tr', {}, el('th', { class: 'rownum' }, '#'), header.map((h) => el('th', {}, h)));
  $('#gs-grid').replaceChildren(body.length
    ? el('table', { class: 'grid sheet-grid' }, el('thead', {}, head), el('tbody', {}, body))
    : el('div', { class: 'empty' }, 'No videos match.'));
}

function gsCell(r, c, isEditor, tint) {
  const value = String(gs.values[r]?.[c] ?? '');
  const edit = (td) => editCell(td, 'text', value, null, async (v) => {
    await call('sheets.update', GS_SHEET, gs.tab.title, r, c, v);
    gs.values[r][c] = v;
    gsRender();
    toast('Saved to the sheet.');
  });
  if (/^https?:\/\//i.test(value)) {
    const td = el('td', { class: 'link-cell' }, el('div', { class: 'cell' },
      el('a', { href: '#', onclick: (e) => { e.preventDefault(); call('open.external', value); } }, value)),
      el('button', { class: 'btn small', title: 'Edit link', onclick: (e) => { e.stopPropagation(); edit(e.target.closest('td')); } }, '✎'));
    return td;
  }
  let inner = value;
  if (isEditor && value) {
    inner = el('span', { class: 'chip-ed' }, value);
    if (tint) inner.style.setProperty('--tint', tint); // CSSOM, allowed by the page's CSP
  }
  const td = el('td', {}, el('div', { class: 'cell' }, inner));
  td.addEventListener('click', () => edit(td));
  return td;
}

/* ---------- Settings ---------- */
async function refreshSettings() {
  const s = await call('settings.status');
  const badge = (id, on) => { const b = $(id); b.textContent = on ? 'Connected' : 'Not set up'; b.className = 'badge' + (on ? ' on' : ''); };
  badge('#st-airtable', s.airtableToken);
  badge('#st-google', s.google);
  $('#google-email').textContent = s.google && s.googleEmail ? `Signed in as ${s.googleEmail}` : !s.google && s.googleClient ? 'The Client ID is already saved. Just click Sign in with Google.' : '';
  $('#in-gclient').dataset.saved = s.googleClient ? '1' : '';
  // Client ID saved already: only the sign-in button is needed, so nothing asks to be pasted.
  const ready = Boolean(s.googleClient) && !$('#google-card').dataset.other;
  $('#google-card').classList.toggle('client-saved', ready);
  $('#google-other').hidden = !ready;
  return s;
}

function showResult(name, ok, msg) {
  const r = $(`#res-${name}`);
  r.textContent = msg;
  r.className = 'result ' + (ok ? 'ok' : 'err');
}

async function runTest(name) {
  showResult(name, true, 'Testing…');
  try { showResult(name, true, await call(`${name === 'google' ? 'sheets' : name}.test`)); } catch (err) { showResult(name, false, err.message); }
}

document.querySelectorAll('[data-save]').forEach((btn) => btn.addEventListener('click', async () => {
  const name = btn.dataset.save;
  const input = $(`#in-${name}`);
  if (!input.value.trim()) return showResult(name, false, 'Paste the token first.');
  await call('settings.saveAirtable', input.value);
  input.value = '';
  keysChanged = true;
  await refreshSettings();
  await runTest(name);
}));
document.querySelectorAll('[data-test]').forEach((btn) => btn.addEventListener('click', () => runTest(btn.dataset.test)));
async function googleSignedIn(email) {
  $('#in-gclient').value = '';
  $('#in-gsecret').value = '';
  delete $('#google-card').dataset.other;
  keysChanged = true;
  await refreshSettings();
  showResult('google', true, `Signed in${email ? ` as ${email}` : ''}. Google Sheets is connected.`);
}
$('#google-signin').addEventListener('click', async () => {
  const id = $('#in-gclient').value.trim();
  const saved = !id && $('#in-gclient').dataset.saved;
  if (!id && !saved) return showResult('google', false, 'Paste the Client ID and Client secret first (or load the JSON file).');
  showResult('google', true, 'A Google page opened in your browser — pick your account and click Allow…');
  try { await googleSignedIn(await (saved ? call('google.reconnect') : call('google.signIn', id, $('#in-gsecret').value))); } catch (err) { showResult('google', false, err.message); }
});
$('#google-other').addEventListener('click', async () => { $('#google-card').dataset.other = '1'; await refreshSettings(); $('#in-gclient').focus(); });
$('#google-file').addEventListener('click', async () => {
  showResult('google', true, 'Pick the client JSON you downloaded; then allow access in your browser…');
  try {
    const email = await call('google.pickClientFile');
    if (email === null) return showResult('google', true, '');
    await googleSignedIn(email);
  } catch (err) { showResult('google', false, err.message); }
});
$('#google-signout').addEventListener('click', async () => {
  await call('google.signOut');
  keysChanged = true;
  await refreshSettings();
  showResult('google', true, 'Signed out of Google.');
});

/* ---------- Phone access (Settings → Phone, on the PC only) ---------- */
async function phoneRender(s) {
  if (window.hub.phone) return;
  const badge = $('#st-phone');
  badge.textContent = s.on ? (s.link ? 'On' : s.starting ? 'Starting…' : 'Problem') : 'Off';
  badge.className = 'badge' + (s.on ? ' on' : '');
  $('#phone-toggle').textContent = s.on ? 'Turn off phone access' : 'Turn on phone access';
  $('#phone-toggle').className = 'btn' + (s.on ? '' : ' primary');
  $('#phone-count').textContent = s.on ? (s.phones ? `${s.phones} phone${s.phones > 1 ? 's' : ''} open now` : '') : '';
  $('#phone-pair').hidden = !s.on;
  if (s.on) {
    $('#phone-qr').hidden = !s.qr;
    if (s.qr) $('#phone-qr').src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s.qr)}`;
    $('#phone-links').replaceChildren(s.link ? el('div', {}, 'Secure link: ', el('code', {}, s.link)) : el('div', { class: 'warn' }, s.error || ''));
  }
}
if (window.hub.phone) document.body.classList.add('phone');
else {
  $('#phone-toggle').addEventListener('click', async () => {
    const btn = $('#phone-toggle');
    const on = btn.textContent.includes('on phone');
    btn.disabled = true;
    if (on) { $('#st-phone').textContent = 'Starting…'; $('#st-phone').className = 'badge'; $('#phone-count').textContent = 'Making the secure link (up to 30 seconds)…'; }
    try { await phoneRender(await call('phone.enable', on)); } catch (e) { fail(e); } finally { btn.disabled = false; }
  });
  $('#phone-newkey').addEventListener('click', async () => {
    try { await phoneRender(await call('phone.newKey')); toast('Done. Phones must scan the new code.'); } catch (e) { fail(e); }
  });
  call('phone.status').then(phoneRender).catch(() => {});
  setInterval(() => { if ($('#view-settings').classList.contains('active')) call('phone.status').then(phoneRender).catch(() => {}); }, 5000);
}

/* ---------- start ---------- */
(async () => {
  if (await teamStart()) return; // locked: only the key screen
  const s = await refreshSettings();
  loaded.settings = true;
  // Send the user to Settings until both are connected; otherwise open the copy jobs.
  const wanted = sessionStorage.getItem('startView');
  sessionStorage.removeItem('startView');
  const ready = s.airtableToken && s.google;
  showView(wanted || (ready ? 'copy' : 'settings'));
  if (s.airtableToken) rvStartWatching();
})();
