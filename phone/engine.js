(() => {
const __defs = {};
__defs["airtable"] = function (module, exports, require) {
// Airtable Web API client (personal access token).
const store = require('./store');

const API = 'https://api.airtable.com/v0';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, url, body, attempt = 0) {
  const token = store.getSecret('airtableToken');
  if (!token) throw new Error('Airtable is not connected. Add your token in Settings.');
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  // Airtable allows 5 requests a second; wait and retry when it says slow down.
  if (res.status === 429 && attempt < 5) {
    await sleep(2000 * (attempt + 1));
    return call(method, url, body, attempt + 1);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const msg = data.error?.message || data.error?.type || data.error || res.statusText;
    throw new Error(`Airtable: ${msg}`);
  }
  return data;
}

async function listBases() {
  const bases = [];
  let offset;
  do {
    const q = offset ? `?offset=${encodeURIComponent(offset)}` : '';
    const data = await call('GET', `${API}/meta/bases${q}`);
    bases.push(...data.bases);
    offset = data.offset;
  } while (offset);
  return bases.map((b) => ({ id: b.id, name: b.name }));
}

async function listTables(baseId) {
  const data = await call('GET', `${API}/meta/bases/${baseId}/tables`);
  return data.tables.map((t) => ({
    id: t.id,
    name: t.name,
    primaryFieldId: t.primaryFieldId,
    views: (t.views || []).map((v) => ({ id: v.id, name: v.name })),
    fields: t.fields.map((f) => ({
      id: f.id,
      name: f.name,
      type: f.type,
      choices: f.options?.choices?.map((c) => c.name) || null,
    })),
  }));
}

// Loads up to `max` records, following Airtable's 100-per-page paging.
async function listRecords(baseId, tableId, max = 2000, opts = {}) {
  const records = [];
  let offset;
  do {
    const params = new URLSearchParams({ pageSize: '100' });
    if (offset) params.set('offset', offset);
    if (opts.view) params.set('view', opts.view);
    if (opts.formula) params.set('filterByFormula', opts.formula);
    for (const f of opts.fields || []) params.append('fields[]', f);
    // Display text for every field (names of linked records, people, lookups) — what you see in Airtable.
    if (opts.asText) {
      params.set('cellFormat', 'string');
      params.set('timeZone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
      params.set('userLocale', 'en-us');
    }
    const data = await call('GET', `${API}/${baseId}/${tableId}?${params}`);
    records.push(...data.records);
    offset = data.offset;
  } while (offset && records.length < max);
  return { records, more: Boolean(offset) };
}

async function updateRecord(baseId, tableId, recordId, fields) {
  const data = await call('PATCH', `${API}/${baseId}/${tableId}`, {
    records: [{ id: recordId, fields }],
    typecast: true,
  });
  return data.records[0];
}

async function createRecord(baseId, tableId, fields) {
  const data = await call('POST', `${API}/${baseId}/${tableId}`, {
    records: [{ fields }],
    typecast: true,
  });
  return data.records[0];
}

async function deleteRecord(baseId, tableId, recordId) {
  await call('DELETE', `${API}/${baseId}/${tableId}/${recordId}`);
  return true;
}

// Bulk writes: Airtable takes 10 records per request.
async function updateRecords(baseId, tableId, updates, onProgress) {
  let done = 0;
  for (let i = 0; i < updates.length; i += 10) {
    await call('PATCH', `${API}/${baseId}/${tableId}`, { records: updates.slice(i, i + 10), typecast: true });
    done += updates.slice(i, i + 10).length;
    onProgress?.(done);
    await sleep(220);
  }
  return done;
}

async function createRecords(baseId, tableId, fieldsList, onProgress) {
  let done = 0;
  for (let i = 0; i < fieldsList.length; i += 10) {
    const chunk = fieldsList.slice(i, i + 10).map((fields) => ({ fields }));
    await call('POST', `${API}/${baseId}/${tableId}`, { records: chunk, typecast: true });
    done += chunk.length;
    onProgress?.(done);
    await sleep(220);
  }
  return done;
}

// Comments on one record, oldest first (the token needs the data.recordComments:read permission).
// @mentions come back as @[usr…]; they are swapped for the person's name.
async function listComments(baseId, tableId, recordId) {
  const out = [];
  let offset;
  do {
    const params = new URLSearchParams({ pageSize: '100' });
    if (offset) params.set('offset', offset);
    let data;
    try {
      data = await call('GET', `${API}/${baseId}/${tableId}/${recordId}/comments?${params}`);
    } catch (err) {
      if (/permission|scope|not authorized|forbidden/i.test(err.message)) {
        throw new Error('Your Airtable token can\'t read comments. Edit the token on airtable.com/create/tokens, add the "data.recordComments:read" scope, and save.');
      }
      throw err;
    }
    for (const c of data.comments || []) {
      const names = c.mentioned || {};
      const text = String(c.text || '').replace(/@\[(usr\w+|ugp\w+)\]/g, (m, id) => `@${names[id]?.displayName || names[id]?.email || 'someone'}`);
      out.push({ id: c.id, author: c.author?.name || c.author?.email || 'Someone', text, createdTime: c.createdTime, edited: c.lastUpdatedTime || null });
    }
    offset = data.offset;
  } while (offset);
  return out.sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)));
}

async function test() {
  const bases = await listBases();
  return `Connected. ${bases.length} base(s) visible.`;
}

module.exports = { listBases, listTables, listRecords, listComments, updateRecord, createRecord, deleteRecord, updateRecords, createRecords, test };

};
__defs["sheets"] = function (module, exports, require) {
// Google Sheets API, signed in as you with your own Client ID (see google-auth.js).
// It opens every sheet your Google account can already open.
const store = require('./store');
const auth = require('./google-auth');

const API = 'https://sheets.googleapis.com/v4/spreadsheets';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, url, body, attempt = 0) {
  const token = await auth.accessToken();
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  // Google allows about 60 reads a minute; wait and try again when it says slow down.
  if (res.status === 429 && attempt < 6) {
    await sleep(5000 * (attempt + 1));
    return call(method, url, body, attempt + 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = data.error?.message || res.statusText;
    if (res.status === 403 && /has not been used|is disabled/i.test(msg)) {
      msg = 'Turn on the "Google Sheets API" in your Google Cloud project (APIs & Services → Library → Google Sheets API → Enable), then try again.';
    } else if (res.status === 403 || res.status === 404) {
      msg += ' — check that your Google account can open this sheet.';
    }
    throw new Error(`Google Sheets: ${msg}`);
  }
  return data;
}

// Accepts a full URL or a bare spreadsheet id.
function parseId(input) {
  const m = String(input).match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : String(input).trim();
}

function colLetter(n) {
  let s = '';
  n += 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const quoteTab = (name) => `'${name.replace(/'/g, "''")}'`;
const pad = (rows) => {
  const width = Math.max(1, ...rows.map((r) => r.length));
  return rows.map((r) => { const v = r.slice(); while (v.length < width) v.push(''); return v; });
};

async function open(input) {
  const id = parseId(input);
  const data = await call('GET', `${API}/${id}?fields=properties.title,sheets.properties(sheetId,title)`);
  const info = { id, title: data.properties.title, tabs: data.sheets.map((s) => ({ sheetId: s.properties.sheetId, title: s.properties.title })) };
  const recent = (store.get('recentSheets', []) || []).filter((r) => r.id !== id);
  recent.unshift({ id, title: info.title });
  store.set('recentSheets', recent.slice(0, 10));
  return info;
}

// Remembered for a minute: saving editor by editor asks for the same tab again and again.
const tabIds = new Map();
async function sheetIdOf(id, tab) {
  const key = `${id}/${tab}`, hit = tabIds.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.sheetId;
  const data = await call('GET', `${API}/${id}?fields=sheets.properties(sheetId,title)`);
  const s = data.sheets.find((x) => x.properties.title === tab);
  if (!s) throw new Error(`Tab "${tab}" not found.`);
  tabIds.set(key, { sheetId: s.properties.sheetId, at: Date.now() });
  return s.properties.sheetId;
}

async function readTab(id, tab) {
  const data = await call('GET', `${API}/${id}/values/${encodeURIComponent(quoteTab(tab))}?valueRenderOption=FORMATTED_VALUE`);
  return data.values || [];
}

// Only rows from..to (0-based, both included). Rows past the end come back as [].
async function readRows(id, tab, from, to) {
  const data = await call('GET', `${API}/${id}/values/${encodeURIComponent(`${quoteTab(tab)}!A${from + 1}:ZZ${to + 1}`)}?valueRenderOption=FORMATTED_VALUE`);
  return Array.from({ length: to - from + 1 }, (_, i) => (data.values || [])[i] || []);
}

// Opens the one tab a CM Sheet link points to (#gid=…) and checks its Spotlight column
// ("Spotlight" / "Spotlight Links"), or its "Drive Link" column when it has no Spotlight column.
// Returns { header: found the column?, filled: filled cells under it, column, tab }.
// Only that tab is read (some CM Sheets have 100+ tabs). No #gid: the first tab.
async function driveLinkColumn(url) {
  const id = parseId(url);
  const gid = (String(url).match(/[#&?]gid=(\d+)/) || [])[1];
  const meta = await call('GET', `${API}/${id}?fields=sheets.properties(sheetId,title)`);
  const tabs = (meta.sheets || []).map((s) => s.properties);
  const tab = (gid != null && tabs.find((p) => String(p.sheetId) === gid)) || tabs[0];
  if (!tab) return { header: false, filled: 0 };
  const data = await call('GET', `${API}/${id}/values/${encodeURIComponent(`${quoteTab(tab.title)}!A1:Z400`)}?valueRenderOption=FORMATTED_VALUE`);
  const rows = (data.values || []).map((r) => r.map((v) => String(v ?? '').trim()));
  // "Batch 1"-style labels don't count as filled.
  const find = (re) => {
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const c = rows[i].findIndex((v) => re.test(v));
      if (c < 0) continue;
      const filled = rows.slice(i + 1).filter((r) => r[c] && !/^batch\s*\d*$/i.test(r[c])).length;
      return { header: true, filled, column: rows[i][c], tab: tab.title };
    }
    return null;
  };
  // The finished-video column decides: "Final Video Links" / "Final Drive Links", else "Drive Link".
  // Only sheets with none of those fall back to the Spotlight column.
  return find(/^final\s*(video|drive)\s*links?$/i) || find(/^drive\s*links?$/i)
    || find(/^spotlights?(\s*links?)?$/i) || { header: false, filled: 0, tab: tab.title };
}
// Values plus each cell's background color (first 12 columns), for the colored sheet view.
async function readStyled(id, tab) {
  const values = await readTab(id, tab);
  if (!values.length) return { values, bg: [] };
  const range = `${quoteTab(tab)}!A1:L${values.length}`;
  const data = await call('GET', `${API}/${id}?ranges=${encodeURIComponent(range)}&fields=sheets.data.rowData.values.effectiveFormat.backgroundColor`);
  const rowData = data.sheets?.[0]?.data?.[0]?.rowData || [];
  const hex = (c) => {
    if (!c) return '#ffffff';
    const h = (x) => Math.round((x || 0) * 255).toString(16).padStart(2, '0');
    return `#${h(c.red)}${h(c.green)}${h(c.blue)}`;
  };
  const bg = values.map((_, i) => Array.from({ length: 12 }, (__, c) => hex(rowData[i]?.values?.[c]?.effectiveFormat?.backgroundColor)));
  return { values, bg };
}

async function updateCell(id, tab, row, col, value) {
  const range = `${quoteTab(tab)}!${colLetter(col)}${row + 1}`;
  await call('PUT', `${API}/${id}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`, { range, values: [[value]] });
  return true;
}

async function appendRow(id, tab, values) {
  return appendRows(id, tab, [values]);
}

// Adds rows straight after the last filled row, 500 per request.
async function appendRows(id, tab, rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const range = `${quoteTab(tab)}!A1`;
    await call('POST', `${API}/${id}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { values: rows.slice(i, i + 500) });
  }
  return rows.length;
}

// Copies one row's look (format + dropdowns) onto `count` rows starting at `to` (0-based).
// The team's video-row text style (as on the December tab): Roboto 10, middle, clipped, default alignment
// (text left, dates right). Fill colors and dropdowns are left as copied from the neighbour row.
function houseStyle(sheetId, to, count, width) {
  return [{ repeatCell: {
    range: { sheetId, startRowIndex: to, endRowIndex: to + count, startColumnIndex: 0, endColumnIndex: width },
    cell: { userEnteredFormat: { textFormat: { fontFamily: 'Roboto', fontSize: 10 }, verticalAlignment: 'MIDDLE', wrapStrategy: 'CLIP' } },
    fields: 'userEnteredFormat.textFormat.fontFamily,userEnteredFormat.textFormat.fontSize,userEnteredFormat.verticalAlignment,userEnteredFormat.wrapStrategy,userEnteredFormat.horizontalAlignment',
  } }];
}

function copyLook(sheetId, from, to, count, width) {
  const src = { sheetId, startRowIndex: from, endRowIndex: from + 1, startColumnIndex: 0, endColumnIndex: width };
  const dest = { sheetId, startRowIndex: to, endRowIndex: to + count, startColumnIndex: 0, endColumnIndex: width };
  return [
    ...['PASTE_FORMAT', 'PASTE_DATA_VALIDATION'].map((pasteType) => ({ copyPaste: { source: src, destination: dest, pasteType } })),
    // A link lives in the format; drop the copied one so a new row never points at its neighbour's CM Sheet.
    { repeatCell: { range: dest, cell: { userEnteredFormat: {} }, fields: 'userEnteredFormat.textFormat.link' } },
  ];
}

// Inserts new rows right under an editor's rows. inserts: [{ after: 0-based row, values: [[…]] }].
// New rows take the look and dropdowns of the row they go under.
async function insertGrouped(id, tab, inserts) {
  const sheetId = await sheetIdOf(id, tab);
  const list = inserts.filter((x) => x.values.length).map((x) => ({ ...x, values: pad(x.values) })).sort((a, b) => b.after - a.after);
  if (!list.length) return 0;
  // Bottom-first, so earlier positions stay valid while inserting.
  const requests = [];
  for (const ins of list) {
    const n = ins.values.length, width = ins.values[0].length;
    requests.push({ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: ins.after + 1, endIndex: ins.after + 1 + n }, inheritFromBefore: true } });
    // Look comes from styleFrom (before-insert row); a row below the insert point has moved down by n.
    const from = ins.styleFrom ?? ins.after;
    requests.push(...copyLook(sheetId, from > ins.after ? from + n : from, ins.after + 1, n, width));
    requests.push(...houseStyle(sheetId, ins.after + 1, n, width));
  }
  await call('POST', `${API}/${id}:batchUpdate`, { requests });
  // Where each group ended up after all inserts (rows added above push it down).
  const asc = [...list].sort((a, b) => a.after - b.after);
  let shift = 0;
  const data = asc.map((ins) => {
    const start = ins.after + 1 + shift;
    shift += ins.values.length;
    const range = `${quoteTab(tab)}!A${start + 1}:${colLetter(ins.values[0].length - 1)}${start + ins.values.length}`;
    return { range, values: ins.values };
  });
  await call('POST', `${API}/${id}/values:batchUpdate`, { valueInputOption: 'USER_ENTERED', data });
  return list.reduce((s, x) => s + x.values.length, 0);
}

// Puts rows in a new order by moving them (keeps each row's dropdowns, links and colours).
// runs: [{ start, order }] — `order` lists the run's current row offsets in the wanted order.
async function reorderRuns(id, tab, runs) {
  const sheetId = await sheetIdOf(id, tab);
  const requests = [];
  let moved = 0;
  for (const { start, order } of runs) {
    const cur = order.map((_, i) => i); // what sits at each position now
    order.forEach((want, p) => {
      const s = cur.indexOf(want);
      if (s === p) return;
      requests.push({ moveDimension: { source: { sheetId, dimension: 'ROWS', startIndex: start + s, endIndex: start + s + 1 }, destinationIndex: start + p } });
      cur.splice(s, 1); cur.splice(p, 0, want);
      moved++;
    });
  }
  if (requests.length) await call('POST', `${API}/${id}:batchUpdate`, { requests });
  return moved;
}

// Row heights (px) of the given 0-based rows: Map row → height.
async function rowHeights(id, tab, rows) {
  const list = [...new Set(rows)];
  const q = list.map((r) => `ranges=${encodeURIComponent(`${quoteTab(tab)}!A${r + 1}`)}`).join('&');
  const data = await call('GET', `${API}/${id}?${q}&fields=sheets.data(startRow,rowMetadata.pixelSize)`);
  return new Map((data.sheets?.[0]?.data || []).map((d) => [d.startRow || 0, d.rowMetadata?.[0]?.pixelSize]));
}

// Requests that make the new block look like the newest one: gap row, heading, header row and every
// video row (without its colour). Formats only: dropdowns come with the table.
function blockLook(sheetId, s, layout, start, dataN, width) {
  const look = (from, to, n) => copyLook(sheetId, from, to, n, width).filter((r) => r.copyPaste?.pasteType !== 'PASTE_DATA_VALIDATION');
  const out = [];
  if (s.gapRow >= 0 && layout.titleAt > 0) out.push(...look(s.gapRow, start, 1));
  if (s.titleRow >= 0 && layout.titleAt >= 0) out.push(...look(s.titleRow, start + layout.titleAt, 1));
  if (s.headerRow >= 0 && layout.headerAt >= 0) out.push(...look(s.headerRow, start + layout.headerAt, 1));
  if (s.dataRow >= 0 && dataN > 0) {
    const to = start + layout.dataAt;
    out.push(...look(s.dataRow, to, dataN));
    // No row colours in a new table: the team colours rows by hand.
    out.push({ repeatCell: { range: { sheetId, startRowIndex: to, endRowIndex: to + dataN, startColumnIndex: 0, endColumnIndex: width }, cell: { userEnteredFormat: {} }, fields: 'userEnteredFormat.backgroundColor,userEnteredFormat.backgroundColorStyle' } });
  }
  return out;
}

// Same row heights as the newest block. Rows that already match are left alone.
async function blockHeights(id, tab, sheetId, s, layout, start, dataN) {
  const parts = [[s.gapRow, start, layout.titleAt > 0 ? 1 : 0], [s.titleRow, start + layout.titleAt, layout.titleAt >= 0 ? 1 : 0],
    [s.headerRow, start + layout.headerAt, layout.headerAt >= 0 ? 1 : 0], [s.dataRow, start + layout.dataAt, dataN]].filter(([from, , n]) => from >= 0 && n > 0);
  if (!parts.length) return;
  const h = await rowHeights(id, tab, parts.flatMap(([from, to, n]) => [from, to, to + n - 1]));
  const requests = parts.filter(([from, to, n]) => h.get(from) && (h.get(to) !== h.get(from) || h.get(to + n - 1) !== h.get(from)))
    .map(([from, to, n]) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: to, endIndex: to + n }, properties: { pixelSize: h.get(from) }, fields: 'pixelSize' } }));
  if (requests.length) await call('POST', `${API}/${id}:batchUpdate`, { requests });
}

// Adds a dated block (blank row, heading, header row, videos) at the bottom and copies the look
// of the newest block above it. When that block is a Google Sheets table (green header, dropdown
// columns), the new block becomes the same kind of table. Returns true when styled.
async function appendBlock(id, tab, rows, layout) {
  const meta = await call('GET', `${API}/${id}?fields=sheets(properties(sheetId,title,gridProperties),tables)`);
  const sh = meta.sheets.find((x) => x.properties.title === tab);
  if (!sh) throw new Error(`Tab "${tab}" not found.`);
  const sheetId = sh.properties.sheetId;
  const tpl = layout?.table ? (sh.tables || []).reduce((m, x) => (!m || x.range.startRowIndex > m.range.startRowIndex ? x : m), null) : null;
  let values = pad(rows);
  if (tpl) { const w = tpl.range.endColumnIndex; values = values.map((r) => { const v = r.slice(0, Math.max(w, r.length)); while (v.length < w) v.push(''); return v; }); }
  const start = (await readTab(id, tab)).length; // first empty row (0-based)
  const width = values[0].length;
  // Room at the bottom without inserting rows (an insert next to a table would grow that table).
  const need = start + values.length - sh.properties.gridProperties.rowCount;
  if (need > 0) await call('POST', `${API}/${id}:batchUpdate`, { requests: [{ appendDimension: { sheetId, dimension: 'ROWS', length: need } }] });
  const range = `${quoteTab(tab)}!A${start + 1}:${colLetter(width - 1)}${start + values.length}`;
  await call('PUT', `${API}/${id}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`, { range, values });
  const s = layout?.style;
  if (!s) return false;
  const dataN = values.length - layout.dataAt;
  const base = blockLook(sheetId, s, layout, start, dataN, width);
  if (dataN > 0) base.push(...houseStyle(sheetId, start + layout.dataAt, dataN, width));
  if (tpl && layout.headerAt >= 0) {
    const names = new Set(meta.sheets.flatMap((x) => (x.tables || []).map((tb) => tb.name)));
    let n = Math.max(0, ...[...names].map((x) => Number((/^Table(\d+)$/.exec(x) || [])[1]) || 0)) + 1;
    while (names.has(`Table${n}`)) n++;
    const table = {
      name: `Table${n}`,
      range: { sheetId, startRowIndex: start + layout.headerAt, endRowIndex: start + values.length, startColumnIndex: tpl.range.startColumnIndex, endColumnIndex: tpl.range.endColumnIndex },
      columnProperties: (tpl.columnProperties || []).map((c) => ({ columnIndex: c.columnIndex || 0, columnName: c.columnName, ...(c.columnType ? { columnType: c.columnType } : {}), ...(c.dataValidationRule ? { dataValidationRule: c.dataValidationRule } : {}) })),
      ...(tpl.rowsProperties ? { rowsProperties: tpl.rowsProperties } : {}),
    };
    try {
      // The header's look goes on again after the table is made, so the table can't reset it.
      const head = s.headerRow >= 0 ? blockLook(sheetId, { headerRow: s.headerRow, gapRow: -1, titleRow: -1, dataRow: -1 }, layout, start, 0, width) : [];
      await call('POST', `${API}/${id}:batchUpdate`, { requests: [...base, { addTable: { table } }, ...head] });
      await blockHeights(id, tab, sheetId, s, layout, start, dataN).catch(() => {}); // the videos are in: never fail on a height
      return true;
    } catch { /* not allowed as a table: fall back to copying the look */ }
  }
  const requests = [];
  if (s.headerRow >= 0 && layout.headerAt >= 0) requests.push(...copyLook(sheetId, s.headerRow, start + layout.headerAt, 1, width));
  if (s.dataRow >= 0 && dataN > 0) requests.push(...copyLook(sheetId, s.dataRow, start + layout.dataAt, dataN, width));
  requests.push(...base);
  if (requests.length) await call('POST', `${API}/${id}:batchUpdate`, { requests });
  await blockHeights(id, tab, sheetId, s, layout, start, dataN).catch(() => {});
  return true;
}
// Writes one whole row (0-based), e.g. the header row.
async function writeRow(id, tab, row, values) {
  const range = `${quoteTab(tab)}!A${row + 1}:${colLetter(values.length - 1)}${row + 1}`;
  await call('PUT', `${API}/${id}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`, { range, values: [values] });
  return true;
}

async function deleteRow(id, tab, sheetId, row) {
  await call('POST', `${API}/${id}:batchUpdate`, {
    requests: [{ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: row, endIndex: row + 1 } } }],
  });
  return true;
}

async function test() {
  await auth.accessToken();
  const email = store.get('googleEmail', '');
  return `Connected to Google${email ? ` as ${email}` : ''}.`;
}

module.exports = { open, readTab, readRows, driveLinkColumn, reorderRuns, updateCell, appendRow, appendRows, appendBlock, insertGrouped, readStyled, writeRow, deleteRow, test };

};
__defs["drive"] = function (module, exports, require) {
// Finds each video code's Spotlight folder / spotlight files (SL, SL 1, SL 2 …) in Google Drive.
// Same search as Diginet Spotlight Manager v3, using this app's Google sign-in (read-only Drive).
const auth = require('./google-auth');

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FOLDER = `mimeType='${FOLDER_MIME}' and trashed=false`;

async function list(q) {
  const out = []; let pageToken = '';
  do {
    const p = new URLSearchParams({
      q, fields: 'nextPageToken,files(id,name,webViewLink,mimeType,parents)', pageSize: '1000',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', corpora: 'allDrives',
    });
    if (pageToken) p.set('pageToken', pageToken);
    const r = await fetch(`https://www.googleapis.com/drive/v3/files?${p}`, { headers: { Authorization: `Bearer ${await auth.accessToken()}` } });
    if (r.status === 403) {
      const t = await r.text();
      if (/insufficient|scope/i.test(t)) throw new Error('Google needs Drive access for this. Click "Connect Drive" (one time).');
      if (/has not been used|accessNotConfigured|disabled/i.test(t)) throw new Error('Turn on the Google Drive API in the Google Cloud project of your Client ID, then try again.');
      throw new Error(`Drive said no (403): ${t.slice(0, 120)}`);
    }
    if (!r.ok) throw new Error(`Drive error ${r.status}: ${(await r.text()).slice(0, 150)}`);
    const j = await r.json(); out.push(...j.files); pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

const norm = (s) => String(s).toLowerCase().replace(/[\s\-_]+/g, '');
const isSpot = (name) => /spot\s*light/i.test(name);

// A "Spotlight" folder inside the code folder (also one level deeper).
async function findSpotlightFolder(parentId, depth = 0) {
  const subs = (await list(`'${parentId}' in parents and ${FOLDER}`)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const hit = subs.find((f) => isSpot(f.name));
  if (hit) return hit;
  if (depth < 1) for (const s of subs) { const h = await findSpotlightFolder(s.id, depth + 1); if (h) return h; }
  return null;
}

// Folders named like the code (exact match first, else "starts with").
async function codeFolders(code) {
  const part = String(code).split(/[\s\-_]+/).filter(Boolean).sort((a, b) => b.length - a.length)[0];
  if (!part) return null;
  const safe = part.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const folders = await list(`${FOLDER} and name contains '${safe}'`);
  const n = norm(code);
  const exact = folders.filter((f) => norm(f.name) === n);
  return exact.length ? exact : folders.filter((f) => norm(f.name).startsWith(n));
}

// "ER0155 SL.mp4" → 0, "SL 1" / "SL-02" / "Spotlight 2" → the number, anything else → null.
const slNum = (name) => {
  const m = /(?:^|[^a-z0-9])(?:sl|spot\s*light)(?:[\s\-_.#]*(\d{1,3})(?!\d))?(?![a-z0-9])/i.exec(name);
  return m ? Number(m[1] || 0) : null;
};

// Code folder + up to 2 levels below: files/folders named "… SL", "… SL 1", and everything in a plain "Spotlight" folder.
async function scanSpotlights(rootId, rootIsSpot) {
  const hits = [], spotDirs = new Set(rootIsSpot ? [rootId] : []); let level = [rootId];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next = [];
    for (let i = 0; i < level.length; i += 25) {
      const parents = level.slice(i, i + 25).map((id) => `'${id}' in parents`).join(' or ');
      for (const f of await list(`(${parents}) and trashed=false`)) {
        const dir = f.mimeType === FOLDER_MIME, inSpot = (f.parents || []).some((p) => spotDirs.has(p));
        let n = slNum(f.name);
        if (dir && !n) { if (n === 0 || inSpot) spotDirs.add(f.id); next.push(f.id); continue; }
        if (n === null && inSpot) n = 0;
        if (n !== null) hits.push({ n, name: f.name, url: f.webViewLink });
      }
    }
    level = next.slice(0, 200);
  }
  hits.sort((a, b) => a.n - b.n || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return hits.map((h) => ({ ...h, label: h.n ? `SL ${h.n}` : 'SL' }));
}

// Each SL file of a code.
async function findSpotlights(code) {
  try {
    const m = await codeFolders(code);
    if (!m) return { code, status: 'Empty code' };
    if (!m.length) return { code, status: 'Code folder not found' };
    for (const f of m) {
      const items = await scanSpotlights(f.id);
      if (items.length) {
        return { code, folder: f.name, items, url: items[0].url, count: items.length,
          status: `${items.length} spotlight${items.length > 1 ? 's' : ''} found${m.length > 1 ? ` (${m.length} folders named like this)` : ''}` };
      }
    }
    return { code, folder: m[0].name, items: [], count: 0, status: 'No SL spotlights found' };
  } catch (e) { return { code, status: e.message, error: true }; }
}

// The code's Spotlight folder link.
async function findFolder(code) {
  try {
    const m = await codeFolders(code);
    if (!m) return { code, status: 'Empty code' };
    if (!m.length) return { code, status: 'Code folder not found' };
    for (const f of m) {
      const spot = await findSpotlightFolder(f.id);
      if (spot) {
        return { code, folder: f.name, spot: spot.name, url: spot.webViewLink, count: (await scanSpotlights(spot.id, true)).length,
          status: m.length > 1 ? `${m.length} folders named like this — used the first with a Spotlight folder` : 'Found' };
      }
    }
    return { code, folder: m[0].name, status: 'No Spotlight folder' };
  } catch (e) { return { code, status: e.message, error: true }; }
}

// Everything in one go: the code's Spotlight folder link (if it has one) and every SL file / spotlight inside.
async function findAll(code) {
  try {
    const m = await codeFolders(code);
    if (!m) return { code, status: 'Empty code' };
    if (!m.length) return { code, status: 'Code folder not found' };
    let best = null;
    for (const f of m) {
      const [spot, items] = await Promise.all([findSpotlightFolder(f.id), scanSpotlights(f.id)]);
      const r = { folder: f.name, folderUrl: f.webViewLink, spotUrl: spot?.webViewLink || '', spot: spot?.name || '', items };
      if (items.length || spot) { best = r; break; }
      if (!best) best = r;
    }
    const n = best.items.length;
    const many = m.length > 1 ? ` (${m.length} folders named like this)` : '';
    return { code, ...best, count: n, url: best.items[0]?.url || best.spotUrl,
      status: n ? `${n} spotlight${n > 1 ? 's' : ''} found${many}` : best.spotUrl ? `Spotlight folder is empty${many}` : 'No spotlights in the code folder' };
  } catch (e) { return { code, status: e.message, error: true }; }
}

module.exports = { findSpotlights, findFolder, findAll };

};
__defs["transfer"] = function (module, exports, require) {
// The two copy jobs, built for the team's layout:
//  - Airtable: the table behind the "Video Editing" interface (Production Status = Video Edit).
//  - Google Sheets: one tab per month, made of dated blocks — a heading row ("14 December"),
//    a header row (Show Name, Video Code, CM Sheet, Final Video Link, …) and the rows under it.
// Rows are matched on the video code, ignoring spaces and dashes ("CZ - P0035" = "CZ-P0035").
const airtable = require('./airtable');
const sheets = require('./sheets');

const keyNorm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const nameNorm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const isLink = (s) => /^https?:\/\/\S+$/i.test(String(s ?? '').trim());

// Sheet column → Airtable field names that mean the same thing.
const ALIASES = {
  'show name': ['show', 'show name'],
  'video code': ['vid code', 'video code', 'code'],
  'cm sheet': ['content doc link', 'cm sheet', 'content doc'],
  'final video link': ['final video link', 'final video'],
  'spotlight link': ['spotlights link', 'spotlight link', 'spotlight links', 'spotlight'],
  'spotlight links': ['spotlights link', 'spotlight link', 'spotlight links', 'spotlight'],
  'production status': ['production status', 'status'],
  'editors': ['editor assigned', 'editors', 'editor'],
  'editor': ['editor assigned', 'editors', 'editor'],
  'manager assignee': ['manager assignee', 'manager'],
  'creative director': ['creative director'],
  'pub date': ['pub date', 'publish date', 'publication date'],
};

function guessField(sheetCol, fieldNames) {
  const col = nameNorm(sheetCol);
  const byName = new Map(fieldNames.map((f) => [nameNorm(f), f]));
  if (byName.has(col)) return byName.get(col);
  for (const alias of ALIASES[col] || []) if (byName.has(alias)) return byName.get(alias);
  const k = keyNorm(sheetCol);
  return fieldNames.find((f) => keyNorm(f) === k) || '';
}

function suggestMapping(sheetCols, fieldNames) {
  return Object.fromEntries(sheetCols.map((c) => [c, guessField(c, fieldNames)]));
}

function cellText(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(cellText).join(', ');
  if (typeof v === 'object') return v.url || v.name || v.email || v.text || v.label || v.filename || JSON.stringify(v);
  return String(v);
}

function prettyDate(text) {
  const d = new Date(text);
  if (!text || Number.isNaN(d.getTime())) return text;
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

/* ---------- reading the sheet's block layout ---------- */

// The header row is the row that repeats most (each block repeats it); else the first full row.
function findHeader(rows) {
  const counts = new Map();
  let first = null;
  rows.forEach((r, i) => {
    const cells = r.map((c) => String(c).trim());
    if (cells.filter(Boolean).length < 3) return;
    if (cells.some(isLink)) return;
    // Empty Google Sheets tables show "Column 1, Column 2 …": not a real header.
    if (cells.filter(Boolean).every((c) => /^column\s*\d+$/i.test(c))) return;
    const sig = cells.join('\u0001');
    if (!counts.has(sig)) counts.set(sig, { cells, n: 0, i });
    counts.get(sig).n++;
    if (first == null) first = sig;
  });
  if (!counts.size) return [];
  let best = counts.get(first);
  for (const c of counts.values()) if (c.n > best.n) best = c;
  let end = best.cells.length;
  while (end > 0 && !best.cells[end - 1]) end--;
  return best.cells.slice(0, end);
}

// Walks the tab block by block. A row containing the match column's name is a header row
// and sets the column positions for the rows under it.
function* dataRows(rows, keyCol) {
  let map = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.some((c) => nameNorm(c) === nameNorm(keyCol))) {
      map = new Map();
      row.forEach((c, j) => { const n = nameNorm(c); if (n && !map.has(n)) map.set(n, j); });
      continue;
    }
    // Skip blank rows and block headings ("14 December"): real rows fill several cells.
    if (map && row.filter((c) => String(c).trim()).length >= 3) yield { index: i, row, col: (name) => map.get(nameNorm(name)) };
  }
}

async function getTable(baseId, tableId) {
  const table = (await airtable.listTables(baseId)).find((t) => t.id === tableId);
  if (!table) throw new Error('That Airtable table was not found. Pick it again.');
  return table;
}

function filterFormula(field, value) {
  if (!field || !String(value ?? '').trim()) return undefined;
  const v = String(value).trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `TRIM({${field.replace(/}/g, '')}}&'') = '${v}'`;
}

async function sheetColumns(spreadsheetId, tab) {
  return findHeader(await sheets.readTab(spreadsheetId, tab)).filter(Boolean);
}

// Pub Date as YYYY-MM-DD, from Airtable ("2026-12-15", "12/15/2026") or the sheet ("December 15, 2026").
function dayKey(text) {
  const s = String(text ?? '').trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const d = new Date(s);
  if (!s || Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// True when the date is inside From…To (To empty = onwards). No range = everything.
const hasRange = (cfg) => Boolean(cfg.dateFrom || cfg.dateTo);
function inRange(text, cfg) {
  const k = dayKey(text);
  if (!k) return false;
  return (!cfg.dateFrom || k >= cfg.dateFrom) && (!cfg.dateTo || k <= cfg.dateTo);
}

// A table's heading row ("21 December") as { text, key: YYYY-MM-DD }, else null.
function headingOf(row, today = new Date()) {
  const filled = (row || []).map((c) => String(c ?? '').trim()).filter(Boolean);
  const m = filled.length === 1 && /^(\d{1,2})\s+([a-z]{3,})\.?$/i.exec(filled[0]);
  const d = m ? new Date(`${m[2]} ${m[1]}, ${today.getFullYear()}`) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  // A December table seen in January is last year's; a January one seen in December is next year's.
  const gap = (d.getTime() - today.getTime()) / 86400000;
  if (gap > 180) d.setFullYear(d.getFullYear() - 1); else if (gap < -180) d.setFullYear(d.getFullYear() + 1);
  return { text: filled[0], key: localKey(d) };
}
const localKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// The rows from today's table down. No table for today yet: the newest table. No headings: all rows.
function fromTodaysTable(rows) {
  const now = localKey(new Date());
  const heads = rows.map((r, i) => ({ i, h: headingOf(r) })).filter((x) => x.h);
  const at = heads.find((x) => x.h.key >= now) || heads[heads.length - 1];
  return at ? { rows: rows.slice(at.i), table: at.h.text } : { rows, table: '' };
}

// The Airtable field that fills the sheet's editor column (the "Group rows by" column).
function editorField(cfg, fieldType) {
  const col = Object.keys(cfg.mapping || {}).find((c) => nameNorm(c) === nameNorm(cfg.groupBy || ''));
  const f = col ? cfg.mapping[col] : '';
  if ((cfg.editor || excludedEditors(cfg).size) && !(f && fieldType.has(f))) throw new Error('To pick or exclude editors, match the Editors column to an Airtable field in Columns.');
  return f;
}
// A cell can hold more than one editor ("Ali, Sara").
const editorNames = (v) => cellText(v).split(',').map((s) => s.trim()).filter(Boolean);
// Editors ticked under "Exclude editors": a video with any of them on it is not assigned.
const excludedEditors = (cfg) => new Set((cfg.excludeEditors || []).map(nameNorm).filter(Boolean));

// Editor names (with how many videos each) for the picked filter and Pub Dates.
async function editorsToSheet(cfg) {
  const table = await getTable(cfg.baseId, cfg.tableId);
  const fieldType = new Map(table.fields.map((f) => [f.name, f.type]));
  const edField = editorField({ ...cfg, editor: 'x' }, fieldType);
  const pubField = [...fieldType.keys()].find((n) => /pub\s*date/i.test(n) && ['date', 'dateTime'].includes(fieldType.get(n)));
  const { records } = await airtable.listRecords(cfg.baseId, cfg.tableId, 100000, {
    view: cfg.view || undefined, fields: [edField, ...(pubField ? [pubField] : [])], asText: true,
    formula: filterFormula(cfg.filterField, cfg.filterValue),
  });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const counts = new Map();
  for (const rec of records) {
    const d = pubField ? cellText(rec.fields[pubField]) : '';
    if (hasRange(cfg)) { if (!inRange(d, cfg)) continue; }
    else if (pubField) { const t = new Date(d).getTime(); if (!Number.isNaN(t) && t < today.getTime()) continue; }
    for (const n of editorNames(rec.fields[edField])) counts.set(n, (counts.get(n) || 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

/* ---------- Job 1: Airtable → Google Sheets (assign) ---------- */
// cfg: { baseId, tableId, view, filterField, filterValue, keyField,
//        spreadsheetId, tab, sheetKeyCol, mapping: { sheetCol: fieldName }, groupBy,
//        newBlock, blockTitle }
async function planToSheet(cfg) {
  const table = await getTable(cfg.baseId, cfg.tableId);
  const fieldType = new Map(table.fields.map((f) => [f.name, f.type]));
  if (!fieldType.has(cfg.keyField)) throw new Error('Pick the Airtable field with the video code (Vid Code).');

  const rows = await sheets.readTab(cfg.spreadsheetId, cfg.tab);
  const header = findHeader(rows);
  if (!header.length) throw new Error('This tab has no header row yet. Add one (Show Name, Video Code, …) and try again.');
  if (!header.some((h) => nameNorm(h) === nameNorm(cfg.sheetKeyCol))) throw new Error(`The sheet has no "${cfg.sheetKeyCol}" column. Pick the match column again.`);
  const mapping = cfg.mapping || {};
  const pubDateNames = [...fieldType.keys()].filter((n) => /pub\s*date/i.test(n));
  const used = [...new Set([cfg.keyField, ...pubDateNames, ...Object.values(mapping).filter((f) => f && fieldType.has(f))])];

  // Where the newest block sits, so the new one can copy its look.
  let lastHeader = -1;
  rows.forEach((r, i) => { if (r.some((c) => nameNorm(c) === nameNorm(cfg.sheetKeyCol))) lastHeader = i; });

  // Codes already anywhere in this tab, or in the other tabs to check (e.g. last month).
  // Revisions: the video is already in an older block, so only the latest block counts
  // (a revision already sent there is not sent twice).
  const existing = new Set();
  const addCodes = (rs) => {
    for (const d of dataRows(rs, cfg.sheetKeyCol)) {
      const k = keyNorm(d.row[d.col(cfg.sheetKeyCol)]);
      if (k) existing.add(k);
    }
  };
  if (cfg.revision) {
    if (lastHeader >= 0) addCodes(rows.slice(lastHeader));
  } else {
    addCodes(rows);
    for (const other of (cfg.alsoCheckTabs || []).filter((t) => t && t !== cfg.tab)) {
      try { addCodes(await sheets.readTab(cfg.spreadsheetId, other)); } catch { /* tab may not exist */ }
    }
  }
  const style = lastHeader >= 0 ? {
    titleRow: lastHeader > 0 && (rows[lastHeader - 1] || []).some((c) => String(c).trim()) ? lastHeader - 1 : -1,
    headerRow: lastHeader,
    dataRow: lastHeader + 1 < rows.length ? lastHeader + 1 : -1,
  } : null;
  // The empty row above that block's heading (the gap between two tables).
  if (style) style.gapRow = style.titleRow > 0 && !(rows[style.titleRow - 1] || []).some((c) => String(c).trim()) ? style.titleRow - 1 : -1;

  const { records } = await airtable.listRecords(cfg.baseId, cfg.tableId, 100000, {
    view: cfg.view || undefined, fields: used, asText: true, formula: filterFormula(cfg.filterField, cfg.filterValue),
  });

  const out = [];
  const seen = new Set();
  let duplicates = 0, emptyKey = 0;
  // Like the Video Editing interface: only Pub Date today or later (old leftovers are skipped).
  const pubField = [...fieldType.keys()].find((n) => /pub\s*date/i.test(n) && ['date', 'dateTime'].includes(fieldType.get(n)));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  let old = 0, otherDates = 0, otherEditors = 0, excluded = 0;
  const skipEditors = excludedEditors(cfg);
  const edField = editorField(cfg, fieldType);
  for (const rec of airtableOrder(records)) {
    if (hasRange(cfg)) {
      // Picked Pub Dates (e.g. only 15 December, 15–16, or 15 onwards).
      if (!pubField) throw new Error('No Pub Date field in this table, so it cannot pick by date.');
      if (!inRange(cellText(rec.fields[pubField]), cfg)) { otherDates++; continue; }
    } else if (cfg.onlyUpcoming !== false && pubField) {
      const t = new Date(cellText(rec.fields[pubField])).getTime();
      if (!Number.isNaN(t) && t < today.getTime()) { old++; continue; }
    }
    // Only one editor's videos, when one is picked.
    if (cfg.editor && !editorNames(rec.fields[edField]).some((n) => nameNorm(n) === nameNorm(cfg.editor))) { otherEditors++; continue; }
    if (skipEditors.size && editorNames(rec.fields[edField]).some((n) => skipEditors.has(nameNorm(n)))) { excluded++; continue; }
    const code = cellText(rec.fields[cfg.keyField]).trim();
    const k = keyNorm(code);
    if (!k) { emptyKey++; continue; }
    if (existing.has(k) || seen.has(k)) { duplicates++; continue; }
    seen.add(k);
    out.push(header.map((col) => {
      const f = mapping[col];
      if (!f || !fieldType.has(f)) return '';
      const text = cellText(rec.fields[f]);
      return ['date', 'dateTime'].includes(fieldType.get(f)) ? prettyDate(text) : text;
    }));
  }

  // For the header counts: Airtable videos for the picked dates (new + already in the sheet),
  // and videos assigned in the sheet from today's block ("17 December") onwards.
  const available = out.length + duplicates + emptyKey;
  // Counted once per video code: a revision sent again into a newer block is the same video.
  const inSheetCodes = new Set();
  let fromBlock = '';
  {
    // Local date (toISOString would give yesterday in Pakistan time just after midnight).
    const todayKey = localKey(today);
    let dc = -1, kc = -1, ec = -1, inBlock = false;
    for (const r of rows) {
      // Block heading ("17 December"): only blocks dated today or later are counted.
      const h = headingOf(r, today);
      if (h) {
        inBlock = h.key >= todayKey;
        if (inBlock && !fromBlock) fromBlock = h.text;
        continue;
      }
      if (!inBlock) continue;
      if (r.some((c) => nameNorm(c) === nameNorm(cfg.sheetKeyCol))) {
        kc = r.findIndex((c) => nameNorm(c) === nameNorm(cfg.sheetKeyCol));
        dc = r.findIndex((c) => /pub\s*date/i.test(String(c)));
        ec = cfg.groupBy ? r.findIndex((c) => nameNorm(c) === nameNorm(cfg.groupBy)) : -1;
        continue;
      }
      if (kc < 0 || !String(r[kc] || '').trim() || String(r[kc]).trim() === cfg.sheetKeyCol) continue;
      // With Pub Dates picked, only those dates; otherwise everything in today's block onwards.
      if (hasRange(cfg) && !(dc >= 0 && inRange(r[dc], cfg))) continue;
      if (cfg.editor && ec >= 0 && nameNorm(r[ec]) !== nameNorm(cfg.editor)) continue;
      if (skipEditors.size && ec >= 0 && editorNames(r[ec]).some((n) => skipEditors.has(nameNorm(n)))) continue;
      inSheetCodes.add(keyNorm(r[kc]));
    }
  }
  const inSheet = inSheetCodes.size;

  // Group by editor name A→Z, then by Pub Date, as the team does.
  const g = cfg.groupBy ? header.findIndex((h) => h === cfg.groupBy) : -1;
  const dateCol = header.findIndex((h) => /pub\s*date/i.test(h));
  const edName = (v) => String(v || '').trim().toLowerCase();
  const byName = (a, b) => edName(a).localeCompare(edName(b), 'en');
  const when = (r) => (dateCol >= 0 ? new Date(r[dateCol]).getTime() || 0 : 0);
  const order = out.map((r, i) => ({ r, i }));
  order.sort((a, b) => (g >= 0 ? byName(a.r[g], b.r[g]) : 0) || when(a.r) - when(b.r) || a.i - b.i);
  const sorted = order.map((x) => x.r);
  // New codes per Pub Date (so a date outside the pick is easy to spot) and per editor (A→Z).
  const editorOf = (r) => (g >= 0 ? String(r[g] || '').trim() || 'No editor' : 'All');
  const tally = (list) => {
    const perDate = [], perEditor = [];
    for (const r of list) {
      const day = dateCol >= 0 ? dayKey(r[dateCol]) : '', name = editorOf(r);
      const d = perDate.find((x) => x.day === day), e = perEditor.find((x) => x.name === name);
      if (d) d.count++; else perDate.push({ day, count: 1 });
      if (e) e.count++; else perEditor.push({ name, count: 1 });
    }
    perDate.sort((a, b) => a.day.localeCompare(b.day));
    perEditor.sort((a, b) => byName(a.name, b.name));
    return { perDate, perEditor };
  };
  const { perDate, perEditor } = tally(sorted);

  // A new day: the latest block's heading ("17 December") is before today, so the first Assign
  // of the day starts today's block (heading + table) at the bottom and the videos go under it.
  let newDay = '';
  if (cfg.place !== 'newBlock' && !cfg.revision && sorted.length && lastHeader > 0) {
    const head = String((rows[lastHeader - 1] || []).find((c) => String(c).trim()) || '').trim();
    const hm = /^(\d{1,2})\s+([a-z]{3,})\.?$/i.exec(head);
    const d = hm ? new Date(`${hm[2]} ${hm[1]}, ${today.getFullYear()}`) : null;
    if (d && !Number.isNaN(d.getTime())) {
      // A December block seen in January is last year's.
      if (d.getTime() - today.getTime() > 180 * 86400000) d.setFullYear(d.getFullYear() - 1);
      if (d.getTime() < today.getTime()) newDay = `${today.getDate()} ${today.toLocaleString('en-US', { month: 'long' })}`;
    }
  }

  // Default: put each video under its editor's rows in the latest block, like the team does by hand.
  if (cfg.place !== 'newBlock' && !newDay) {
    if (lastHeader < 0) throw new Error('No block with a header row was found in this tab. Use "New dated block" for the first one.');
    if (g < 0) throw new Error('Pick the Editors column in "Group rows by" so videos can go under each editor.');
    const sheetHdr = rows[lastHeader];
    const edCol = sheetHdr.findIndex((c) => nameNorm(c) === nameNorm(cfg.groupBy));
    let end = lastHeader;
    for (let i = lastHeader + 1; i < rows.length; i++) {
      if ((rows[i] || []).filter((c) => String(c).trim()).length < 3) break;
      end = i;
    }
    const lastRowOf = new Map(); // editor → last row index in the latest block
    const rowsOf = new Map(); // editor → [{ i, day }] in sheet order
    const groups = []; // editors in the block, in sheet order, with their first row
    const sheetDateCol = sheetHdr.findIndex((c) => /pub\s*date/i.test(String(c)));
    for (let i = lastHeader + 1; i <= end; i++) {
      const name = String(rows[i][edCol] || '').trim();
      const k = nameNorm(name);
      if (!lastRowOf.has(k)) { groups.push({ name, first: i }); rowsOf.set(k, []); }
      lastRowOf.set(k, i);
      rowsOf.get(k).push({ i, day: sheetDateCol >= 0 ? dayKey(rows[i][sheetDateCol]) : '' });
    }

    const byAfter = new Map(); // sheet row index → { rows to insert after it, row to copy the look from }
    const placed = [];
    for (const r of sorted) {
      const editor = nameNorm(r[g]);
      let after, styleFrom, under;
      if (lastRowOf.has(editor)) {
        // In Pub Date order: right after the editor's last row with the same or an earlier date
        // (a 17th video goes before that editor's 18th rows). Rows without a date count as earlier.
        const day = dateCol >= 0 ? dayKey(r[dateCol]) : '';
        const list = rowsOf.get(editor);
        const before = day ? list.filter((x) => !x.day || x.day <= day) : list;
        if (before.length) { after = before[before.length - 1].i; styleFrom = after; }
        else { after = list[0].i - 1; styleFrom = list[0].i; }
        under = `under ${r[g]}'s rows`;
      } else {
        // New editor: goes in A→Z place, right before the first editor whose name comes after it.
        const next = groups.find((x) => x.name && byName(x.name, r[g]) > 0);
        if (next) { after = next.first - 1; styleFrom = next.first; under = `new editor, A→Z before ${next.name}`; }
        else { after = end; styleFrom = end; under = 'new editor, A→Z at the end of the block'; }
      }
      if (!byAfter.has(after)) byAfter.set(after, { values: [], styleFrom });
      byAfter.get(after).values.push(r);
      placed.push({ editor: r[g], under });
    }
    const inserts = [...byAfter.entries()].map(([after, x]) => ({ after, values: x.values, styleFrom: x.styleFrom })).sort((a, b) => b.after - a.after);
    const blockTitle = lastHeader > 0 ? (rows[lastHeader - 1] || []).find((c) => String(c).trim()) || '' : '';
    // Airtable's order of the codes, as the Video Editing page lists them within a date:
    // oldest created first, same second → record id order (for same-date rows when the block is re-sorted).
    const rank = {};
    airtableOrder(records).forEach((rec, i) => { const k = keyNorm(cellText(rec.fields[cfg.keyField])); if (k && !(k in rank)) rank[k] = i; });
    return {
      header,
      rows: sorted,
      inserts,
      sheetRows: rows,
      keyCol: rows[lastHeader].findIndex((c) => nameNorm(c) === nameNorm(cfg.sheetKeyCol)),
      codeOf: (r) => r[header.findIndex((h) => nameNorm(h) === nameNorm(cfg.sheetKeyCol))] || '',
      editorOf,
      tally,
      rank,
      summary: {
        total: records.length, add: sorted.length, duplicates, emptyKey, old, otherDates, otherEditors, excluded, perEditor, perDate, available, inSheet, fromBlock, place: 'editors',
        block: blockTitle, editors: [...new Set(placed.map((p) => `${p.editor}: ${p.under}`))],
      },
    };
  }

  // New dated block: blank row, heading in column B, header row, videos.
  const blockName = newDay || cfg.blockTitle || '';
  const block = [];
  let titleAt = -1, headerAt = -1;
  if (sorted.length) {
    const last = rows[rows.length - 1] || [];
    if (rows.length && last.some((c) => String(c).trim())) block.push(Array(header.length).fill(''));
    const title = Array(header.length).fill('');
    title[header.length > 1 ? 1 : 0] = blockName;
    titleAt = block.push(title) - 1;
    headerAt = block.push([...header]) - 1;
  }

  return {
    header,
    rows: sorted,
    write: [...block, ...sorted],
    layout: { titleAt, headerAt, dataAt: block.length, style, table: true },
    newDay: Boolean(newDay),
    rank: Object.fromEntries(airtableOrder(records).map((rec, i) => [keyNorm(cellText(rec.fields[cfg.keyField])), i]).filter(([k]) => k).reverse()),
    summary: { total: records.length, add: sorted.length, duplicates, emptyKey, old, otherDates, otherEditors, excluded, perEditor, perDate, available, inSheet, fromBlock, place: 'newBlock', title: blockName, newDay: Boolean(newDay) },
  };
}

// One save per editor. The inserts are bottom-first, so the places above stay right while saving.
function editorSteps(plan) {
  const steps = [];
  for (const ins of plan.inserts) {
    const editor = plan.editorOf(ins.values[0]);
    const last = steps[steps.length - 1];
    if (last && last.editor === editor) last.inserts.push(ins);
    else steps.push({ editor, inserts: [ins] });
  }
  for (const s of steps) s.rows = s.inserts.flatMap((x) => x.values);
  return steps;
}

// Are the rows around this step still where they were? (Someone may add or remove rows meanwhile.)
async function samePlace(cfg, plan, step) {
  const at = step.inserts.map((x) => x.after);
  const from = Math.min(...at), to = Math.max(...at) + 1;
  const now = await sheets.readRows(cfg.spreadsheetId, cfg.tab, from, to);
  return now.every((r, i) => keyNorm(r[plan.keyCol]) === keyNorm((plan.sheetRows[from + i] || [])[plan.keyCol]));
}

// ctl (optional): { stopped(): bool — Stop pressed, progress({ phase, … }) for the loading cards }.
async function runToSheet(cfg, ctl = {}) {
  const tell = (d) => ctl.progress?.(d);
  let plan = await planToSheet(cfg);
  const first = plan.summary, planned = plan.rows.length;
  const saved = []; // rows really written
  let styled = false, stopped = false, reordered = 0;
  tell({ phase: 'plan', found: first.available, total: planned, table: first.block || first.title || '', newDay: Boolean(plan.newDay) });
  if (planned && ctl.stopped?.()) stopped = true;
  else if (planned && !plan.inserts) {
    // A new dated table is written in one go.
    tell({ phase: 'table', total: planned, table: first.title });
    styled = await sheets.appendBlock(cfg.spreadsheetId, cfg.tab, plan.write, plan.layout);
    saved.push(...plan.rows);
    tell({ phase: 'save', done: planned, total: planned });
  } else if (planned) {
    let steps = editorSteps(plan), again = 0;
    try {
      while (steps.length) {
        if (ctl.stopped?.()) { stopped = true; break; }
        const step = steps[0];
        if (!(await samePlace(cfg, plan, step))) {
          // The sheet changed: read it again and work out the places again. Saved codes are skipped.
          if (++again > 5) throw new Error('The sheet keeps changing while videos are being assigned. Try again in a moment.');
          plan = await planToSheet(cfg);
          if (!plan.inserts) throw new Error('The latest table in the sheet changed. Press Assign again.');
          steps = editorSteps(plan);
          continue;
        }
        const total = saved.length + steps.reduce((n, s) => n + s.rows.length, 0);
        tell({ phase: 'save', done: saved.length, total, editor: step.editor, code: plan.codeOf(step.rows[0]), of: step.rows.length });
        await sheets.insertGrouped(cfg.spreadsheetId, cfg.tab, step.inserts);
        saved.push(...step.rows);
        steps.shift();
        styled = true;
        tell({ phase: 'save', done: saved.length, total, editor: step.editor, code: plan.codeOf(step.rows[step.rows.length - 1]) });
      }
    } catch (err) {
      if (saved.length) err.message += ` ${saved.length} of ${planned} videos were assigned before this. Press Assign again for the rest.`;
      throw err;
    }
  }
  // Each editor's rows in the latest block: Pub Date order, same date in Airtable's order.
  if ((plan.inserts && !(stopped && !saved.length)) || (plan.newDay && saved.length)) {
    tell({ phase: 'sort' });
    reordered = await sortLatestBlock(cfg, plan.rank || {});
  }
  const counts = plan.tally ? plan.tally(saved) : { perDate: first.perDate, perEditor: first.perEditor };
  return { ...first, ...counts, done: saved.length, planned, stopped, styled, reordered };
}

// Records in the order the Airtable interface shows them inside one Pub Date group.
function airtableOrder(records) {
  const asc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return records.map((rec, i) => ({ rec, i }))
    .sort((a, b) => asc(String(a.rec.createdTime || ''), String(b.rec.createdTime || '')) || asc(String(a.rec.id || ''), String(b.rec.id || '')) || a.i - b.i)
    .map((x) => x.rec);
}

// Sorts every editor's rows in the newest block (17, 17, 18, 18 …), moving rows only where needed.
async function sortLatestBlock(cfg, rank) {
  const rows = await sheets.readTab(cfg.spreadsheetId, cfg.tab);
  let head = -1;
  rows.forEach((r, i) => { if (r.some((c) => nameNorm(c) === nameNorm(cfg.sheetKeyCol))) head = i; });
  if (head < 0) return 0;
  const h = rows[head];
  const col = (re) => h.findIndex((c) => re.test(String(c).trim()));
  const edCol = h.findIndex((c) => nameNorm(c) === nameNorm(cfg.groupBy || ''));
  const keyCol = h.findIndex((c) => nameNorm(c) === nameNorm(cfg.sheetKeyCol));
  const dCol = col(/pub\s*date/i);
  if (edCol < 0 || dCol < 0) return 0;
  let end = head;
  for (let i = head + 1; i < rows.length; i++) {
    if ((rows[i] || []).filter((c) => String(c).trim()).length < 3) break;
    end = i;
  }
  // Runs of rows next to each other with the same editor.
  const runs = [];
  for (let i = head + 1; i <= end; i++) {
    const ed = nameNorm(rows[i][edCol]);
    const last = runs[runs.length - 1];
    if (last && last.ed === ed && last.start + last.n === i) last.n++;
    else runs.push({ ed, start: i, n: 1 });
  }
  const out = [];
  for (const run of runs) {
    if (run.n < 2) continue;
    const items = Array.from({ length: run.n }, (_, j) => {
      const r = rows[run.start + j];
      const k = keyNorm(r[keyCol]);
      return { j, day: dayKey(r[dCol]) || '9999', rank: k in rank ? rank[k] : Infinity };
    });
    const order = [...items].sort((a, b) => a.day.localeCompare(b.day) || (a.rank - b.rank) || (a.j - b.j)).map((x) => x.j);
    if (order.some((x, p) => x !== p)) out.push({ start: run.start, order });
  }
  return out.length ? sheets.reorderRuns(cfg.spreadsheetId, cfg.tab, out) : 0;
}

/* ---------- Job 2: Google Sheets links → Airtable ---------- */
// CM Sheet shows (the 🔻 shows + Creative Genius, Lev, Viral Snap): their Spotlight link in
// Airtable is the row's CM Sheet link (docs.google.com), never the Drive folder — and only when
// that CM Sheet's "Drive Link" column has something filled in. Otherwise nothing is sent.
// Names are matched without emojis/colour marks ("Dr Hacks 🔵" = "Dr Hacks").
const CM_SPOTLIGHT_SHOWS = [
  'Beautification', 'Fail Club', 'Horror', 'Beautified', "MakeUp'd", 'Art Session',
  'Hackable', 'Close Encounters', 'The Knot', 'Dr Hacks', 'Ride or Die',
  'Beautilicious', 'SUPER HUMANS', 'Travel Diaries',
  'Creative Genius', 'Lev', 'Viral Snap',
];
// Runs fn over items, at most `limit` at once; results keep the items' order.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Each CM Sheet is opened at most once every few minutes.
const cmCache = new Map(); // url → { at, value }
// Remembered answer: a filled sheet for 30 minutes, an empty one for 3 (Refresh asks again sooner).
function cmKnown(url, fresh) {
  const hit = cmCache.get(url);
  if (!hit) return null;
  const keep = hit.value.filled ? 30 * 60 * 1000 : fresh ? 20 * 1000 : 3 * 60 * 1000;
  return Date.now() - hit.at < keep ? hit.value : null;
}
let planRun = 0; // a newer plan stops an older background count from opening more CM Sheets
async function cmDriveStatus(url, fresh) {
  const known = cmKnown(url, fresh);
  if (known) return known;
  try {
    const value = await sheets.driveLinkColumn(url);
    cmCache.set(url, { at: Date.now(), value });
    return value;
  } catch (err) {
    return { error: err.message }; // not remembered: tried again next time
  }
}
const showKey = (s) => String(s || '').replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
const CM_SPOT_SET = new Set(CM_SPOTLIGHT_SHOWS.map(showKey));
const usesCmForSpotlight = (show) => CM_SPOT_SET.has(showKey(show)) || String(show || '').includes('🔻');

// Exceptions typed in the app: each line is a show name or a video code.
function exceptionList(list) {
  const items = (Array.isArray(list) ? list : String(list || '').split(/[\n,]+/)).map((s) => String(s).trim()).filter(Boolean);
  return { shows: new Set(items.map(showKey)), codes: new Set(items.map(keyNorm)) };
}
const isExcepted = (exc, show, code) => (show && exc.shows.has(showKey(show))) || (code && exc.codes.has(keyNorm(code)));
// cfg: { spreadsheetId, tab, sheetKeyCol, baseId, tableId, keyField,
//        links: [{ key, label, sheetCol, field }], overwrite, createMissing,
//        quiet (background count for the dashboard), skipCm (don't open CM Sheets, only count
//        them in cmPending), fresh (Refresh was pressed),
//        fromToday (only today's table and below, not the older tables) }
async function planToAirtable(cfg) {
  const run = ++planRun;
  const table = await getTable(cfg.baseId, cfg.tableId);
  const pairs = (cfg.links || []).filter((p) => p.sheetCol && p.field);
  if (!pairs.length) throw new Error('Pick at least one link column and the Airtable field it goes into.');
  if (!table.fields.some((f) => f.name === cfg.keyField)) throw new Error('Pick the Airtable field to match on (Vid Code).');
  for (const p of pairs) {
    p.info = table.fields.find((f) => f.name === p.field);
    if (!p.info) throw new Error(`The Airtable field "${p.field}" was not found. Pick it again.`);
  }

  // Read the sheet first. Only the videos in its rows (with dates picked: the rows of those dates)
  // are fetched from Airtable, instead of the whole table.
  const allRows = await sheets.readTab(cfg.spreadsheetId, cfg.tab);
  const { rows, table: tableName } = cfg.fromToday ? fromTodaysTable(allRows) : { rows: allRows, table: '' };
  const atOpts = { fields: [cfg.keyField, ...pairs.map((p) => p.field)], asText: true };
  let records;
  {
    const dCol = cfg.sheetDateCol || 'Pub Date';
    const want = new Set();
    for (const d of dataRows(rows, cfg.sheetKeyCol)) {
      const k = keyNorm(d.row[d.col(cfg.sheetKeyCol)]);
      if (k && (!hasRange(cfg) || (d.col(dCol) !== undefined && inRange(d.row[d.col(dCol)], cfg)))) want.add(k);
    }
    const field = `{${cfg.keyField.replace(/}/g, '\\}')}}`;
    const chunks = [];
    const list = [...want];
    for (let i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100));
    try {
      records = (await mapLimit(chunks, 3, async (ch) => (await airtable.listRecords(cfg.baseId, cfg.tableId, 100000, {
        ...atOpts,
        // The code is cleaned once per record and looked up in one list (fast on a big table).
        formula: `FIND(','&REGEX_REPLACE(LOWER(${field}&''),'[^a-z0-9]','')&',',',${ch.join(',')},')>0`,
      })).records)).flat();
    } catch (err) {
      if (!/formula/i.test(err.message)) throw err;
      ({ records } = await airtable.listRecords(cfg.baseId, cfg.tableId, 100000, atOpts)); // filter refused: old way
    }
  }

  const byKey = new Map();
  for (const rec of records) {
    const k = keyNorm(cellText(rec.fields[cfg.keyField]));
    if (!k) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(rec);
  }

  const updates = new Map(); // record id → { id, key, changes: [{ label, field, from, to }] }
  const creates = new Map();
  const notFound = new Map();
  let same = 0, kept = 0, noLink = 0, linkCount = 0, sheetRows = 0, otherDates = 0, cmMissing = 0;
  const dateCol = cfg.sheetDateCol || 'Pub Date';
  const hdr = findHeader(rows);
  const findSheetCol = (res) => hdr.find((h) => res.some((re) => re.test(String(h).trim()))) || '';
  const showCol = cfg.sheetShowCol || findSheetCol([/^show(\s*name)?$/i]);
  const cmCol = cfg.sheetCmCol || findSheetCol([/^cm\s*sheet$/i, /content\s*doc/i]);
  const spotExc = exceptionList(cfg.skipSpot), storyExc = exceptionList(cfg.skipStory);
  const exceptions = { spot: 0, story: 0 };
  // For the dashboard: each link once, even when its code is in several blocks of the tab.
  const RANK = { missing: 0, kept: 1, same: 2, left: 3 };
  const linkState = new Map();
  const mark = (id, field, state) => { const k = `${id}|${field}`; if (!linkState.has(k) || RANK[state] > RANK[linkState.get(k)]) linkState.set(k, state); };
  let cmEmpty = 0, cmError = 0, cmPending = 0;

  // CM Sheet shows: open each video's CM Sheet once and look at its "Drive Link" column.
  // Skipped when Airtable already has that CM link (nothing to change).
  const spotPair = pairs.find((p) => p.key === 'spot');
  const cmCheck = new Map(); // CM link → { filled, header } or { error }
  if (spotPair && showCol && cmCol) {
    const urls = new Set();
    for (const d of dataRows(rows, cfg.sheetKeyCol)) {
      const key = String(d.row[d.col(cfg.sheetKeyCol)] ?? '').trim();
      if (!keyNorm(key)) continue;
      if (hasRange(cfg) && (d.col(dateCol) === undefined || !inRange(d.row[d.col(dateCol)], cfg))) continue;
      const show = d.col(showCol) !== undefined ? d.row[d.col(showCol)] : '';
      if (!usesCmForSpotlight(show) || isExcepted(spotExc, show, key)) continue;
      const cm = d.col(cmCol) !== undefined ? String(d.row[d.col(cmCol)] ?? '').trim() : '';
      if (!isLink(cm)) continue;
      const recs = byKey.get(keyNorm(key)) || [];
      if (recs.length && recs.every((r) => cellText(r.fields[spotPair.field]).trim() === cm)) continue;
      urls.add(cm);
    }
    // A few CM Sheets at a time (fewer for a background count: Google allows about 60 reads a minute).
    let n = 0;
    const stale = () => cfg.quiet && run !== planRun;
    if (cfg.skipCm) for (const u of urls) cmCheck.set(u, cmKnown(u, cfg.fresh) || { pending: true });
    else {
      await mapLimit([...urls], cfg.quiet ? 2 : 4, async (u) => {
        if (stale()) return;
        cmCheck.set(u, await cmDriveStatus(u, cfg.fresh));
        cfg.onCmCheck?.(++n, urls.size, Boolean(cfg.quiet));
      });
      if (stale()) throw new Error('superseded');
    }
  }

  for (const d of dataRows(rows, cfg.sheetKeyCol)) {
    const key = String(d.row[d.col(cfg.sheetKeyCol)] ?? '').trim();
    if (!keyNorm(key)) continue;
    if (hasRange(cfg)) {
      // Only rows whose Pub Date is in the picked dates.
      if (d.col(dateCol) === undefined) throw new Error(`The sheet has no "${dateCol}" column, so it cannot pick by date.`);
      if (!inRange(d.row[d.col(dateCol)], cfg)) { otherDates++; continue; }
    }
    const showName = showCol && d.col(showCol) !== undefined ? d.row[d.col(showCol)] : '';
    const cmShow = usesCmForSpotlight(showName);
    const links = pairs
      .map((p) => {
        const link = String(d.row[d.col(p.sheetCol)] ?? '').trim();
        // Exceptions: this show / video code's story or Spotlight link is not uploaded.
        if (link && isExcepted(p.key === 'spot' ? spotExc : storyExc, showName, key)) {
          exceptions[p.key === 'spot' ? 'spot' : 'story']++;
          return { p, link: '' };
        }
        // CM Sheet shows: the Spotlight link is the row's CM Sheet link (never the Drive folder),
        // and only when the CM Sheet's "Drive Link" column has something in it.
        if (cmShow && p.key === 'spot') {
          const cm = cmCol && d.col(cmCol) !== undefined ? String(d.row[d.col(cmCol)] ?? '').trim() : '';
          if (!isLink(cm)) { if (link) cmMissing++; return { p, link: '' }; }
          const status = cmCheck.get(cm);
          if (!status) return { p, link: cm, cm: true }; // Airtable already has it
          if (status.pending) { cmPending++; return { p, link: '' }; }
          if (status.error) { cmError++; return { p, link: '' }; }
          if (!status.filled) { cmEmpty++; return { p, link: '' }; }
          return { p, link: cm, cm: true };
        }
        return { p, link };
      })
      .filter((x) => isLink(x.link));
    if (!links.length) { noLink++; continue; }
    sheetRows++;
    const recs = byKey.get(keyNorm(key));
    if (!recs) {
      notFound.set(keyNorm(key), key);
      for (const { p } of links) mark(keyNorm(key), p.field, cfg.createMissing ? 'left' : 'missing');
      if (cfg.createMissing) creates.set(keyNorm(key), { key, links: Object.fromEntries(links.map(({ p, link }) => [p.field, link])) });
      continue;
    }
    for (const rec of recs) {
      for (const { p, link, cm } of links) {
        const current = cellText(rec.fields[p.field]).trim();
        const pending = updates.get(rec.id)?.changes.find((c) => c.field === p.field);
        if (!pending && current === link) { same++; mark(rec.id, p.field, 'same'); continue; }
        // A Drive link put there before is swapped for the CM Sheet link even without "Replace links".
        const fixDrive = cm && /drive\.google\.com/i.test(current);
        if (!pending && current && !cfg.overwrite && !fixDrive) { kept++; mark(rec.id, p.field, 'kept'); continue; }
        if (!updates.has(rec.id)) updates.set(rec.id, { id: rec.id, key, changes: [] });
        if (pending) { pending.to = link; pending.cm = Boolean(cm); } // a later block in the sheet wins
        else { updates.get(rec.id).changes.push({ kind: p.key || p.field, label: cm ? `${p.label || p.field} (CM Sheet)` : (p.label || p.field), field: p.field, from: current, to: link, cm: Boolean(cm) }); linkCount++; }
      }
    }
  }

  // Left = Airtable really changes (a later block can end up at the link Airtable already has).
  for (const u of updates.values()) for (const c of u.changes) mark(u.id, c.field, c.to === c.from ? 'same' : 'left');
  const tally = { left: 0, same: 0, kept: 0, missing: 0 };
  for (const v of linkState.values()) tally[v]++;

  const toValue = (field, link) => (pairs.find((p) => p.field === field)?.info.type === 'multipleAttachments' ? [{ url: link }] : link);
  // How many links of each kind (Final Video / story, Spotlight) go into Airtable.
  const kinds = pairs.map((p) => ({ key: p.key || p.field, label: p.label || p.field, field: p.field, count: 0, created: 0 }));
  let cmSpot = 0;
  for (const u of updates.values()) for (const c of u.changes) { const k = kinds.find((x) => x.field === c.field); if (k) k.count++; if (c.cm) cmSpot++; }
  if (cfg.createMissing) for (const c of creates.values()) for (const f of Object.keys(c.links)) { const k = kinds.find((x) => x.field === f); if (k) { k.count++; k.created++; } }
  return {
    updates: [...updates.values()],
    creates: [...creates.values()],
    notFound: [...notFound.values()],
    toValue,
    summary: { tally, table: tableName, records: updates.size, links: linkCount, create: creates.size, notFound: notFound.size, same, kept, noLink, sheetRows, otherDates, kinds, cmSpot, cmMissing, cmEmpty, cmError, cmPending, cmChecked: cmCheck.size, exceptSpot: exceptions.spot, exceptStory: exceptions.story },
  };
}

// ctl (optional): { stopped(): bool — Stop pressed, progress(done, total, { phase, links, table, code }) }.
// Writes 10 records at a time; after Stop, nothing more is sent and the counts are what really went in.
async function runToAirtable(cfg, ctl = {}) {
  const plan = await planToAirtable(cfg);
  const creates = cfg.createMissing ? plan.creates : [];
  const total = plan.updates.length + creates.length;
  const sentUpdates = [], sentCreates = [];
  let stopped = false;
  ctl.progress?.(0, total, { phase: 'plan', links: plan.summary.links + creates.reduce((n, c) => n + Object.keys(c.links).length, 0), table: plan.summary.table });
  for (let i = 0; i < plan.updates.length; i += 10) {
    if (ctl.stopped?.()) { stopped = true; break; }
    const chunk = plan.updates.slice(i, i + 10);
    ctl.progress?.(sentUpdates.length, total, { code: chunk[0].key });
    await airtable.updateRecords(cfg.baseId, cfg.tableId, chunk.map((u) => ({
      id: u.id,
      fields: Object.fromEntries(u.changes.map((c) => [c.field, plan.toValue(c.field, c.to)])),
    })));
    sentUpdates.push(...chunk);
    ctl.progress?.(sentUpdates.length, total);
  }
  for (let i = 0; !stopped && i < creates.length; i += 10) {
    if (ctl.stopped?.()) { stopped = true; break; }
    const chunk = creates.slice(i, i + 10);
    ctl.progress?.(sentUpdates.length + sentCreates.length, total, { code: chunk[0].key });
    await airtable.createRecords(cfg.baseId, cfg.tableId, chunk.map((c) => ({
      [cfg.keyField]: c.key,
      ...Object.fromEntries(Object.entries(c.links).map(([f, l]) => [f, plan.toValue(f, l)])),
    })));
    sentCreates.push(...chunk);
    ctl.progress?.(sentUpdates.length + sentCreates.length, total);
  }
  // Counts of what was really sent (less than planned when stopped).
  const kinds = plan.summary.kinds.map((k) => ({ ...k, count: 0, created: 0 }));
  let links = 0, cmSpot = 0;
  for (const u of sentUpdates) for (const c of u.changes) { links++; if (c.cm) cmSpot++; const k = kinds.find((x) => x.field === c.field); if (k) k.count++; }
  for (const c of sentCreates) for (const f of Object.keys(c.links)) { const k = kinds.find((x) => x.field === f); if (k) { k.count++; k.created++; } }
  return {
    ...plan.summary, kinds, links, cmSpot, records: sentUpdates.length, create: sentCreates.length,
    done: sentUpdates.length + sentCreates.length, planned: total, stopped,
  };
}

/* ---------- previews send only what the screen needs ---------- */
async function previewToSheet(cfg) {
  const p = await planToSheet(cfg);
  return { header: p.header, sample: p.rows.slice(0, 30), summary: p.summary };
}
async function previewToAirtable(cfg) {
  const p = await planToAirtable(cfg);
  const lines = p.updates.flatMap((u) => u.changes.map((c) => ({ key: u.key, label: c.label, from: c.from, to: c.to })));
  return { lines: lines.slice(0, 60), creates: p.creates.slice(0, 20), notFound: p.notFound.slice(0, 40), summary: p.summary };
}

module.exports = {
  previewToSheet, runToSheet, previewToAirtable, runToAirtable, editorsToSheet,
  sheetColumns, suggestMapping, guessField, findHeader, keyNorm, cellText, isLink,
};

};
// Phone engine: the laptop app's own code (airtable, sheets, drive, transfer), served to the phone,
// so the phone can work by itself when the laptop is off. lib/phone.js wraps the real module files
// in __defs before this part. The phone gets its connections once from the laptop (/api/handoff).
/* global __defs */
const __cache = {};
function require(name) {
  const n = name.replace(/^\.\//, '').replace(/\.js$/, '');
  if (__cache[n]) return __cache[n].exports;
  const mod = { exports: {} };
  __cache[n] = mod;
  __defs[n](mod, mod.exports, require);
  return mod.exports;
}

// store.js on the phone: settings in localStorage. Keys stay on this phone only.
__defs.store = (module) => {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } };
  const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  module.exports = {
    getSecret: (k) => read('dhSecrets')[k] || '',
    setSecret: (k, v) => { const s = read('dhSecrets'); s[k] = v; write('dhSecrets', s); },
    get: (k, fb) => { const v = read('dhStore')[k]; return v === undefined ? fb : v; },
    set: (k, v) => { const s = read('dhStore'); s[k] = v; write('dhStore', s); },
    publicStatus: () => {
      const s = read('dhSecrets');
      return { airtableToken: Boolean(s.airtableToken), googleRefreshToken: Boolean(s.googleRefreshToken), google: Boolean(s.googleRefreshToken),
        googleEmail: read('dhStore').googleEmail || '', recentSheets: read('dhStore').recentSheets || [] };
    },
    // Everything from the laptop in one go.
    load: (h) => {
      write('dhSecrets', { airtableToken: h.airtableToken || '', googleClientId: h.googleClientId || '', googleClientSecret: h.googleClientSecret || '', googleRefreshToken: h.googleRefreshToken || '' });
      const s = read('dhStore'); s.googleEmail = h.googleEmail || ''; if (h.recentSheets) s.recentSheets = h.recentSheets; write('dhStore', s);
      localStorage.setItem('dhHandoff', String(Date.now()));
    },
  };
};

// google-auth.js on the phone: a fresh Google access token from the saved sign-in.
__defs['google-auth'] = (module) => {
  const store = require('./store');
  let cache = { token: '', expires: 0 };
  async function accessToken() {
    if (cache.token && Date.now() < cache.expires - 60000) return cache.token;
    const refresh = store.getSecret('googleRefreshToken');
    if (!refresh) throw new Error('Google is not connected yet. Tap Phone setup.');
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: store.getSecret('googleClientId'), client_secret: store.getSecret('googleClientSecret'), refresh_token: refresh, grant_type: 'refresh_token' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error === 'invalid_grant' ? 'Google sign-in expired. Tap Phone setup, then Google sign-in.' : `Google sign-in failed: ${data.error_description || data.error}`);
    cache = { token: data.access_token, expires: Date.now() + data.expires_in * 1000 };
    return cache.token;
  }
  module.exports = { accessToken, signedIn: () => Boolean(store.getSecret('googleRefreshToken')) };
};

// The same actions as the laptop app (main.js), minus the ones that only make sense there.
const store = require('./store');
const airtable = require('./airtable');
const sheets = require('./sheets');
const transfer = require('./transfer');
const drive = require('./drive');
const listeners = [];
const emitProgress = (d) => listeners.forEach((cb) => { try { cb(d); } catch { /* page error */ } });
const stopJobs = { j1: false, j2: false };
const cmProgress = (done, total, quiet) => emitProgress({ job: 'j2', phase: 'cm', done, total, quiet });
const handlers = {
  'settings.status': () => store.publicStatus(),
  'airtable.test': () => airtable.test(),
  'airtable.bases': () => airtable.listBases(),
  'airtable.tables': (baseId) => airtable.listTables(baseId),
  'airtable.records': (baseId, tableId, max, opts) => airtable.listRecords(baseId, tableId, max || 2000, opts || {}),
  'airtable.comments': (b, t, r) => airtable.listComments(b, t, r),
  'airtable.update': (b, t, r, f) => airtable.updateRecord(b, t, r, f),
  'airtable.create': (b, t, f) => airtable.createRecord(b, t, f),
  'airtable.delete': (b, t, r) => airtable.deleteRecord(b, t, r),
  'sheets.test': () => sheets.test(),
  'sheets.open': (input) => sheets.open(input),
  'sheets.read': (id, tab) => sheets.readTab(id, tab),
  'sheets.readStyled': (id, tab) => sheets.readStyled(id, tab),
  'sheets.update': (id, tab, row, col, v) => sheets.updateCell(id, tab, row, col, v),
  'sheets.append': (id, tab, values) => sheets.appendRow(id, tab, values),
  'sheets.deleteRow': (id, tab, sheetId, row) => sheets.deleteRow(id, tab, sheetId, row),
  'transfer.sheetColumns': (id, tab) => transfer.sheetColumns(id, tab),
  'transfer.suggestMapping': (cols, fields) => transfer.suggestMapping(cols, fields),
  'transfer.previewToSheet': (cfg) => transfer.previewToSheet(cfg),
  'transfer.runToSheet': (cfg) => {
    stopJobs.j1 = false;
    return transfer.runToSheet(cfg, { stopped: () => stopJobs.j1, progress: (d) => emitProgress({ job: 'j1', ...d }) });
  },
  'transfer.editorsToSheet': (cfg) => transfer.editorsToSheet(cfg),
  'transfer.previewToAirtable': (cfg) => transfer.previewToAirtable({ ...cfg, onCmCheck: cmProgress }),
  'transfer.runToAirtable': (cfg) => {
    stopJobs.j2 = false;
    return transfer.runToAirtable({ ...cfg, onCmCheck: cmProgress }, { stopped: () => stopJobs.j2, progress: (done, total, info) => emitProgress({ job: 'j2', done, total, ...info }) });
  },
  'transfer.stop': (job) => { stopJobs[job] = true; return true; },
  'drive.findSpotlights': (code) => drive.findSpotlights(code),
  'drive.findFolder': (code) => drive.findFolder(code),
  'drive.findAll': (code) => drive.findAll(code),
};

window.__engine = {
  handlers,
  ready: () => Boolean(store.getSecret('airtableToken') && store.getSecret('googleRefreshToken')),
  load: (h) => store.load(h),
  onProgress: (cb) => listeners.push(cb),
};

})();
