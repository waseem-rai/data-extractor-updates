/* Lock screen, Team access (owner) and Update / Publish update. PC only. Uses $, el, call, toast, fail from app.js. */
const daysLeft = (exp) => { const d = Math.ceil((exp - Date.now()) / 86400000); return d <= 0 ? 'key ran out' : d === 1 ? '1 day left' : `${d} days left`; };
const whenText = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const copyIt = async (text, msg) => { try { await call('app.copy', text); toast(msg); } catch (e) { fail(e); } };
// While something runs the button is off and says so.
async function working(btn, text, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = text;
  try { return await fn(); } catch (e) { fail(e); return undefined; } finally { btn.disabled = false; btn.textContent = old; }
}

/* ----- lock screen (a member's copy without a working key) ----- */
function showGate(a) {
  const old = $('#gate');
  if (old && old.dataset.why === a.why) return; // keep what is being typed
  const msg = {
    expired: 'Your key ran out. Ask the owner to renew it. This screen then goes away by itself.',
    clock: "This computer's date looks wrong. Set the correct date, then open the app again.",
    device: "Your key is for a different computer. Send the owner this computer's code.",
    off: 'The owner turned off this key.',
  }[a.why] || "Send this computer's code to the owner. They send back a short key; type it below.";
  const input = el('input', { id: 'gate-key', type: 'text', maxlength: 12, placeholder: 'K7MQ-4XRT', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Your key' });
  const err = el('p', { class: 'gate-err', role: 'alert' });
  const go = el('button', { type: 'submit', class: 'btn primary' }, 'Unlock');
  input.addEventListener('input', () => {
    const k = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    input.value = k.length > 4 ? `${k.slice(0, 4)}-${k.slice(4)}` : k;
    err.textContent = '';
  });
  const form = el('form', { class: 'gate-card' },
    el('img', { src: '../assets/icon.svg', alt: '', class: 'logo' }),
    el('h1', {}, a.name ? `Welcome ${a.name}` : 'Welcome'),
    el('p', { class: 'muted' }, msg),
    el('div', { class: 'gate-code' }, el('span', { class: 'muted small' }, "This computer's code"), el('b', {}, a.device),
      el('button', { type: 'button', class: 'btn small', onclick: () => copyIt(a.device, 'Code copied. Send it to the owner.') }, 'Copy')),
    el('div', { class: 'row' }, input, go), err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    go.disabled = true; go.textContent = 'Checking…'; err.textContent = '';
    try { await call('team.enterKey', input.value); location.reload(); } catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = 'Unlock'; input.focus(); }
  });
  if (old) old.remove();
  document.body.append(el('div', { id: 'gate', 'data-why': a.why }, form));
  input.focus();
}

/* ----- Team access (owner) ----- */
function initTeam() {
  const listBox = $('#team-list');
  const refresh = async () => { try { draw(await call('team.list')); } catch (e) { fail(e); } };
  // The key, large enough to read out, with a Copy button.
  const keyBox = (name, key, text) => el('div', { class: 'team-key' }, el('b', {}, key),
    el('button', { type: 'button', class: 'btn small primary', onclick: () => copyIt(key, `${name}'s key copied.`) }, 'Copy key'), el('span', { class: 'muted small' }, text));

  function draw(items, open = {}) {
    $('#team-count').textContent = items.length ? String(items.length) : '';
    listBox.replaceChildren(...(items.length ? items.map((m) => person(m, open[m.name])) : [el('p', { class: 'muted small' }, 'Nobody yet. Add the first person above.')]));
  }
  function person(m, openWith) {
    const extra = el('div', { class: 'team-extra' }, openWith || null);
    const known = m.free || m.device, live = m.key && m.exp > Date.now();
    const btn = (text, onclick, cls = '') => el('button', { type: 'button', class: `btn small ${cls}`, onclick }, text);
    const redraw = async (box) => draw(await call('team.list'), { [m.name]: box });
    const askCode = () => {
      const code = el('input', { type: 'text', maxlength: 20, placeholder: 'ABCD-1234-EF56', spellcheck: 'false', 'aria-label': `${m.name}'s computer code` });
      const ok = el('button', { type: 'submit', class: 'btn small primary' }, 'Approve');
      const f = el('form', { class: 'row' }, code, ok, el('span', { class: 'muted small' }, `The code ${m.name}'s copy shows when it opens.`));
      f.addEventListener('submit', (e) => {
        e.preventDefault();
        working(ok, 'Approving…', async () => { const r = await call('team.approve', m.name, code.value); await redraw(keyBox(m.name, r.key, `Send this to ${m.name}. It only works on that computer.`)); });
      });
      extra.replaceChildren(f); code.focus();
    };
    const zip = btn('Make zip', () => working(zip, 'Making zip (about a minute)…', async () => {
      const r = await call('team.zip', m.name);
      await redraw(el('p', { class: 'muted small' }, `Ready: Desktop › TEAM ACCESS › ${r.file} (${r.mb} MB). `, r.keyed ? 'The key is already inside, so it opens straight away.' : `When ${m.name} opens it, it shows a code. Click Approve computer and enter it.`));
    }), known ? '' : 'primary');
    const zipMine = btn('Zip with my sign-ins', () => working(zipMine, 'Making zip (about a minute)…', async () => {
      const r = await call('team.zip', m.name, true);
      const k = known ? await call('team.key', m.name) : null;
      await redraw(el('div', {}, el('p', { class: 'muted small' }, `Ready: Desktop › TEAM ACCESS › ${r.file} (${r.mb} MB). Your Airtable token and Google Client ID are inside, locked with ${m.name}'s key. `,
        known ? 'Send the key in a separate message.' : `When ${m.name} opens it, it shows a code. Click Approve computer and enter it.`), k ? keyBox(m.name, k.key, `They type this once.`) : null));
    }));
    zipMine.title = 'Also puts in your Airtable token and Google Client ID. They sign in to Google with their own account.';
    const key = btn(live ? 'Show key' : 'Get key', () => working(key, 'Getting key…', async () => { const r = await call('team.key', m.name); await redraw(keyBox(m.name, r.key, m.free ? 'Works on any computer.' : 'Works on their approved computer only.')); }));
    const more = btn('Renew 30 days', () => working(more, 'Renewing…', async () => { await call('team.renew', m.name); toast(`${m.name}'s key now lasts 30 days from today.`); await refresh(); }));
    more.title = 'Starts a new 30 days from today. Their key stays the same and their copy picks it up by itself.';
    const drop = btn('Remove', () => {
      const yes = btn(`Remove ${m.name}`, () => working(yes, 'Removing…', async () => { await call('team.remove', m.name); toast(`${m.name} removed.`); await refresh(); }), 'danger');
      extra.replaceChildren(el('div', { class: 'row' }, el('span', { class: 'muted small' }, `${m.name}'s copy will lock the next time it is online. If it had your sign-ins, also make a new Airtable token.`), yes, btn('Cancel', () => extra.replaceChildren())));
    }, 'danger');
    return el('div', { class: 'team-row' },
      el('div', { class: 'team-top' }, el('b', {}, m.name),
        el('span', { class: `badge${live ? ' on' : ''}` }, live ? daysLeft(m.exp) : !known ? 'Computer not approved' : m.key ? 'Key ran out' : 'No key yet'),
        el('span', { class: 'muted small team-dev' }, m.free ? 'Any computer' : m.device)),
      el('div', { class: 'row team-btns' }, zip, zipMine, known ? key : btn('Approve computer', askCode), live ? more : null, known ? btn(m.free ? 'Only one computer' : 'Change computer', askCode) : null, drop),
      extra);
  }
  $('#team-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#team-name');
    try { const r = await call('team.add', input.value); input.value = ''; await refresh(); toast(`${r.name} added. Make their zip and send it.`); } catch (x) { fail(x); }
  });
  refresh();
}

/* ----- Update (member) / Publish update (owner) ----- */
const upd = { last: null, busy: false };
function drawUpdate(u, error) {
  upd.last = u || upd.last;
  const b = $('#side-update'), s = upd.last || {};
  b.classList.toggle('waiting', Boolean(s.waiting));
  b.querySelector('.side-text').textContent = s.owner ? 'Publish update' : s.waiting ? 'Update ready' : 'Update';
  const note = $('#upd-note'), go = $('#upd-go');
  $('#upd-title').textContent = s.owner ? 'Publish update' : 'Update';
  if (upd.busy) return;
  go.textContent = s.owner ? 'Publish to team' : 'Update now';
  go.disabled = Boolean(error && !s.owner) || (s.owner ? !s.canPublish : !s.waiting);
  note.classList.toggle('bad', Boolean(error));
  const at = s.at ? ` Last published ${whenText(s.at)}.` : '';
  note.textContent = error || (s.owner
    ? (!s.canPublish ? 'The GitHub key saved in Data Extractor was not found on this computer, so it can\'t publish.'
      : !s.at ? 'Nothing is published yet. Publishing sends this version to your team.'
        : s.waiting ? `You have a newer version than your team.${at}` : `Your team can get the newest version.${at}`)
    : s.waiting ? 'A new version is ready. The app closes and opens again by itself.' : `You have the newest version.${at}`);
}
async function checkUpdate() {
  if (upd.busy) return;
  try {
    const u = await call('team.check');
    if (u.locked) return void showGate(await call('team.status'));
    if ($('#gate')) return void location.reload(); // the owner renewed it while the lock screen was showing
    drawUpdate(u);
  } catch (e) { drawUpdate(null, e.message); }
}
async function goUpdate() {
  const go = $('#upd-go'), owner = upd.last?.owner;
  upd.busy = true; go.disabled = true; go.textContent = owner ? 'Publishing…' : 'Updating…';
  $('#upd-note').classList.remove('bad');
  $('#upd-note').textContent = owner ? 'Sending the new version. This can take a minute.' : 'Downloading the new version…';
  let error = '';
  try {
    const r = await call(owner ? 'team.publish' : 'team.update');
    if (!owner) return; // the app is opening again
    toast('Published. Your team can update now.');
  } catch (e) { error = e.message; }
  upd.busy = false;
  if (error) drawUpdate(null, error); else checkUpdate();
}

/* Called before the app starts. True = locked, so nothing else loads. */
async function teamStart() {
  if (window.hub.phone) return false;
  const a = await call('team.status');
  setInterval(checkUpdate, a.role === 'locked' ? 30000 : 300000);
  if (a.role === 'locked') { showGate(a); checkUpdate(); return true; }
  $('#nav-team').hidden = a.role !== 'owner';
  $('#side-update').hidden = false;
  $('#side-update').addEventListener('click', () => { $('#upd-box').showModal(); if (!upd.last) $('#upd-note').textContent = 'Checking…'; checkUpdate(); });
  $('#upd-close').addEventListener('click', () => $('#upd-box').close());
  $('#upd-go').addEventListener('click', goUpdate);
  checkUpdate();
  return false;
}
