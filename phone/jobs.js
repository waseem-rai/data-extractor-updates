/* ---------- Copy jobs ---------- */
// Settings for each job are remembered in localStorage (no secrets in here).
const jobCfg = {
  load(name) { try { return JSON.parse(localStorage.getItem(`job.${name}`)) || {}; } catch { return {}; } },
  save(name, cfg) { localStorage.setItem(`job.${name}`, JSON.stringify(cfg)); },
};
const tableCache = new Map(); // baseId → tables
let basesCache = null;

async function getBases() {
  if (!basesCache) basesCache = await call('airtable.bases');
  return basesCache;
}
async function getTables(baseId) {
  if (!tableCache.has(baseId)) tableCache.set(baseId, await call('airtable.tables', baseId));
  return tableCache.get(baseId);
}

function fill(select, items, placeholder, value) {
  const opts = items.map((i) => (typeof i === 'string' ? { value: i, label: i } : i));
  select.replaceChildren(
    ...(placeholder != null ? [el('option', { value: '' }, placeholder)] : []),
    ...opts.map((o) => el('option', { value: o.value }, o.label)));
  if (value != null && [...select.options].some((o) => o.value === value)) select.value = value;
}

// Opens a spreadsheet link, fills the tab list. Returns { id, tabs } or null.
async function loadSheet(input, tabSelect, wantTab) {
  if (!input.value.trim()) { fill(tabSelect, [], 'Paste a link first'); return null; }
  try {
    const info = await call('sheets.open', input.value.trim());
    fill(tabSelect, info.tabs.map((t) => t.title), 'Pick a tab', wantTab || info.tabs[0].title);
    input.dataset.id = info.id;
    input.title = info.title;
    return info;
  } catch (err) {
    fill(tabSelect, [], 'Could not open');
    fail(err);
    return null;
  }
}

async function sheetHeader(id, tab) {
  const rows = await call('sheets.read', id, tab);
  return (rows[0] || []).map(String).filter((h) => h.trim());
}

// Puts nodes in a box, skipping empty (null) ones.
function show(box, ...nodes) { box.replaceChildren(...nodes.filter((n) => n != null && n !== false)); }

// Preview works as a show/hide switch: a second click hides the preview.
function previewToggle(job) {
  const out = $(`#${job}-result`), btn = $(`#${job}-preview`);
  if (out.dataset.kind === 'preview' && out.childElementCount) {
    out.replaceChildren(); out.dataset.kind = '';
    btn.textContent = 'Preview'; btn.classList.remove('on');
    return true;
  }
  return false;
}
function markResult(job, kind) {
  const out = $(`#${job}-result`), btn = $(`#${job}-preview`);
  out.dataset.kind = kind;
  const open = kind === 'preview' && out.childElementCount > 0;
  btn.textContent = open ? 'Hide preview' : 'Preview';
  btn.classList.toggle('on', open);
}

function setBusy(job, busy, text = '') {
  $(`#${job}-preview`).disabled = busy;
  $(`#${job}-run`).disabled = busy;
  $(`#${job}-run`).classList.toggle('busy', busy);
  $(`#${job}-status`).textContent = text;
}

/* ----- Loading cards: pop up around a job's card while it runs ----- */
const RUN_ICONS = {
  read: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  save: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 10h16M10 4v16"/></svg>',
};
// How far a bar is: a number (percent), or null while it can't be known yet (the bar slides).
function setTube(tube, pct) {
  tube.classList.toggle('wait', pct == null);
  tube.firstElementChild.style.width = pct == null ? '' : `${pct}%`;
}
function stepCard(kind) {
  const title = el('b'), sub = el('small'), val = el('b', { class: 'step-val' }), sq = el('span', { class: 'sq' });
  const tube = el('div', { class: 'tube' }, el('i'));
  sq.innerHTML = RUN_ICONS[kind];
  const node = el('div', { class: `card fc fd step step-${kind}`, hidden: true }, el('div', { class: 'fc-head' }, sq, el('span', { class: 'fc-name' }, title, sub), val), tube);
  return {
    node,
    // { title, sub, val, pct, ok }; ok = finished (green, no bar)
    set(s) {
      title.textContent = s.title; sub.textContent = s.sub || ''; val.textContent = s.val || '';
      sq.classList.toggle('g', Boolean(s.ok)); val.classList.toggle('ok', Boolean(s.ok));
      tube.hidden = Boolean(s.ok);
      if (!s.ok) setTube(tube, s.pct);
      node.hidden = false;
    },
  };
}
// One job runs at a time. Its card comes to the front with a percentage, a bar and Stop.
function makeRun(j, runningTitle) {
  const stack = $('#stack'), card = $(`#job${j.slice(1)}`), name = card.querySelector('.fc-name b'), idleTitle = name.textContent;
  const who = $(`#${j}-who`), pctBox = $(`#${j}-pct`), tube = $(`#${j}-tube`), count = $(`#${j}-count`), badge = $(`#${j}-bdg`), stop = $(`#${j}-stop`);
  const read = stepCard('read'), save = stepCard('save');
  card.before(read.node); card.after(save.node);
  let last = 0;
  const run = {
    on: false,
    read: read.set, save: save.set,
    who: (text) => { who.textContent = text; },
    canStop: (yes) => { stop.hidden = !yes; },
    // total 0 = not known yet
    main(done, total) {
      last = total;
      const pct = total ? Math.round((done / total) * 100) : null;
      setTube(tube, pct);
      if (pct == null) tube.removeAttribute('aria-valuenow'); else tube.setAttribute('aria-valuenow', pct);
      pctBox.textContent = pct == null ? '' : `${pct}%`;
      count.textContent = total ? `${done} of ${total} videos` : '';
      setBadge(badge, total - done);
    },
    start(text) {
      run.on = true;
      name.textContent = runningTitle; who.textContent = text;
      stop.hidden = false; stop.disabled = false; stop.textContent = 'Stop';
      save.node.hidden = true;
      run.main(0, 0);
      stack.classList.add('running'); card.classList.add('running');
      card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    // full: everything went in, so the full bar stays up for a moment
    async end(full) {
      if (full && last) { run.main(last, last); stop.hidden = true; await new Promise((r) => setTimeout(r, 1100)); }
      run.on = false;
      name.textContent = idleTitle;
      read.node.hidden = save.node.hidden = true;
      setBadge(badge, 0);
      stack.classList.remove('running'); card.classList.remove('running');
    },
  };
  // Stop: finishes the save being sent, then sends nothing more.
  stop.addEventListener('click', async () => {
    stop.disabled = true; stop.textContent = 'Stopping…';
    try { await call('transfer.stop', j); } catch (err) { fail(err); }
  });
  return run;
}
function setBadge(node, n) { node.textContent = n > 0 ? n : ''; node.hidden = !(n > 0); }

function statLine(pairs) {
  return el('div', { class: 'stats' }, pairs.filter(([, n]) => n != null).map(([label, n, cls]) => el('div', { class: `stat ${cls || ''}` }, el('b', {}, n), label)));
}

// Refresh button on a job card: busy while counting, then says when the numbers were read.
function refreshButton(job, onClick) {
  const btn = $(`#${job}-refresh`), upd = $(`#${job}-upd`);
  btn.addEventListener('click', onClick);
  return {
    busy: (on) => { btn.disabled = on; },
    stamp: () => { upd.textContent = `Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; },
  };
}

/* ----- Setting tabs on the job cards ----- */
// Click a tab to open its settings (one open at a time); each tab shows a short summary.
function wireJobTabs(cardId, sums) {
  const card = $(`#${cardId}`);
  const tabs = [...card.querySelectorAll('.jtab')];
  const pick = (t) => {
    tabs.forEach((x) => x.classList.toggle('on', x === t));
    card.querySelectorAll('.jpanel').forEach((p) => p.classList.toggle('on', p.dataset.panel === t.dataset.panel));
  };
  tabs.forEach((t) => t.addEventListener('click', () => pick(t)));
  // The gear shows the setting tabs (Airtable, Sheet, Columns …); the date row is always visible.
  const gear = card.querySelector('.gear');
  if (gear) gear.addEventListener('click', () => {
    const open = card.classList.toggle('open');
    gear.classList.toggle('on', open);
    const first = tabs.find((t) => t.dataset.panel !== 'pick');
    if (open && first && !tabs.some((t) => t.classList.contains('on') && t.dataset.panel !== 'pick')) pick(first);
  });
  const refresh = () => {
    for (const t of tabs) {
      const fn = sums[t.dataset.panel];
      const box = t.querySelector('.jt-sum');
      if (fn && box) { const text = fn() || ''; box.textContent = text; box.title = text; }
    }
  };
  ['change', 'input', 'datechange'].forEach((ev) => card.addEventListener(ev, () => setTimeout(refresh, 0)));
  refresh();
  setTimeout(refresh, 1500); // after lists finish loading
  card.refreshTabs = refresh;
  return refresh;
}
// Exception boxes: one show or video code per line (commas also work).
const exceptLines = (text) => String(text || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

/* ----- Job 1: Airtable → Sheets (assign as a dated block) ----- */
// "Samreen Fatima 3 · Rida Khan 1" — new codes per editor.
// Four names show; "+9 more" opens the rest, "Show less" folds them again.
const editorChips = (list) => {
  if (!list || !list.length || (list.length === 1 && list[0].name === 'All')) return null;
  const chips = list.map((e) => el('span', { class: 'ed-chip' }, e.name, el('b', {}, e.count)));
  if (list.length <= 4) return el('div', { class: 'ed-chips' }, chips);
  const box = el('div', { class: 'ed-chips' }), more = el('button', { class: 'ed-chip more', type: 'button' });
  const paint = (open) => {
    more.textContent = open ? 'Show less' : `+${list.length - 4} more`;
    more.title = open ? '' : list.slice(4).map((e) => `${e.name} ${e.count}`).join('\n');
    more.setAttribute('aria-expanded', open);
    box.replaceChildren(...(open ? chips : chips.slice(0, 4)), more);
  };
  more.addEventListener('click', () => { paint(more.getAttribute('aria-expanded') !== 'true'); more.focus(); });
  paint(false);
  return box;
};
// New codes per Pub Date ("Thu 17 · 40"); a date outside the picked range is shown in red.
const dateChips = (list, c = {}) => (list && list.length && list.some((d) => d.day)
  ? el('div', { class: 'ed-chips date-chips' }, el('span', { class: 'muted small' }, 'By Pub Date'), list.map((d) => {
    const out = Boolean(d.day) && Boolean((c.dateFrom && d.day < c.dateFrom) || (c.dateTo && d.day > c.dateTo));
    return el('span', { class: `ed-chip${out ? ' out' : ''}`, title: out ? 'Outside the picked Pub Dates' : '' }, d.day ? dayOf(d.day) : 'No date', el('b', {}, d.count));
  }))
  : null);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const todayTitle = () => { const d = new Date(); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const thisMonthTab = (tabs) => tabs.find((t) => t.trim().toLowerCase() === MONTHS[new Date().getMonth()].toLowerCase());
// The tab for the month before the picked one (e.g. November for December), if the sheet has it.
const previousMonthTab = (sel) => {
  const i = MONTHS.findIndex((m) => m.toLowerCase() === String(sel.value).trim().toLowerCase());
  if (i < 0) return '';
  return [...sel.options].map((o) => o.value).find((v) => v.trim().toLowerCase() === MONTHS[(i + 11) % 12].toLowerCase()) || '';
};
const findCol =(cols, patterns) => { for (const re of patterns) { const hit = cols.find((c) => re.test(c)); if (hit) return hit; } return ''; };

// Pub Date picker: one compact field + quick picks; a small calendar opens on click.
// Not remembered: each start is "All". Shows weekday + day number only (no month names).
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayOf = (k) => { const d = new Date(`${k}T12:00:00`); return `${WD[d.getDay()]} ${d.getDate()}`; };
const CAL_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/></svg>';

// Copy links (tables = true) starts from today's table; "All tables" also takes the older ones.
function makeDayPicker(box, allText, tables = false) {
  const start0 = tables ? 'table' : 'all';
  const st = { mode: start0, from: '', to: '', calOnwards: false };
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const plus = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return ymd(d); };
  const T = ymd(today);
  // Calendar: last week + the next 4 weeks, Monday first.
  const start = new Date(today); start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7);
  const days = Array.from({ length: 35 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const sunday = plus(7 - (today.getDay() || 7));

  const quick = [
    ...(tables ? [['table', 'Today\u2019s table', () => { st.mode = 'table'; st.from = st.to = ''; }]] : []),
    ['all', tables ? 'All tables' : 'All', () => { st.mode = 'all'; st.from = st.to = ''; }],
    ['today', 'Today', () => { st.mode = 'days'; st.from = st.to = T; }],
    ['tomorrow', 'Tomorrow', () => { st.mode = 'days'; st.from = st.to = plus(1); }],
    ['week', 'Rest of week', () => { st.mode = 'days'; st.from = T; st.to = sunday; }],
    ['onwards', 'From today', () => { st.mode = 'onwards'; st.from = T; st.to = ''; }],
  ];
  const sum = el('span', { class: 'dp-sum' });
  const trigger = el('button', { type: 'button', class: 'dp-trigger', title: 'Pick Pub Dates' });
  trigger.innerHTML = CAL_ICON;
  const caret = el('span', { class: 'dp-caret' });
  caret.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';
  trigger.append(sum, caret);
  const chips = el('div', { class: 'dp-quick' }, quick.map(([k, label]) => el('button', { type: 'button', 'data-q': k }, label)));

  const modeSeg = el('div', { class: 'seg' }, [['days', 'Pick days'], ['onwards', 'Onwards']].map(([m, l]) => el('button', { type: 'button', 'data-mode': m }, l)));
  const grid = el('div', { class: 'cal-grid' },
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => el('span', { class: 'cal-wd' }, w)),
    days.map((d) => el('button', { type: 'button', class: `cal-day${ymd(d) === T ? ' today' : ''}${ymd(d) < T ? ' past' : ''}${d.getDate() === 1 ? ' first' : ''}`, 'data-k': ymd(d) }, String(d.getDate()))));
  const hint = el('span', { class: 'cal-hint muted small' });
  const pop = el('div', { class: 'dp-pop', hidden: true },
    chips,
    el('div', { class: 'cal-top' }, modeSeg, el('button', { type: 'button', class: 'btn small', onclick: () => { pop.hidden = true; } }, 'Done')),
    grid, hint);

  box.replaceChildren(el('div', { class: 'dp-bar' }, trigger), pop);

  const render = () => {
    const matches = { table: st.mode === 'table', all: st.mode === 'all', today: st.mode === 'days' && st.from === T && (st.to || st.from) === T,
      tomorrow: st.mode === 'days' && st.from === plus(1) && (st.to || st.from) === plus(1),
      week: st.mode === 'days' && st.from === T && st.to === sunday, onwards: st.mode === 'onwards' && st.from === T };
    chips.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Boolean(matches[b.dataset.q])));
    modeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === (st.mode === 'onwards' ? 'onwards' : 'days')));
    grid.querySelectorAll('.cal-day').forEach((b) => {
      const k = b.dataset.k;
      const end = st.mode === 'onwards' ? '9999' : (st.to || st.from);
      b.classList.toggle('sel', Boolean(st.from) && k >= st.from && k <= end);
      b.classList.toggle('edge', Boolean(st.from) && (k === st.from || (st.mode === 'days' && k === st.to)));
    });
    let text;
    if (st.mode === 'table') text = 'Today\u2019s table';
    else if (st.mode === 'all') text = allText;
    else if (!st.from) text = 'Pick a day';
    else if (st.mode === 'onwards') text = `${dayOf(st.from)} onwards`;
    else if (!st.to || st.to === st.from) text = `Only ${dayOf(st.from)}`;
    else text = `${dayOf(st.from)} – ${dayOf(st.to)}`;
    sum.textContent = text;
    trigger.classList.toggle('set', st.mode !== start0);
    hint.textContent = st.mode === 'onwards' ? 'Click the first day.' : 'Click one day, or a second day for a range.';
    box.dispatchEvent(new Event('datechange', { bubbles: true }));
  };

  trigger.addEventListener('click', () => { pop.hidden = !pop.hidden; });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    quick.find(([k]) => k === b.dataset.q)[2]();
    st.calOnwards = false;
    pop.hidden = true;
    render();
  });
  modeSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    st.mode = b.dataset.mode;
    st.calOnwards = st.mode === 'onwards';
    if (st.mode === 'onwards') st.to = '';
    render();
  });
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.cal-day'); if (!b) return;
    const k = b.dataset.k;
    // Days clicked in the calendar = those days; a "From today" pick doesn't turn them into Onwards.
    if (st.mode === 'all' || st.mode === 'table' || (st.mode === 'onwards' && !st.calOnwards)) { st.mode = 'days'; st.from = ''; st.to = ''; }
    if (st.mode === 'onwards') { st.from = k; st.to = ''; }
    else if (!st.from || st.to) { st.from = k; st.to = ''; }   // start a new pick
    else if (k === st.from) { st.to = ''; }                     // same day again: just that day
    else { [st.from, st.to] = k < st.from ? [k, st.from] : [st.from, k]; }
    render();
  });
  // Click outside the calendar closes it.
  document.addEventListener('mousedown', (e) => { if (!pop.hidden && !box.contains(e.target)) pop.hidden = true; });

  render();
  box.getRange = () => {
    const scope = tables ? { fromToday: st.mode === 'table' } : {}; // picked dates are looked for in every table
    if (st.mode === 'all' || st.mode === 'table') return { dateFrom: '', dateTo: '', ...scope };
    if (!st.from) throw new Error('Pick a Pub Date (or choose "All").');
    return { ...scope, dateFrom: st.from, dateTo: st.mode === 'onwards' ? '' : (st.to || st.from) };
  };
}
function dateRange(prefix) {
  const box = $(`#${prefix}-dates`);
  if (!box.getRange) makeDayPicker(box, prefix === 'j1' ? 'All upcoming dates' : 'All tables', prefix === 'j2');
  return box.getRange();
}

// One chip per editor. Click a chip to leave that editor out (nothing is assigned to them).
// This is remembered; left-out editors stay visible (crossed out) so they are never forgotten.
const initials = (name) => { const w = name.split(/\s+/).filter(Boolean); return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase(); };
function makeExcluder(box, start, onChange) {
  const picked = new Set(start);
  let list = null; // [{ name, count }] for the picked dates; null = still loading
  const hint = el('span', { class: 'muted small' });
  const clear = el('button', { type: 'button', class: 'xe-clear', onclick: () => { picked.clear(); render(); onChange(); } }, 'Put everyone back');
  const chips = el('div', { class: 'xe-chips' });
  box.replaceChildren(el('div', { class: 'xe-top' }, hint, clear), chips);

  const label = () => {
    const n = picked.size;
    hint.textContent = n ? `Leaving out ${n} editor${n === 1 ? '' : 's'}. They get nothing assigned.` : 'Click an editor to leave them out';
    hint.classList.toggle('hot', n > 0);
    clear.hidden = !n;
  };
  const paint = (chip, name) => {
    const out = picked.has(name);
    chip.classList.toggle('off', out);
    chip.setAttribute('aria-pressed', String(!out));
    chip.title = out ? `${name} is left out. Click to include.` : `Click to leave out ${name}`;
  };
  function render() {
    // A left-out editor stays in the list even with no videos on the picked dates.
    const all = [...(list || []), ...[...picked].filter((n) => !(list || []).some((x) => x.name === n)).map((name) => ({ name, count: 0 }))]
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    chips.replaceChildren(...(all.length ? all.map((e) => {
      const chip = el('button', { type: 'button', class: 'xe-chip' }, el('span', { class: 'xe-av' }, initials(e.name)), el('span', { class: 'xe-name' }, e.name), el('b', {}, e.count));
      chip.addEventListener('click', () => { if (picked.has(e.name)) picked.delete(e.name); else picked.add(e.name); paint(chip, e.name); label(); onChange(); });
      paint(chip, e.name);
      return chip;
    }) : [el('span', { class: 'muted small' }, list ? 'No editors with videos on these dates.' : 'Loading editors…')]));
    label();
  }
  render();
  return { names: () => [...picked], setList: (l) => { list = l; render(); } };
}

async function initJob1() {
  dateRange('j1');
  const cfg = jobCfg.load('j1');
  const base = $('#j1-base'), table = $('#j1-table'), view = $('#j1-view'), key = $('#j1-key');
  const ffield = $('#j1-ffield'), fvalue = $('#j1-fvalue');
  const sheet = $('#j1-sheet'), tab = $('#j1-tab'), skey = $('#j1-skey'), group = $('#j1-group');
  const place = $('#j1-place'), title = $('#j1-title'), mapBox = $('#j1-map'), editor = $('#j1-editor');
  let sheetCols = [];
  let mapping = cfg.mapping || {};

  // The heading is today's date each time the app opens; the rest is remembered.
  title.value = todayTitle();
  place.value = cfg.place || 'editors';
  const showTitle = () => { $('#j1-title-row').style.display = place.value === 'newBlock' ? '' : 'none'; };
  showTitle();
  place.addEventListener('change', showTitle);
  fvalue.value = cfg.filterValue ?? 'Video Edit';
  if (/revision/i.test(fvalue.value)) fvalue.value = 'Video Edit';

  const kind = 'new'; // revisions have their own tab in the side menu
  let edNames = []; // editors with videos on the picked dates
  const excluder = makeExcluder($('#j1-exclude'), cfg.excludeEditors || [], () => { save(); fillEditors(); refreshCounts(); });

  const save = () => jobCfg.save('j1', {
    baseId: base.value, tableId: table.value, view: view.value, keyField: key.value,
    filterField: ffield.value, filterValue: kind === 'new' ? fvalue.value : 'Video Edit',
    sheet: sheet.value.trim(), tab: tab.value, sheetKeyCol: skey.value, groupBy: group.value,
    place: place.value, mapping, excludeEditors: excluder.names(),
  });

  async function currentFields() {
    if (!base.value || !table.value) return [];
    const t = (await getTables(base.value)).find((x) => x.id === table.value);
    return t ? t.fields.map((f) => f.name) : [];
  }

  // One row per sheet column: which Airtable field fills it.
  async function renderMap(keep) {
    const fields = await currentFields();
    if (!sheetCols.length || !fields.length) {
      mapBox.replaceChildren(el('span', { class: 'muted small' }, 'Open the sheet and pick the table to see the columns.'));
      return;
    }
    const guessed = await call('transfer.suggestMapping', sheetCols, fields);
    const next = {};
    mapBox.replaceChildren(...sheetCols.map((col) => {
      const sel = el('select');
      fill(sel, fields, 'Leave empty');
      const want = keep && col in mapping ? mapping[col] : guessed[col];
      if (fields.includes(want)) sel.value = want;
      next[col] = sel.value;
      sel.addEventListener('change', () => { mapping[col] = sel.value; save(); });
      return el('div', { class: `map-item${col === skey.value ? ' key' : ''}` }, el('span', {}, col), el('span', { class: 'arrow' }, '←'), sel);
    }));
    mapping = next;
  }

  async function onTab(keep) {
    sheetCols = [];
    if (sheet.dataset.id && tab.value) {
      // One retry: on the phone the first read can fail while the connection is still waking up.
      try { sheetCols = await call('transfer.sheetColumns', sheet.dataset.id, tab.value); }
      catch { try { await new Promise((r) => setTimeout(r, 1500)); sheetCols = await call('transfer.sheetColumns', sheet.dataset.id, tab.value); } catch (err) { fail(err); } }
    }
    // Always Video Code + Editors for assigning: a saved choice is kept only if this tab has it,
    // and an empty one (saved while the sheet was still loading) is filled in again.
    const has = (c) => c && sheetCols.includes(c);
    fill(skey, sheetCols, sheetCols.length ? null : '—', keep && has(cfg.sheetKeyCol) ? cfg.sheetKeyCol : findCol(sheetCols, [/video\s*code/i, /code/i]));
    fill(group, sheetCols, "Don't group", keep && has(cfg.groupBy) ? cfg.groupBy : findCol(sheetCols, [/editor/i]));
    if (sheetCols.length) save();
    await renderMap(keep);
  }

  async function onTable(keep) {
    const t = (await getTables(base.value)).find((x) => x.id === table.value);
    if (!t) { fill(view, [], '—'); fill(key, [], '—'); fill(ffield, [], '—'); await renderMap(false); return; }
    const names = t.fields.map((f) => f.name);
    fill(view, [{ value: '', label: 'All records' }, ...t.views.map((v) => ({ value: v.id, label: v.name }))], null, keep ? cfg.view : '');
    fill(key, names, null, findCol(names, [/^vid(eo)?\s*code$/i]) || (keep && cfg.keyField) || findCol(names, [/code/i]) || names[0]);
    fill(ffield, names, 'No filter', keep && cfg.filterField != null ? cfg.filterField : findCol(names, [/production\s*status/i, /status/i]));
    await renderMap(keep);
  }

  async function onBase(keep) {
    if (!base.value) { fill(table, [], '—'); return onTable(false); }
    try {
      const tables = await getTables(base.value);
      // Default to the Videos table (the one with Vid Code), where the links belong.
      const videos = tables.find((t) => /^videos?$/i.test(t.name) && t.fields.some((f) => /^vid(eo)?\s*code$/i.test(f.name)));
      fill(table, tables.map((t) => ({ value: t.id, label: t.name })), 'Pick a table', (keep && cfg.tableId) || videos?.id || '');
      await onTable(keep);
    } catch (err) { fail(err); }
  }

  async function onSheet(keep) {
    const info = await loadSheet(sheet, tab, keep ? cfg.tab : null);
    if (info) {
      const titles = info.tabs.map((t) => t.title);
      const wanted = keep && cfg.tab && titles.includes(cfg.tab) ? cfg.tab : thisMonthTab(titles) || titles[0];
      tab.value = wanted;
      await onTab(keep);
    }
  }

  base.addEventListener('change', async () => { await onBase(false); save(); });
  table.addEventListener('change', async () => { await onTable(false); save(); });
  sheet.addEventListener('change', async () => { await onSheet(false); save(); });
  tab.addEventListener('change', async () => { await onTab(false); save(); });
  skey.addEventListener('change', async () => { await renderMap(true); save(); });
  [view, key, ffield, fvalue, group, place].forEach((x) => x.addEventListener('change', save));

  const current = () => {
    if (!base.value || !table.value) throw new Error('Pick the Airtable base and table.');
    if (!sheet.dataset.id || !tab.value) throw new Error('Paste the Google Sheets link and pick the month tab.');
    if (!key.value || !skey.value) throw new Error('Pick the video code field and the video code column.');
    if (!Object.values(mapping).some(Boolean)) throw new Error('Match at least one sheet column to an Airtable field.');
    return {
      baseId: base.value, tableId: table.value, view: view.value, keyField: key.value,
      filterField: ffield.value, filterValue: fvalue.value,
      spreadsheetId: sheet.dataset.id, tab: tab.value, sheetKeyCol: skey.value, groupBy: group.value,
      mapping, place: place.value, blockTitle: title.value.trim(), alsoCheckTabs: [previousMonthTab(tab)],
      editor: editor.value, excludeEditors: excluder.names(), revision: kind === 'revision',
      ...dateRange('j1'),
    };
  };

  // Editor option: "All editors" or one name, with how many videos each has for the picked dates.
  // Excluded editors are left out of this list; excluding the picked one goes back to "All editors".
  function fillEditors() {
    const out = excluder.names();
    const keepName = out.includes(editor.value) ? '' : editor.value;
    const opts = edNames.filter((n) => !out.includes(n.name)).map((n) => ({ value: n.name, label: `${n.name}  (${n.count})` }));
    if (keepName && !edNames.some((n) => n.name === keepName)) opts.unshift({ value: keepName, label: `${keepName}  (0)` });
    fill(editor, opts, 'All editors', keepName);
    showChips();
  }
  // With one editor picked there is nobody to leave out, so the chips are hidden.
  const showChips = () => { $('#j1-exclude').hidden = Boolean(editor.value); };
  editor.addEventListener('change', showChips);
  let edTimer = 0, edAsk = 0;
  async function loadEditors(auto) {
    const ask = ++edAsk;
    let names = [];
    try {
      if (base.value && table.value && group.value) {
        const range = (() => { try { return dateRange('j1'); } catch { return null; } })();
        if (range) names = await call('transfer.editorsToSheet', {
          baseId: base.value, tableId: table.value, view: view.value, filterField: ffield.value, filterValue: fvalue.value,
          groupBy: group.value, mapping, ...range,
        });
      }
    } catch { if (auto === true) return; names = []; } // e.g. Editors column not matched yet: only "All editors"
    if (ask !== edAsk) return;
    edNames = names;
    excluder.setList(names);
    fillEditors();
  }
  const refreshEditors = () => { clearTimeout(edTimer); edTimer = setTimeout(loadEditors, 350); };

  const label = (sel) => { const t = sel.selectedOptions[0]?.textContent || ''; return /^(pick|—|no filter|don't group)/i.test(t) ? '' : t.trim(); };
  wireJobTabs('job1', {
    pick: () => [$('#j1-dates .dp-sum')?.textContent, editor.value ? label(editor).replace(/\s+\(\d+\)$/, '') : 'All editors'].filter(Boolean).join(' · '),
    source: () => [label(base), label(table), ffield.value && fvalue.value ? fvalue.value : ''].filter(Boolean).join(' · ') || 'Not set',
    target: () => [tab.value, place.value === 'newBlock' ? 'new block' : 'under editors'].filter(Boolean).join(' · '),
    columns: () => { const n = Object.values(mapping).filter(Boolean).length; return n ? `${n} of ${Object.keys(mapping).length} columns filled` : 'Not matched yet'; },
  });
  // Dashboard: how many are left to assign, how many are done, for the picked dates and editors.
  let cntTimer = 0, cntAsk = 0;
  const ref = refreshButton('j1', () => { refreshCounts(); loadEditors(); });
  const nAt = $('#j1-n-at'), nGs = $('#j1-n-gs'), dash = $('#j1-dash'), runBtn = $('#j1-run');
  const run = makeRun('j1', 'Assigning videos');
  function paintCounts(s) {
    setBadge($('#j1-bdg'), s ? s.add : 0);
    $('#j1-short').textContent = !s ? 'Not counted' : s.add ? `${s.add} left to assign` : s.available ? 'All assigned' : 'No videos for this pick';
    $('#j1-left').textContent = s ? String(s.add) : '–';
    $('#j1-left-note').textContent = !s ? 'left to assign' : s.add ? 'left to assign' : s.available ? 'all assigned' : 'no videos for this pick';
    nGs.textContent = !s ? '' : s.fromBlock ? `${s.inSheet} assigned in the ${s.fromBlock} table` : 'No table for today yet';
    nAt.textContent = s ? `${s.available} in Airtable` : '';
    const total = s ? s.add + s.duplicates : 0;
    $('#j1-bar').style.width = total ? `${(s.duplicates / total) * 100}%` : '0%';
    dash.classList.toggle('full', Boolean(s && total && !s.add));
    runBtn.textContent = s && s.add ? `Assign ${s.add} video${s.add === 1 ? '' : 's'}` : 'Assign videos';
  }
  // auto: the count that runs by itself. Numbers stay on screen meanwhile, also when there is no internet.
  async function loadCounts(auto) {
    const ask = ++cntAsk;
    let c;
    try { c = current(); } catch { if (auto === true) return; paintCounts(null); dash.classList.remove('loading'); ref.busy(false); return; }
    try {
      const s = (await call('transfer.previewToSheet', c)).summary;
      if (ask !== cntAsk) return;
      paintCounts(s); ref.stamp();
      // Say which days are counted, e.g. "Thu 17 onwards" for "All upcoming dates".
      const days = c.dateFrom ? (c.dateTo ? (c.dateTo === c.dateFrom ? dayOf(c.dateFrom) : `${dayOf(c.dateFrom)} – ${dayOf(c.dateTo)}`) : `${dayOf(c.dateFrom)} onwards`)
        : `${dayOf(ymd(new Date()))} onwards`;
      nAt.title = `Video Edit videos in Airtable with Pub Date ${days}`;
      const from = s.fromBlock ? `the "${s.fromBlock}" table onwards` : 'today\'s table (added by the first Assign of the day)';
      nGs.title = `Videos assigned in ${from} of "${c.tab}"` + (c.dateFrom ? `, Pub Date ${days}` : '');
    } catch { if (ask === cntAsk && auto !== true) { paintCounts(null); $('#j1-left-note').textContent = 'could not count'; } }
    finally { if (ask === cntAsk) { dash.classList.remove('loading'); ref.busy(false); } }
  }
  // Until the new count is in, the button shows no number (never an old one).
  const refreshCounts = () => { cntAsk++; clearTimeout(cntTimer); dash.classList.add('loading'); ref.busy(true); runBtn.textContent = 'Assign videos'; cntTimer = setTimeout(loadCounts, 500); };
  document.addEventListener('auto-count', () => { if (!dash.classList.contains('loading')) { loadCounts(true); loadEditors(true); } });
  $('#j1-dates').addEventListener('datechange', refreshCounts);
  editor.addEventListener('change', refreshCounts);
  [base, table, tab, view, ffield, fvalue, group].forEach((x) => x.addEventListener('change', refreshCounts));
  $('#j1-dates').addEventListener('datechange', refreshEditors);
  [view, ffield, fvalue, group].forEach((x) => x.addEventListener('change', refreshEditors));
  mapBox.addEventListener('change', refreshEditors);
  base.addEventListener('change', refreshEditors);
  table.addEventListener('change', refreshEditors);

  $('#j1-preview').addEventListener('click', async () => {
    const out = $('#j1-result');
    if (previewToggle('j1')) return;
    try {
      const c = current();
      setBusy('j1', true, 'Reading Airtable and the sheet…');
      const p = await call('transfer.previewToSheet', c);
      const s = p.summary;
      show(out,
        s.add ? el('p', { class: 'done-line pending' }, `${s.add} new code${s.add === 1 ? '' : 's'} ready to assign.`) : null,
        dateChips(s.perDate, c),
        editorChips(s.perEditor),
        statLine([[c.revision ? 'revisions to send' : 'new codes to assign', s.add, 'hot'], [c.revision ? 'already in the latest block' : 'already in the sheet', s.duplicates], ['without a video code', s.emptyKey || null], ['older Pub Date (skipped)', s.old || null], ['other Pub Dates (skipped)', s.otherDates || null], ['other editors (skipped)', s.otherEditors || null], ['excluded editors (skipped)', s.excluded || null], ['found in Airtable', s.total]]),
        s.add && s.place === 'newBlock' ? el('p', { class: 'muted small' }, s.newDay ? `New day: a new "${s.title}" table is added at the bottom of "${c.tab}", and the videos go under it by editor.` : `They go under a new heading "${s.title}" with the column headers, at the bottom of "${c.tab}".`) : null,
        s.add && s.place === 'editors' ? el('div', { class: 'muted small place-note' },
          `Goes into the "${s.block || 'latest'}" block of "${c.tab}", under each editor's rows.`,
          ...s.editors.filter((e) => /new editor/.test(e)).map((e) => el('div', {}, `New editor — ${e.replace(/: new editor, /, ': ')}`))) : null,
        s.add ? el('div', { class: 'grid-wrap mini' }, el('table', { class: 'grid' },
          el('thead', {}, el('tr', {}, p.header.map((h) => el('th', {}, h)))),
          el('tbody', {}, p.sample.map((r) => el('tr', {}, r.map((v) => el('td', {}, el('div', { class: 'cell' }, v))))))))
          : el('p', { class: 'muted' }, c.revision ? 'No revisions to send for these choices.' : s.excluded ? 'Nothing new to assign for the editors you kept.' : 'Nothing new to assign — every video is already in the sheet.'),
        s.add > p.sample.length ? el('p', { class: 'muted small' }, `Showing the first ${p.sample.length} of ${s.add}.`) : null,
      );
      markResult('j1', 'preview');
    } catch (err) { fail(err); } finally { setBusy('j1', false); }
  });

  $('#j1-run').addEventListener('click', async () => {
    const out = $('#j1-result');
    try {
      const c = current();
      cntAsk++; clearTimeout(cntTimer); // the count on screen is about to change
      setBusy('j1', true);
      run.start('Reading Airtable and the sheet');
      run.read({ title: 'Reading Airtable', sub: 'Looking for new videos', pct: null });
      const r = await call('transfer.runToSheet', c);
      await run.end(r.done > 0 && !r.stopped);
      const word = `new code${r.done === 1 ? '' : 's'}`;
      show(out,
        el('p', { class: `done-line${r.stopped ? ' pending' : ''}` }, r.stopped ? `Stopped. ${r.done ? `Assigned ${r.done} of ${r.planned}` : 'Nothing was assigned'} in "${c.tab}". Press Assign again for the rest.` : r.done ? `Assigned ${r.done} ${word} in "${c.tab}".` : r.excluded ? 'No new codes to assign for the editors you kept.' : 'No new codes to assign — everything is already in the sheet.'),
        dateChips(r.perDate, c),
        editorChips(r.perEditor),
        statLine([['new codes assigned', r.done, 'ok'], ['skipped (already there)', r.duplicates], ['skipped (no video code)', r.emptyKey || null], ['skipped (excluded editors)', r.excluded || null], ['rows moved into Pub Date order', r.reordered || null]]));
      markResult('j1', 'run');
      toast(r.stopped ? `Stopped after ${r.done} of ${r.planned}.` : r.done ? `Assigned ${r.done} ${word} in "${c.tab}".` : 'Nothing new to assign.');
    } catch (err) { fail(err); } finally {
      setBusy('j1', false);
      if (run.on) await run.end();
      refreshCounts();
      document.dispatchEvent(new Event('sheet-changed')); // Copy links counts again too
    }
  });
  let dayTable = ''; // the day table being filled
  window.hub.onProgress?.((p) => {
    if (p.job !== 'j1' || !run.on) return;
    const plural = (n) => `${n} video${n === 1 ? '' : 's'}`;
    if (p.phase === 'plan') {
      dayTable = p.table ? `${p.table} table` : '';
      run.read({ title: 'Airtable read', sub: `${plural(p.found)} found`, val: 'Done', ok: true });
      if (!p.total) return;
      run.main(0, p.total);
      run.save({ title: p.newDay ? 'Adding a new table' : 'Saving to Google Sheets', sub: dayTable, pct: 0 });
    } else if (p.phase === 'table') { // a new day's table goes in as one piece
      run.canStop(false);
      run.who(`${plural(p.total)} into the new ${dayTable}`);
      run.main(0, 0);
      run.save({ title: 'Adding a new table', sub: dayTable, pct: null });
    } else if (p.phase === 'save') {
      if (p.editor) run.who([p.editor, p.code].filter(Boolean).join(', '));
      run.main(p.done, p.total);
      run.save({ title: 'Saving to Google Sheets', sub: dayTable, val: `${p.done} row${p.done === 1 ? '' : 's'}`, pct: Math.round((p.done / p.total) * 100) });
    } else if (p.phase === 'sort') {
      run.canStop(false);
      run.who('Putting the rows in Pub Date order');
    }
  });

  // Restore last setup.
  // Defaults: the team's sheet (this month's tab) and the Snapchat base → Videos.
  sheet.value = cfg.sheet || ((localStorage.getItem('teamSheet') || '') && 'https://docs.google.com/spreadsheets/d/' + (localStorage.getItem('teamSheet') || '') + '/edit');
  await onSheet(true);
  try {
    const bases = await getBases();
    const snap = bases.find((b) => b.id === (localStorage.getItem('teamBase') || '')) || bases.find((b) => /snapchat/i.test(b.name));
    fill(base, bases.map((b) => ({ value: b.id, label: b.name })), 'Pick a base', cfg.baseId || snap?.id);
    if (base.value) await onBase(true);
    save();
    loadEditors();
    refreshCounts();
  } catch (err) { fill(base, [], 'Connect Airtable in Settings'); }
  $('#job1').refreshTabs?.();
}

/* ----- Job 2: Sheets links (Final Video + Spotlight) → Airtable ----- */
// Counts per kind of link: story links (Final Video Link) and Spotlight links.
const kindName = (k) => (k.key === 'video' ? 'story links' : k.key === 'spot' ? 'Spotlight links' : `${k.label} links`);
const kindStats = (s, verb, cls) => [
  ...(s.kinds || []).map((k) => [`${kindName(k)} ${verb}`, k.count, k.count ? cls : '']),
  ['of them CM Sheet links', s.cmSpot || null],
  ['CM Sheets with an empty Final Video Links column (not sent)', s.cmEmpty || null],
  ['CM Sheets that could not be opened (not sent)', s.cmError || null, 'warn'],
  ['CM Sheet shows with no CM Sheet link in the row', s.cmMissing || null, 'warn'],
  ['Spotlight links held back (exceptions)', s.exceptSpot || null],
  ['story links held back (exceptions)', s.exceptStory || null],
];
const LINK_ROWS = [
  { key: 'video', label: 'Final Video Link', guess: [/final.*video/i, /video/i] },
  { key: 'spot', label: 'Spotlight Link', guess: [/spot\s*light/i] },
];
const guessName = (names, patterns) => {
  for (const re of patterns) { const hit = names.find((n) => re.test(n)); if (hit) return hit; }
  return '';
};

async function initJob2() {
  dateRange('j2');
  const cfg = jobCfg.load('j2');
  const saved = Object.fromEntries((cfg.links || []).map((l) => [l.key, l]));
  const sheet = $('#j2-sheet'), tab = $('#j2-tab'), skey = $('#j2-skey');
  const base = $('#j2-base'), table = $('#j2-table'), akey = $('#j2-akey');
  const overwrite = $('#j2-overwrite'), create = $('#j2-create');
  const sCol = (k) => $(`#j2-s-${k}`), aField = (k) => $(`#j2-a-${k}`);
  const skipSpot = $('#j2-skip-spot'), skipStory = $('#j2-skip-story');
  overwrite.checked = Boolean(cfg.overwrite);
  create.checked = Boolean(cfg.createMissing);
  skipSpot.value = cfg.skipSpot || '';
  skipStory.value = cfg.skipStory || '';

  const links = () => LINK_ROWS.map((r) => ({ key: r.key, label: r.label, sheetCol: sCol(r.key).value, field: aField(r.key).value }));
  const save = () => jobCfg.save('j2', {
    sheet: sheet.value.trim(), tab: tab.value, sheetKeyCol: skey.value,
    baseId: base.value, tableId: table.value, keyField: akey.value, links: links(),
    overwrite: overwrite.checked, createMissing: create.checked,
    skipSpot: skipSpot.value, skipStory: skipStory.value,
  });
  [skipSpot, skipStory].forEach((x) => x.addEventListener('input', save));

  async function onTab(keep) {
    if (!sheet.dataset.id || !tab.value) {
      fill(skey, [], '—');
      LINK_ROWS.forEach((r) => fill(sCol(r.key), [], '—'));
      return;
    }
    try {
      const header = await call('transfer.sheetColumns', sheet.dataset.id, tab.value);
      fill(skey, header, 'Pick a column', keep && cfg.sheetKeyCol ? cfg.sheetKeyCol : findCol(header, [/video\s*code/i, /code/i]) || header[0]);
      for (const r of LINK_ROWS) {
        fill(sCol(r.key), header, 'Skip', (keep && saved[r.key] && saved[r.key].sheetCol) || guessName(header, r.guess));
      }
    } catch (err) { fail(err); }
  }

  async function onTable(keep) {
    const t = (await getTables(base.value)).find((x) => x.id === table.value);
    if (!t) { fill(akey, [], '—'); LINK_ROWS.forEach((r) => fill(aField(r.key), [], '—')); return; }
    const names = t.fields.map((f) => f.name);
    const primary = t.fields.find((f) => f.id === t.primaryFieldId)?.name;
    const sameAsSheet = names.find((n) => n.toLowerCase() === skey.value.toLowerCase());
    fill(akey, names, 'Pick a field', findCol(names, [/^vid(eo)?\s*code$/i]) || (keep && cfg.keyField) || sameAsSheet || primary);
    const linkish = t.fields.filter((f) => ['url', 'singleLineText', 'multilineText', 'multipleAttachments'].includes(f.type)).map((f) => f.name);
    for (const r of LINK_ROWS) {
      fill(aField(r.key), linkish, 'Skip', (keep && saved[r.key] && saved[r.key].field) || guessName(linkish, r.guess));
    }
  }

  async function onBase(keep) {
    if (!base.value) { fill(table, [], '—'); return onTable(false); }
    try {
      const tables = await getTables(base.value);
      // Default to the Videos table (the one with Vid Code), where the links belong.
      const videos = tables.find((t) => /^videos?$/i.test(t.name) && t.fields.some((f) => /^vid(eo)?\s*code$/i.test(f.name)));
      fill(table, tables.map((t) => ({ value: t.id, label: t.name })), 'Pick a table', (keep && cfg.tableId) || videos?.id || '');
      await onTable(keep);
    } catch (err) { fail(err); }
  }

  sheet.addEventListener('change', async () => {
    const info = await loadSheet(sheet, tab);
    if (info) tab.value = thisMonthTab(info.tabs.map((t) => t.title)) || tab.value;
    await onTab(false); save(); refreshCounts();
  });
  tab.addEventListener('change', async () => { await onTab(false); save(); refreshCounts(); });
  base.addEventListener('change', async () => { await onBase(false); save(); refreshCounts(); });
  table.addEventListener('change', async () => { await onTable(false); save(); refreshCounts(); });
  [skey, akey, overwrite, create, ...LINK_ROWS.flatMap((r) => [sCol(r.key), aField(r.key)])].forEach((x) => x.addEventListener('change', save));

  const current = () => {
    if (!sheet.dataset.id || !tab.value) throw new Error('Paste the Google Sheets link and pick a tab.');
    if (!skey.value) throw new Error('Pick the match column in the sheet.');
    if (!base.value || !table.value || !akey.value) throw new Error('Pick the Airtable base, table and match field.');
    const l = links();
    const half = l.find((x) => Boolean(x.sheetCol) !== Boolean(x.field));
    if (half) throw new Error(`${half.label}: pick both the sheet column and the Airtable field, or set both to Skip.`);
    if (!l.some((x) => x.sheetCol && x.field)) throw new Error('Pick at least one link to copy.');
    return {
      spreadsheetId: sheet.dataset.id, tab: tab.value, sheetKeyCol: skey.value,
      baseId: base.value, tableId: table.value, keyField: akey.value, links: l,
      overwrite: overwrite.checked, createMissing: create.checked,
      skipSpot: exceptLines(skipSpot.value), skipStory: exceptLines(skipStory.value),
      ...dateRange('j2'),
    };
  };

  // Tab summaries (one line under each tab name).
  wireJobTabs('job2', {
    pick: () => $('#j2-dates .dp-sum')?.textContent || '',
    source: () => [sheet.title || 'Sheet', tab.value].filter(Boolean).join(' · '),
    target: () => [base.selectedOptions[0]?.textContent, table.selectedOptions[0]?.textContent].filter((x) => x && !/pick|—/i.test(x)).join(' · ') || 'Not set',
    links: () => LINK_ROWS.map((r) => `${r.key === 'video' ? 'story' : 'Spotlight'} ${sCol(r.key).value && aField(r.key).value ? '✓' : 'skip'}`).join(' · '),
    except: () => {
      const a = exceptLines(skipSpot.value).length, b = exceptLines(skipStory.value).length;
      return a || b ? `${a} Spotlight · ${b} story` : 'None';
    },
  });

  // Dashboard: links left to copy, copied into Airtable, and how many the sheet has.
  // While its card is closed only the quick numbers are read; the CM Sheets wait until it is opened.
  const dash = $('#j2-dash'), nAt = $('#j2-n-at'), nGs = $('#j2-n-gs'), runBtn = $('#j2-run'), note = $('#j2-left-note');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  let cntTimer = 0, cntAsk = 0, cntReady = false, cntStale = true, cntAt = 0, running = false, fresh = false;
  const ref = refreshButton('j2', () => { fresh = true; refreshCounts(); });
  const run = makeRun('j2', 'Copying links');
  const isShut = () => $('#job2').classList.contains('shut');
  function paintCounts(s) {
    const t = s && s.tally;
    const total = t ? t.left + t.same + t.kept + t.missing : 0;
    const skipped = t ? t.kept + t.missing : 0;
    const wait = t ? s.cmPending : 0; // Spotlight links whose CM Sheet is not opened yet
    $('#j2-left').textContent = t ? String(t.left) : '\u2013';
    setBadge($('#j2-bdg'), t ? t.left : 0);
    $('#j2-short').textContent = !t ? 'Not counted' : t.left ? `${plural(t.left, 'link')} left to copy` : !total ? 'No links in today\u2019s table yet' : wait ? `${plural(wait, 'CM Sheet')} to check` : 'All copied';
    note.textContent = !t || t.left ? (t && t.left === 1 ? 'link left to copy' : 'links left to copy') : wait ? 'left so far' : !total ? 'no links for this pick' : skipped ? `none left, ${skipped} skipped` : 'all copied';
    nAt.textContent = t ? `${t.same} copied to Airtable${wait ? `, checking ${plural(wait, 'CM Sheet')}…` : ''}` : '';
    nGs.textContent = t ? `${total} in ${s.table ? `the ${s.table} table` : 'all tables'}` : '';
    dash.title = !t ? '' : [
      t.kept ? `${plural(t.kept, 'link')} skipped: Airtable already has a different link (Settings \u2192 Links \u2192 Replace links).` : '',
      t.missing ? `${plural(t.missing, 'link')} skipped: the video code was not found in Airtable.` : '',
      s.cmEmpty ? `${plural(s.cmEmpty, 'Spotlight link')} not counted: the CM Sheet is still empty.` : '',
      s.cmError ? `${plural(s.cmError, 'Spotlight link')} not counted: the CM Sheet could not be opened.` : '',
    ].filter(Boolean).join('\n');
    $('#j2-dash-bar').style.width = total ? `${(t.same / total) * 100}%` : '0%';
    dash.classList.toggle('full', Boolean(total && !wait && t.same === total));
    runBtn.textContent = t && t.left && !wait ? `Copy ${plural(t.left, 'link')}` : 'Copy links';
  }
  async function loadCounts(auto) {
    const ask = ++cntAsk;
    cntStale = false;
    const done = () => { dash.classList.remove('loading'); ref.busy(false); };
    let c;
    try { c = { ...current(), quiet: true, fresh }; } catch (err) { if (auto === true) return; paintCounts(null); nAt.textContent = err.message; done(); return; }
    fresh = false;
    try {
      // First what is quick to read (the sheet and Airtable), then the CM Sheets one by one.
      let s = (await call('transfer.previewToAirtable', { ...c, skipCm: true })).summary;
      if (ask !== cntAsk) return;
      paintCounts(s); ref.stamp(); done(); cntAt = Date.now();
      if (!s.cmPending) return;
      if (isShut()) { cntStale = true; return; } // the CM Sheets are checked once this card is opened
      s = (await call('transfer.previewToAirtable', c)).summary;
      if (ask === cntAsk) { paintCounts(s); ref.stamp(); cntAt = Date.now(); }
    } catch (err) {
      if (ask !== cntAsk || /superseded/.test(err.message)) return;
      if (auto === true) { cntStale = true; return; }
      paintCounts(null); note.textContent = 'could not count'; nAt.textContent = err.message; done();
    }
  }
  // Until the new count is in, the button shows no number (never an old one).
  function refreshCounts() {
    cntAsk++; cntStale = true; clearTimeout(cntTimer);
    dash.classList.add('loading'); ref.busy(true); runBtn.textContent = 'Copy links';
    if ($('#j2-left').textContent === '\u2013') nAt.textContent = 'Counting\u2026';
    if (cntReady && !running) cntTimer = setTimeout(loadCounts, isShut() ? 1500 : 500); // Assign counts first
  }
  document.addEventListener('auto-count', () => { if (cntReady && !running && !dash.classList.contains('loading')) { clearTimeout(cntTimer); cntTimer = setTimeout(() => loadCounts(true), 1500); } });
  $('#job2').addEventListener('job-open', () => { if (cntStale || Date.now() - cntAt > 60000) refreshCounts(); });
  $('#j2-dates').addEventListener('datechange', refreshCounts);
  document.addEventListener('sheet-changed', refreshCounts);
  $('#job2').addEventListener('change', (e) => { if (e.target.matches('select, input[type="checkbox"], textarea, #j2-sheet')) refreshCounts(); });

  $('#j2-preview').addEventListener('click', async () => {
    const out = $('#j2-result');
    if (previewToggle('j2')) return;
    try {
      const c = current();
      cntAsk++; clearTimeout(cntTimer); cntStale = true; // the preview counts too
      setBusy('j2', true, 'Reading the sheet and Airtable…');
      const p = await call('transfer.previewToAirtable', c);
      const s = p.summary;
      paintCounts(s); ref.stamp(); ref.busy(false); dash.classList.remove('loading'); cntAt = Date.now(); cntStale = false;
      show(out,
        statLine(kindStats(s, 'to upload', 'hot')),
        statLine([['links to copy', s.links, 'hot'], ['records to update', s.records], ['new records', c.createMissing ? s.create : null, 'hot'],
          ['already correct', s.tally.same], ['different link kept', s.kept || null], ['no match in Airtable', s.notFound || null, s.notFound ? 'warn' : ''],
          ['rows without links', s.noLink || null], ['other Pub Dates (skipped)', s.otherDates || null]]),
        p.lines.length ? el('div', { class: 'grid-wrap mini' }, el('table', { class: 'grid' },
          el('thead', {}, el('tr', {}, el('th', {}, c.keyField), el('th', {}, 'Link'), el('th', {}, 'Now in Airtable'), el('th', {}, 'Will become'))),
          el('tbody', {}, p.lines.map((u) => el('tr', {}, el('td', {}, el('div', { class: 'cell' }, u.key)), el('td', {}, el('div', { class: 'cell' }, u.label)),
            el('td', { class: 'ro' }, el('div', { class: 'cell' }, u.from || '(empty)')), el('td', {}, el('div', { class: 'cell' }, u.to)))))))
          : el('p', { class: 'muted' }, 'No links to copy — Airtable is up to date.'),
        s.links > p.lines.length ? el('p', { class: 'muted small' }, `Showing the first ${p.lines.length} of ${s.links}.`) : null,
        p.notFound.length ? el('p', { class: 'muted small' }, `Not found in Airtable${c.createMissing ? ' (will be added)' : ''}: ${p.notFound.join(', ')}${s.notFound > p.notFound.length ? ' …' : ''}`) : null,
      );
      markResult('j2', 'preview');
    } catch (err) { fail(err); } finally { setBusy('j2', false); if (cntStale) refreshCounts(); }
  });

  $('#j2-run').addEventListener('click', async () => {
    const out = $('#j2-result');
    try {
      const c = current();
      running = true; refreshCounts(); // the old count is out of date; counted again when done
      setBusy('j2', true);
      run.start('Reading the sheet and Airtable');
      run.read({ title: 'Reading the sheet', sub: 'Matching the codes in Airtable', pct: null });
      const r = await call('transfer.runToAirtable', c);
      await run.end(r.done > 0 && !r.stopped);
      const uploaded = (r.kinds || []).filter((k) => k.count).map((k) => `${k.count} ${kindName(k)}`);
      const head = r.stopped
        ? `Stopped. ${uploaded.length ? `Uploaded ${uploaded.join(' and ')}` : 'Nothing was uploaded'} (${r.done} of ${r.planned} records) before stopping.`
        : (r.done ? `Uploaded ${uploaded.join(' and ')} to Airtable.` : 'Nothing to upload — Airtable is up to date.');
      show(out,
        el('p', { class: `done-line${r.stopped ? ' pending' : ''}` }, head),
        statLine(kindStats(r, 'uploaded', 'ok')),
        statLine([['links copied in total', r.links + (c.createMissing ? (r.kinds || []).reduce((n, k) => n + k.created, 0) : 0), 'ok'], ['records updated', r.records], ['new records', c.createMissing ? r.create : null, 'ok'],
          ['already correct', r.tally.same], ['no match', c.createMissing ? null : (r.notFound || null), 'warn']]));
      markResult('j2', 'run');
      toast(r.stopped ? `Stopped after ${r.done} of ${r.planned} records.` : (r.done ? `Uploaded ${uploaded.join(' and ')} to Airtable.` : 'Nothing to copy — Airtable is up to date.'));
    } catch (err) { fail(err); } finally { setBusy('j2', false); if (run.on) await run.end(); if (running) { running = false; refreshCounts(); } }
  });

  let dayTable = '';
  window.hub.onProgress?.(({ job, phase, done, total, quiet, links: n, table: t, code }) => {
    if (job !== 'j2') return;
    if (quiet) { nAt.textContent = nAt.textContent.replace(/, checking .*$/, `, checking CM Sheets ${done} of ${total}`); return; }
    if (phase === 'cm' && !run.on) { $('#j2-status').textContent = `Checking CM sheets… ${done} of ${total}`; return; } // Preview
    if (!run.on) return;
    if (phase === 'cm') { run.who('Checking which CM Sheets are filled in'); run.read({ title: 'Checking CM Sheets', sub: `${done} of ${total}`, pct: total ? Math.round((done / total) * 100) : null }); return; }
    if (phase === 'plan') {
      dayTable = t ? `From the ${t} table` : 'From all tables';
      run.read({ title: 'Sheet and Airtable read', sub: `${plural(n, 'link')} to copy`, val: 'Done', ok: true });
    }
    if (!total) return;
    if (code) run.who(code);
    run.main(done, total);
    run.save({ title: 'Saving to Airtable', sub: dayTable, val: plural(done, 'video'), pct: Math.round((done / total) * 100) });
  });

  // Defaults: the team's sheet, this month's tab, the Snapchat base.
  sheet.value = cfg.sheet || ((localStorage.getItem('teamSheet') || '') && 'https://docs.google.com/spreadsheets/d/' + (localStorage.getItem('teamSheet') || '') + '/edit');
  const info = await loadSheet(sheet, tab, cfg.tab);
  if (info && !cfg.tab) tab.value = thisMonthTab(info.tabs.map((t) => t.title)) || tab.value;
  if (info) await onTab(true);
  try {
    const bases = await getBases();
    const snap = bases.find((b) => b.id === (localStorage.getItem('teamBase') || '')) || bases.find((b) => /snapchat/i.test(b.name));
    fill(base, bases.map((b) => ({ value: b.id, label: b.name })), 'Pick a base', cfg.baseId || snap?.id);
    if (base.value) await onBase(true);
    save();
  } catch (err) { fill(base, [], 'Connect Airtable in Settings'); }
  $('#job2').refreshTabs?.();
  cntReady = true;
  refreshCounts();
}

/* ---------- Counting by itself: new codes in Airtable, new links in the sheet ---------- */
// Every 2 minutes while Copy data is on screen, and right away when you come back to the app.
// It only reads. It waits while a job runs or you are picking something.
const AUTO_EVERY = 120000, AUTO_BACK = 20000;
let autoAt = Date.now();
function autoCount(after) {
  if (!document.body.classList.contains('phone')) return; // phone only: the laptop counts when asked
  if (document.hidden || Date.now() - autoAt < after || !$('#view-copy').classList.contains('active')) return;
  if ($('#stack').classList.contains('running') || $('#j1-run').disabled || $('#j2-run').disabled) return;
  if ($('#stack .dp-pop:not([hidden])') || document.activeElement?.matches('#stack select, #stack input, #stack textarea')) return;
  autoAt = Date.now();
  document.dispatchEvent(new Event('auto-count'));
}
setInterval(() => autoCount(AUTO_EVERY), 10000);
const autoBack = () => autoCount(AUTO_BACK);
document.addEventListener('visibilitychange', autoBack);
window.addEventListener('pageshow', autoBack);
window.addEventListener('focus', autoBack);
window.addEventListener('online', autoBack);

/* ---------- Job 3: Find spotlights (Google Drive, read only) ---------- */
function initJob3() {
  const codesBox = $('#j3-codes'), runBtn = $('#j3-run'), folderBtn = $('#j3-folder');
  const status = $('#j3-status'), result = $('#j3-result'), outBtns = $('.j3-out');
  const prog = $('#j3-progress'), bar = $('#j3-bar');
  let out = [], mode = 'sl';
  codesBox.value = localStorage.getItem('j3-codes') || '';
  codesBox.addEventListener('input', () => localStorage.setItem('j3-codes', codesBox.value));

  const link = (url, label, title) => el('a', { href: url, target: '_blank', title: title || url }, label);
  const dash = () => el('span', { class: 'muted' }, '—');
  function render() {
    const sl = mode === 'sl';
    const rows = out.map((r, i) => {
      let cell = dash();
      if (sl && r.items?.length) cell = el('div', { class: 'sl-list' }, r.items.map((it) => el('div', { class: 'sl' }, el('span', { class: 'sl-chip' }, it.label), link(it.url, it.name, it.url))));
      else if (!sl && r.url) cell = link(r.url, r.url, `${r.folder || ''} / ${r.spot || ''}`);
      const st = r.waiting ? 'wait' : r.url ? 'ok' : r.error ? 'err' : 'miss';
      return el('tr', {},
        el('td', { class: 'muted' }, String(i + 1)),
        el('td', {}, el('b', {}, r.code)),
        el('td', {}, cell),
        el('td', {}, typeof r.count === 'number' ? el('span', { class: 'cnt' }, String(r.count)) : dash()),
        el('td', { class: `st ${st}` }, r.status));
    });
    result.replaceChildren(out.length ? el('table', { class: 'sp-table' },
      el('tr', {}, el('th', {}, '#'), el('th', {}, 'Code'), el('th', {}, sl ? 'Spotlights' : 'SL Folder'), el('th', {}, 'Count'), el('th', {}, 'Status')), rows) : '');
  }
  function summary() {
    const found = out.filter((r) => r.url).length;
    const total = out.reduce((n, r) => n + (r.items || []).length, 0);
    return mode === 'sl' ? `${total} spotlight${total === 1 ? '' : 's'} across ${found} of ${out.length} codes` : `${found} of ${out.length} SL folders found`;
  }

  // Last results come back when the tab is opened again.
  try {
    const last = JSON.parse(localStorage.getItem('j3-last') || 'null');
    if (last?.out?.length) {
      ({ out, mode } = last);
      render();
      status.textContent = `${summary()} · last search`;
      outBtns.hidden = !out.some((r) => r.url);
    }
  } catch { /* nothing saved */ }

  async function run(m) {
    const codes = codesBox.value.split(/\r?\n/).map((c) => c.trim()).filter(Boolean);
    if (!codes.length) { codesBox.focus(); return toast('Paste at least one video code.', true); }
    mode = m;
    runBtn.disabled = folderBtn.disabled = true;
    (m === 'sl' ? runBtn : folderBtn).classList.add('busy');
    outBtns.hidden = true; prog.hidden = false; bar.style.width = '0%';
    out = codes.map((code) => ({ code, status: 'Waiting…', waiting: true }));
    render();
    const find = (code) => call(m === 'sl' ? 'drive.findSpotlights' : 'drive.findFolder', code).catch((e) => ({ code, status: e.message, error: true }));
    let next = 0, done = 0;
    // 4 codes at a time; results stay in the pasted order.
    const worker = async () => {
      while (next < codes.length) {
        const k = next++;
        out[k] = await find(codes[k]);
        done++;
        status.textContent = `Searching Drive… ${done} of ${codes.length}`;
        bar.style.width = `${Math.round((done / codes.length) * 100)}%`;
        render();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    status.textContent = summary();
    const authErr = out.find((r) => r.error && /Drive access|Drive API|not connected|expired/i.test(r.status));
    if (authErr) toast(authErr.status, true);
    const needDrive = out.some((r) => r.error && /Drive access|expired/i.test(r.status));
    connectBtn.hidden = !needDrive;
    if (needDrive) status.textContent = 'Click Connect Drive, allow access in your browser, then search again.';
    else localStorage.setItem('j3-last', JSON.stringify({ out, mode }));
    runBtn.disabled = folderBtn.disabled = false;
    runBtn.classList.remove('busy'); folderBtn.classList.remove('busy');
    prog.hidden = true;
    outBtns.hidden = !out.some((r) => r.url);
  }
  runBtn.addEventListener('click', () => run('sl'));
  folderBtn.addEventListener('click', () => run('folder'));
  // One-time: sign in again with the saved Client ID so Google also allows read-only Drive.
  const connectBtn = $('#j3-connect');
  connectBtn.addEventListener('click', async () => {
    connectBtn.disabled = true;
    status.textContent = 'Finish in your browser: pick your account and click Allow…';
    try {
      await call('google.reconnect');
      connectBtn.hidden = true;
      toast('Drive connected ✓ Searching again…');
      run(mode);
    } catch (e) { fail(e); status.textContent = ''; }
    finally { connectBtn.disabled = false; }
  });

  // One line per code (blanks kept so rows line up with the sheet); SL 1, SL 2 … tab-separated into columns.
  $('#j3-copy').addEventListener('click', async () => {
    const text = out.map((r) => (mode === 'sl' ? (r.items || []).map((it) => it.url).join('\t') : r.url || '')).join('\n');
    try { await call('app.copy', text); toast('Copied — one line per code, blanks kept so rows stay in order.'); } catch (e) { fail(e); }
  });
  $('#j3-csv').addEventListener('click', async () => {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    let lines;
    if (mode === 'sl') {
      lines = ['Code,Spotlight,Name,Link,Count,Status'];
      out.forEach((r) => (r.items?.length ? r.items : [null]).forEach((it) =>
        lines.push([r.code, it?.label, it?.name, it?.url, r.count, r.status].map(q).join(','))));
    } else {
      lines = ['Code,SL Folder link,Count,Status', ...out.map((r) => [r.code, r.url, r.count, r.status].map(q).join(','))];
    }
    try { if (await call('app.saveCsv', lines.join('\r\n'), mode === 'sl' ? 'spotlights.csv' : 'sl-folders.csv')) toast('CSV saved.'); } catch (e) { fail(e); }
  });
}
// The stacked cards: click one to bring it to the front; the others fold up. Fixed while a job runs.
function wireStack() {
  const stack = $('#stack'), cards = [$('#job1'), $('#job2')];
  const idle = () => !stack.classList.contains('running');
  cards.forEach((card) => card.addEventListener('click', () => {
    if (!idle() || !card.classList.contains('shut')) return;
    cards.forEach((x) => {
      x.classList.toggle('shut', x !== card);
      x.querySelector('.fc-open').setAttribute('aria-expanded', String(x === card));
    });
    card.dispatchEvent(new Event('job-open'));
  }));
  $('#go-spot').addEventListener('click', () => { if (idle()) showView('spotlights'); });
}
async function initCopy() {
  wireStack();
  await Promise.all([initJob1(), initJob2()]);
}
